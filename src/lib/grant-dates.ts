import { MONTHS, formatDate, toDateInputValue } from "@/lib/format";
import { daysAway } from "@/lib/when";

/**
 * The rules for the use-by date of a grant, in one place for the two that move
 * one: the student's own form (`setMentorAllocation`), one grant at a time, and
 * a program's list of dates (`moveDates`), many at once. Pure and safe in the
 * browser, so that list says before the button is pressed what the server will
 * answer after it.
 */

/** Hours that end this many days from today, today included, are ending soon. */
export const SOON_DAYS = 14;
/** Hours that ended this many days ago or fewer ended lately. */
export const LATELY_DAYS = 30;

export type DateGroup = "soon" | "ended" | "earlier";

/** Which of the page's three lists a date belongs in; null when it is far off. */
export function dateGroupOf(deadline: Date, now: Date): DateGroup | null {
  const days = daysAway(deadline, now);
  if (days > SOON_DAYS) return null;
  if (days >= 0) return "soon";
  return days >= -LATELY_DAYS ? "ended" : "earlier";
}

/** Today and tomorrow: what is said strongly, here and on the program's page. */
export const isNear = (days: number) => days === 0 || days === 1;

/**
 * A use-by date as the heading over its rows: how near it is in words, then the
 * day. `today` is the program's, `YYYY-MM-DD`. Within a month the words place
 * the date, so no year stands beside them in late December. That hours ended is
 * said by the list they are in. `short` is for one student's row, where only
 * today and tomorrow are named: the words and a mentor do not fit on a phone.
 */
export function dayHeading(
  deadline: Date,
  today: string
): { text: string; short: string; near: boolean } {
  const days = Math.round((deadline.getTime() - Date.parse(today)) / (24 * 60 * 60 * 1000));
  const how =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : days > 1
          ? `In ${days} days`
          : days === -1
            ? "Yesterday"
            : `${-days} days ago`;
  const day =
    Math.abs(days) <= LATELY_DAYS
      ? `${MONTHS[deadline.getUTCMonth()]} ${deadline.getUTCDate()}`
      : formatDate(deadline);
  const text = `${how}, ${day}`;
  return { text, short: isNear(days) ? text : day, near: isNear(days) };
}

