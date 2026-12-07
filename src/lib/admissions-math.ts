/**
 * The Admissions Program app's hours, read on this side: summed per cohort and
 * per mentor for Programs › Admissions programs, and folded into Analytics'
 * rows. Pure, so both rules are tested without a database or a network.
 *
 * WHAT AN HOUR IS here is apdash's own "Hours fulfilled", sent ready-made
 * (`/api/integrations/freshlog/v1/hours`): a class taught counts in full for
 * each of its teachers, a conducted consultation counts, a shared round is
 * split between its mentors. Nothing here re-derives it.
 *
 * COUNTED ONCE. A consultation logged in apdash is also pushed here
 * (`apdash-import.ts`) and becomes a Freshlog session in a Freshlog program —
 * so it is already in Analytics, under that program, and adding apdash's copy
 * would count the same hour twice. Such an entry carries `loggedSessionId`, and
 * when Freshlog holds an `ImportedSession` for it with a session, Analytics
 * leaves apdash's copy out: the hour is shown once, where the import put it.
 * One that never arrived (or was refused) has no session here and is counted
 * from apdash. Programs › Admissions programs shows apdash's figures whole —
 * it is a view of the other app, summed with nothing — and says how much of
 * them is also in Freshlog's own programs.
 */

import type { AnalyticsData, AnalyticsMentor, AnalyticsProgram, AnalyticsRow } from "@/lib/analytics";
import type { ApdashEntry, ApdashHours, ApdashProgram } from "@/lib/apdash-client";

/** The heading the admissions cohorts sit under, on Analytics and Programs. */
export const ADMISSIONS_GROUP = "Admissions programs";

/** Analytics' "program" id for an apdash cohort — never a Freshlog id. */
export const admissionsProgramId = (id: string) => `apdash:${id}`;

/** A completed (in-plan, attended) row: every hour apdash sends was fulfilled. */
const COMPLETED = 0;

/** A UTC midnight as `YYYY-MM-DD`, the form both apps write a calendar day in. */
export function isoDayOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** `YYYY-MM-DD` as Analytics' day key, yyyymmdd. */
export function dayKeyOfIso(day: string): number {
  return Number(day.slice(0, 4)) * 10000 + Number(day.slice(5, 7)) * 100 + Number(day.slice(8, 10));
}

/** Is this entry already a Freshlog session (pushed by apdash and logged here)? */
export function alreadyInFreshlog(entry: ApdashEntry, imported: ReadonlySet<string>): boolean {
  return entry.loggedSessionId != null && imported.has(entry.loggedSessionId);
}

/** Who a Freshlog mentor is, by email, for putting an apdash hour beside their own. */
export type KnownMentor = AnalyticsMentor;

/**
 * Analytics' data with the admissions cohorts added: each cohort a "program"
 * under `ADMISSIONS_GROUP`, each entry not already in Freshlog a completed row.
 *
 * A mentor with a Freshlog account (matched by email) is the same mentor
 * here, so their admissions hours land on their own row; somebody apdash knows
 * and Freshlog does not gets a row of their own. A row's student is one
 * stand-in per cohort — apdash sends hours, not who they were with — so a
 * cohort counts as one "student" in the page's head counts, never as many.
 *
 * `data` itself is not changed. With no hours, it is returned as it was.
 */
export function withAdmissions(
  data: AnalyticsData,
  hours: ApdashHours | null,
  imported: ReadonlySet<string>,
  known: ReadonlyMap<string, KnownMentor>
): AnalyticsData {
  if (!hours || hours.programs.length === 0) return data;

  const programs: AnalyticsProgram[] = [...data.programs];
  const mentors: AnalyticsMentor[] = [...data.mentors];
  const mentorIndex = new Map(mentors.map((m, i) => [m.id, i]));
  const rows: AnalyticsRow[] = [...data.rows];
  let nextStudent = rows.reduce((max, r) => Math.max(max, r[2]), -1) + 1;

  const cohorts = [...hours.programs].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
  for (const cohort of cohorts) {
    const program = programs.length;
    programs.push({
      id: admissionsProgramId(cohort.id),
      name: cohort.name,
      colorIndex: null,
      archived: cohort.status === "archived",
      granted: 0,
      forfeited: 0,
      group: ADMISSIONS_GROUP,
      students: cohort.studentCount,
    });
    const student = nextStudent++;
    for (const entry of cohort.entries) {
      if (alreadyInFreshlog(entry, imported)) continue;
      const mentor = mentorFor(entry.mentor, known, mentors, mentorIndex);
      rows.push([program, mentor, student, dayKeyOfIso(entry.date), entry.minutes, COMPLETED]);
    }
  }
  // Day order, as the database read gives it; equal days keep their order.
  rows.sort((a, b) => a[3] - b[3]);
  return { programs, mentors, rows };
}