/** Rows that stand in date order, one group for each date. */
export function byDay<R extends { deadline: Date }>(rows: readonly R[]): { day: string; rows: R[] }[] {
  const groups: { day: string; rows: R[] }[] = [];
  for (const row of rows) {
    const day = toDateInputValue(row.deadline);
    const last = groups.at(-1);
    if (last?.day === day) last.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

/** Rows by student, in the order the students came. */
export function byStudent<R extends { studentId: string }>(rows: readonly R[]): Map<string, R[]> {
  const groups = new Map<string, R[]>();
  for (const row of rows) groups.set(row.studentId, [...(groups.get(row.studentId) ?? []), row]);
  return groups;
}

/** How many students are behind these rows: one with three mentors is one. */
export const studentCount = (rows: readonly { studentId: string }[]) =>
  new Set(rows.map((r) => r.studentId)).size;

/** Lower case, and without the marks people leave out: "Oʻtkir" is "otkir". */
const plain = (text: string) =>
  text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f\u02bb\u02bc\u2018\u2019'`]/g, "");

/**
 * The rows of a student or a mentor by this name. All the words have to be in
 * ONE of the two names: "Jamshid Alimov" is not Jamshid with Mentor Alimov, and
 * what is found here is what gets moved. A mentor finds their own hours with a
 * student and not the student's others.
 */
export function findByName<
  R extends { student: { name: string | null; email: string }; mentor: { name: string } | null },
>(
  rows: readonly R[],
  query: string
): R[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const has = (name: string) => {
    const text = plain(name);
    return words.every((w) => text.includes(w));
  };
  return rows.filter((r) => has(r.student.name ?? r.student.email) || has(r.mentor?.name ?? ""));
}

export const studentsWord = (n: number) => `${n} student${n === 1 ? "" : "s"}`;

/**
 * What the reader has in front of them, and which of it is ticked. Ticks are
 * kept while they look at another list or search, but only the ones on screen
 * count and are sent.
 */
export function inView<R extends Parameters<typeof findByName>[0][number] & { id: string; group: DateGroup }>(
  rows: readonly R[],
  { group, query, ticked }: { group: DateGroup; query: string; ticked: ReadonlySet<string> }
): { shown: R[]; picked: R[] } {
  const shown = findByName(rows, query).filter((r) => r.group === group);
  return { shown, picked: shown.filter((r) => ticked.has(r.id)) };
}

/**
 * How many students do not move, or not with everything, as a sentence without
 * its full stop; null when everybody does.
 */
export function whoStays(
  moves: readonly { studentId: string }[],
  stays: readonly { studentId: string }[]
): string | null {
  const all = studentCount(stays);
  if (all === 0) return null;
  const moving = new Set(moves.map((m) => m.studentId));
  const partly = studentCount(stays.filter((s) => moving.has(s.studentId)));
  if (partly === all) {
    // They were counted as moving a moment ago: not to sound like others.
    return moving.size === 1
      ? "Part of the hours keeps its date"
      : `${all} of them ${all === 1 ? "keeps" : "keep"} their date on part of the hours`;
  }
  const keep = `${studentsWord(all)} ${all === 1 ? "keeps" : "keep"} their date`;
  return partly === 0 ? keep : `${keep}, ${partly} of them on part of the hours`;
}

/** Rows that stayed, under each reason once, in the order the reasons came. */
export function byReason<R extends { why: string }>(left: readonly R[]): { why: string; rows: R[] }[] {
  const groups = new Map<string, R[]>();
  for (const row of left) groups.set(row.why, [...(groups.get(row.why) ?? []), row]);
  return [...groups].map(([why, rows]) => ({ why, rows }));
}

export const ARCHIVED_STUDENT =
  "This student is archived. Restore them before changing their time.";

export const archivedMentor = (name: string) =>
  `${name} is archived. Move this time to another mentor instead.`;

export const poolBesideBank = (programName: string) =>
  `This student's hours in ${programName} are in an hour bank. Pick the mentor to give part of it to, or add these minutes to the bank itself.`;

/** Time handed out of a bank may not outlive the bank. */
export function pastBank(to: Date, bankEnds: Date | null): string | null {
  return bankEnds && to > bankEnds
    ? `Their hour bank runs out on ${formatDate(bankEnds)}, so time given from it can't be dated past it.`
    : null;
}

/** A visitor's time may not outlive the placement they came on. */
export function pastExchange(to: Date, exchangeEnds: Date | null): string | null {
  return exchangeEnds && to > exchangeEnds
    ? `The exchange runs out on ${formatDate(exchangeEnds)}, so these hours can't be dated past it.`
    : null;
}

/** What has to be known about a grant to say whether its date may move. */
export type DatedGrant = {
  id: string;
  studentId: string;
  /** A mentor's time, the student's hour bank, or time nobody is assigned to yet. */
  kind: "mentor" | "bank" | "pool";
  deadline: Date;
  studentArchived: boolean;
  /** Said instead of a move when the mentor has left. */
  mentorRefusal: string | null;
  /** The student's hour bank in this program ends on this day; null without one. */
  bankEnds: Date | null;
  /** The exchange they are here on ends on this day; null when they are not. */
  exchangeEnds: Date | null;
};

/** Why this grant keeps the date it has, or null when it moves. */
export function staysBecause(
  grant: DatedGrant,
  to: Date,
  programName: string
): string | null {
  if (grant.studentArchived) return ARCHIVED_STUDENT;
  if (grant.mentorRefusal) return grant.mentorRefusal;
  const day = toDateInputValue(grant.deadline);
  const wanted = toDateInputValue(to);
  // Forward only. A shorter date is a decision about one student, on their page.
  if (day === wanted) return `Already ends on ${formatDate(to)}.`;
  if (day > wanted) return `Already ends later, on ${formatDate(grant.deadline)}.`;
  if (grant.bankEnds && grant.kind === "pool") return poolBesideBank(programName);
  // Beside a bank a mentor's time is the bank's, and answers to the bank's date
  // alone, as the student's form has it.
  if (grant.bankEnds && grant.kind === "mentor") return pastBank(to, grant.bankEnds);
  return pastExchange(to, grant.exchangeEnds);
}

/**
 * What happens to each picked grant. A bank goes before the time given out of
 * it: picked together they move together, whichever was listed first.
 */
export function planMoves<G extends DatedGrant>(
  picked: readonly G[],
  to: Date,
  programName: string
): { moves: G[]; stays: { grant: G; why: string }[] } {
  const moves: G[] = [];
  const stays: { grant: G; why: string }[] = [];
  const bankMoved = new Set<string>();
  const banksFirst = [...picked].sort(
    (a, b) => Number(b.kind === "bank") - Number(a.kind === "bank")
  );
  for (const grant of banksFirst) {
    const why = staysBecause(
      bankMoved.has(grant.studentId) ? { ...grant, bankEnds: to } : grant,
      to,
      programName
    );
    if (why) stays.push({ grant, why });
    else {
      moves.push(grant);
      if (grant.kind === "bank") bankMoved.add(grant.studentId);
    }
  }
  return { moves, stays };
}