function mentorFor(
  who: ApdashEntry["mentor"],
  known: ReadonlyMap<string, KnownMentor>,
  mentors: AnalyticsMentor[],
  index: Map<string, number>
): number {
  const ours = who.email ? known.get(who.email) : undefined;
  const id = ours?.id ?? `apdash:${who.email ?? `name:${who.name.toLowerCase()}`}`;
  let at = index.get(id);
  if (at === undefined) {
    at = mentors.length;
    index.set(id, at);
    mentors.push(ours ?? { id, name: who.name || who.email || "Unknown mentor", avatar: null });
  }
  return at;
}

/* ------------------------------------------------- Programs › Admissions */

export type CohortMentorHours = {
  key: string;
  name: string;
  email: string | null;
  /** Seated on the cohort now (apdash's `mentors`). */
  seated: boolean;
  classes: number;
  consultations: number;
  minutes: number;
};

export type CohortSummary = {
  id: string;
  name: string;
  status: string;
  archived: boolean;
  students: number;
  mentors: number;
  weekCount: number | null;
  minutes: number;
  /** Of `minutes`, consultations Freshlog also holds as its own sessions. */
  alsoInFreshlog: number;
  byMentor: CohortMentorHours[];
};

/** One cohort's hours for the window it was read for, per mentor and in total. */
export function summarizeCohort(
  cohort: ApdashProgram,
  imported: ReadonlySet<string>
): CohortSummary {
  const byMentor = new Map<string, CohortMentorHours>();
  const keyOf = (m: { email: string | null; name: string }) =>
    m.email ?? `name:${m.name.toLowerCase()}`;
  for (const m of cohort.mentors) {
    const key = keyOf(m);
    if (!byMentor.has(key)) {
      byMentor.set(key, { key, name: m.name, email: m.email, seated: true, classes: 0, consultations: 0, minutes: 0 });
    }
  }
  let minutes = 0;
  let alsoInFreshlog = 0;
  for (const e of cohort.entries) {
    const key = keyOf(e.mentor);
    let row = byMentor.get(key);
    if (!row) {
      row = { key, name: e.mentor.name, email: e.mentor.email, seated: false, classes: 0, consultations: 0, minutes: 0 };
      byMentor.set(key, row);
    }
    row.minutes += e.minutes;
    if (e.kind === "consultation") row.consultations += 1;
    else row.classes += 1;
    minutes += e.minutes;
    if (alreadyInFreshlog(e, imported)) alsoInFreshlog += e.minutes;
  }
  return {
    id: cohort.id,
    name: cohort.name,
    status: cohort.status,
    archived: cohort.status === "archived",
    students: cohort.studentCount,
    mentors: cohort.mentors.length,
    weekCount: cohort.weekCount,
    minutes,
    alsoInFreshlog,
    byMentor: [...byMentor.values()].sort(
      (a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    ),
  };
}

/** Every cohort, active first, then by name. */
export function summarizeCohorts(
  hours: ApdashHours,
  imported: ReadonlySet<string>
): CohortSummary[] {
  return hours.programs
    .map((p) => summarizeCohort(p, imported))
    .sort(
      (a, b) =>
        Number(a.archived) - Number(b.archived) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    );
}

/** Every `loggedSessionId` in these hours: the ids to ask `ImportedSession` about. */
export function loggedSessionIds(hours: ApdashHours | null): string[] {
  if (!hours) return [];
  const out = new Set<string>();
  for (const p of hours.programs) for (const e of p.entries) if (e.loggedSessionId) out.add(e.loggedSessionId);
  return [...out];
}

/* ---------------------------------------------------------------- periods */

export const ADMISSIONS_PERIODS = ["all", "90", "30", "week"] as const;
export type AdmissionsPeriod = (typeof ADMISSIONS_PERIODS)[number];

const PERIOD_WORDS: Record<AdmissionsPeriod, { label: string; phrase: string }> = {
  all: { label: "All time", phrase: "to date" },
  "90": { label: "Last 90 days", phrase: "in the last 90 days" },
  "30": { label: "Last 30 days", phrase: "in the last 30 days" },
  week: { label: "This week", phrase: "this week" },
};

/** A `?period=` value as a period; anything else is all time. */
export function readAdmissionsPeriod(value: string | null | undefined): AdmissionsPeriod {
  return ADMISSIONS_PERIODS.find((p) => p === value) ?? "all";
}

/**
 * The days a period reads, ends included, `YYYY-MM-DD`: all time from
 * `epoch`, else counted back from `today`; the week is Monday to today, as the
 * list filters count it.
 */
export function admissionsWindow(
  period: AdmissionsPeriod,
  today: string,
  epoch: string
): { from: string; to: string; label: string; phrase: string } {
  const ms = Date.parse(`${today}T00:00:00Z`);
  const iso = isoDayOf;
  const DAY_MS = 86_400_000;
  const back = (days: number) => iso(ms - (days - 1) * DAY_MS);
  const from =
    period === "all"
      ? epoch
      : period === "week"
        ? iso(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS)
        : back(Number(period));
  return { from: from < today ? from : today, to: today, ...PERIOD_WORDS[period] };
}
