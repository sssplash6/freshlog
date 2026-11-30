import { emailsIn, fullName, nameTokens, overlap } from "@/lib/call-match";
import { ATTENDANCE } from "@/lib/constants";

/**
 * What a Google Meet call says about one meeting, as a session: which of the
 * mentor's students were in it, how long the mentor and each of them were in
 * it together, and whether the student came, came late, or did not come.
 *
 * Pure, so every edge — a rejoin, a dropped connection, a student who never
 * turned up, a call that ran past midnight — is a unit test and not a guess
 * about what Google sent.
 *
 * MEASURED, NOT BOOKED. The calendar says how long the meeting was booked
 * for; Meet says how long it happened. A session's minutes draw down the
 * student's hours, so a 60-minute booking that ended after 35 would charge
 * 25 minutes nobody delivered. Every figure here comes from the join and leave
 * times.
 */

/** A student is late once they join this long after the booked start. */
export const LATE_AFTER_MINUTES = 10;
/** Minutes are suggested to the nearest five; the mentor can type any figure. */
export const ROUND_TO_MINUTES = 5;

export type Interval = { start: Date; end: Date };

/** One person in the call, as Meet reports them. */
export type MeetParticipant = {
  /** `users/<id>` for a signed-in Google account; null for a guest or a phone. */
  user: string | null;
  /** The name on their tile, when Meet says one. */
  name: string | null;
  sessions: Interval[];
};

/** A student the mentor may log for, as the call is read against them. */
export type CallStudent = {
  profileId: string;
  /** Their name in Freshlog. */
  name: string;
  /** The email they sign in with, which a guest may type into their Meet name. */
  email?: string | null;
  /** Their Google account id, once they have signed in since it was recorded. */
  googleId: string | null;
};

/** What the call says the student was, strongest first. */
export type CallEvidence = "google" | "email" | "fullname" | "invite" | "name";

export type Verdict = {
  profileId: string;
  /**
   * The time the mentor and the student were both in the call. For a student
   * who never came, the mentor's own time, which is what a no-show is charged.
   */
  ms: number;
  /** ATTENDED | LATE | ABSENT, or null when the call cannot say. */
  attendance: string | null;
  via: CallEvidence;
  /**
   * Sure enough to log without the mentor: the student's own Google account,
   * their email or their whole Freshlog name on the tile, or a booking and a
   * name that agree — and the only student in the call. Anything else is a
   * draft the mentor confirms, and so is every absence.
   */
  certain: boolean;
};

/** Overlapping intervals folded into a sorted, disjoint list. */
export function union(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) {
      if (i.end > last.end) last.end = i.end;
    } else {
      out.push({ start: i.start, end: i.end });
    }
  }
  return out;
}

/** Milliseconds two people were both present. */
export function overlapMs(a: Interval[], b: Interval[]): number {
  const x = union(a);
  const y = union(b);
  let total = 0;
  for (const i of x) {
    for (const j of y) {
      const start = Math.max(i.start.getTime(), j.start.getTime());
      const end = Math.min(i.end.getTime(), j.end.getTime());
      if (end > start) total += end - start;
    }
  }
  return total;
}

export const totalMs = (intervals: Interval[]) =>
  union(intervals).reduce((sum, i) => sum + (i.end.getTime() - i.start.getTime()), 0);

/**
 * To the nearest five minutes, and never under five: a draft that says
 * "0 min" is a meeting the mentor would have to retype, and the log form
 * refuses zero anyway.
 */
export function roundMinutes(ms: number): number {
  const minutes = ms / 60_000;
  return Math.max(ROUND_TO_MINUTES, Math.round(minutes / ROUND_TO_MINUTES) * ROUND_TO_MINUTES);
}

/**
 * Who was in one call, and for how long — read against everybody this mentor
 * may log for, not only the people a booking invited.
 *
 * Who is who, strongest first:
 *   - `google`: Meet names a signed-in participant `users/<id>`, never by
 *     email, and that id is the Google account id Freshlog records when the
 *     student signs in. It cannot be a namesake.
 *   - `email`: the email they sign in to Freshlog with, typed into a guest's
 *     name. Google refuses an "@" in an account name, so only a guest can.
 *   - `fullname`: every word of exactly one student's Freshlog name, by the
 *     extension's rule (`fullName` in lib/call-match.ts).
 *   - `invite`: the call was booked with this student, and the one person in
 *     it nobody else accounts for is them. Certain only when that person's
 *     name shares a word with theirs, so a parent who joined instead is not
 *     logged as the lesson.
 *   - `name`: two words, or a first name, that only one student has. A guess.
 *
 * A Google account Freshlog knows to be somebody else — a colleague, another
 * mentor's student — is never read by name: a staff call with a namesake is
 * not a lesson.
 *
 * Two students in one call is a group, and nothing in it logs by itself.
 */
export function judgeCall({
  mentorGoogleId,
  mentorName,
  conference,
  people,
  students,
  strangers,
  booking,
}: {
  mentorGoogleId: string | null;
  mentorName: string | null;
  /** The call as a whole, when the mentor cannot be picked out of it. */
  conference: Interval;
  people: MeetParticipant[];
  /** Everybody this mentor may log for. */
  students: CallStudent[];
  /** `users/<id>` of Freshlog accounts that are not among `students`. */
  strangers: ReadonlySet<string>;
  /** The booking this call was, when it was one: its start, and who it invited. */
  booking: { start: Date; invited: readonly string[] } | null;
}): Verdict[] {
  const mentorKey = mentorGoogleId ? `users/${mentorGoogleId}` : null;
  const self = new Set(nameTokens(mentorName ?? ""));
  const byGoogle = new Map<string, CallStudent>(
    students.flatMap((s) => (s.googleId ? [[`users/${s.googleId}`, s] as const] : []))
  );
  const byEmail = new Map<string, CallStudent>(
    students.flatMap((s) => (s.email ? [[s.email.toLowerCase(), s] as const] : []))
  );
  const tokensOf = new Map(students.map((s) => [s.profileId, nameTokens(s.name)]));

  const found = new Map<string, { rows: MeetParticipant[]; via: CallEvidence; certain: boolean }>();
  const claim = (s: CallStudent, row: MeetParticipant, via: CallEvidence, certain: boolean) => {
    const seen = found.get(s.profileId);
    if (seen) {
      seen.rows.push(row);
      seen.certain &&= certain;
    } else {
      found.set(s.profileId, { rows: [row], via, certain });
    }
  };

  const mentorRows: MeetParticipant[] = [];
  const namedLikeMentor: MeetParticipant[] = [];
  const unknown: MeetParticipant[] = [];
  for (const p of people) {
    if (mentorKey && p.user === mentorKey) {
      mentorRows.push(p);
      continue;
    }
    const student = p.user ? byGoogle.get(p.user) : undefined;
    if (student) {
      claim(student, p, "google", true);
      continue;
    }
    if (p.user && strangers.has(p.user)) continue;
    // The mentor from another account or a second device: every word on the
    // tile is their own name.
    const tokens = nameTokens(p.name ?? "");
    if (tokens.length > 0 && tokens.every((t) => self.has(t))) {
      namedLikeMentor.push(p);
      continue;
    }
    unknown.push(p);
  }
  // Not found means the mentor's id is not recorded yet, or they joined from
  // another account. Their name, or else the call itself while somebody hosted
  // it, is the best available stand-in for the mentor's own time.
  const mentorTime =
    mentorRows.length > 0
      ? mentorRows.flatMap((p) => p.sessions)
      : namedLikeMentor.length > 0
        ? namedLikeMentor.flatMap((p) => p.sessions)
        : [conference];

  const rest: MeetParticipant[] = [];
  for (const p of unknown) {
    const name = p.name ?? "";
    const mailed = [...new Set(emailsIn(name).flatMap((e) => byEmail.get(e) ?? []))];
    if (mailed.length === 1) {
      claim(mailed[0], p, "email", true);
      continue;
    }
    // Two students' emails in one name is no answer from it.
    if (mailed.length > 1) {
      rest.push(p);
      continue;
    }
    const tokens = nameTokens(name);
    const score = (s: CallStudent) => overlap(tokens, tokensOf.get(s.profileId) ?? []);
    const two = students.filter((s) => score(s) >= 2);
    if (two.length === 1) {
      const whole = fullName(tokens, tokensOf.get(two[0].profileId) ?? [], two[0].name);
      claim(two[0], p, whole ? "fullname" : "name", whole);
      continue;
    }
    if (two.length === 0) {
      const one = students.filter((s) => score(s) >= 1);
      if (one.length === 1) {
        claim(one[0], p, "name", false);
        continue;
      }
    }
    rest.push(p);
  }

  const invited = booking ? students.filter((s) => booking.invited.includes(s.profileId)) : [];
  // A first name the booking agrees with is the student.
  for (const s of invited) {
    const seen = found.get(s.profileId);
    if (seen && seen.via === "name") {
      seen.via = "invite";
      seen.certain = true;
    }
  }
  // The one invited student nobody has matched, and the one person nobody can
  // name: in a booked one-to-one, that person can only be the student. Unless
  // the student's own Google account is known and the name says otherwise —
  // then it was somebody else, and the student did not come.
  const missing = invited.filter((s) => !found.has(s.profileId));
  if (missing.length === 1 && rest.length === 1) {
    const [s] = missing;
    const agrees = overlap(nameTokens(rest[0].name ?? ""), tokensOf.get(s.profileId) ?? []) >= 1;
    if (agrees || !s.googleId) {
      claim(s, rest[0], "invite", agrees);
      rest.length = 0;
    }
  }

  const group = found.size > 1;
  const verdicts: Verdict[] = [];
  for (const [profileId, f] of found) {
    const sessions = f.rows.flatMap((r) => r.sessions);
    const firstJoin = Math.min(...sessions.map((s) => s.start.getTime()));
    const late =
      booking !== null && firstJoin > booking.start.getTime() + LATE_AFTER_MINUTES * 60_000;
    verdicts.push({
      profileId,
      ms: overlapMs(mentorTime, sessions),
      attendance: late ? ATTENDANCE.LATE : ATTENDANCE.ATTENDED,
      via: f.via,
      certain: f.certain && !group,
    });
  }

  // Not in the call — as far as anybody can tell. Absent is only said when it
  // is certain: the student is identifiable and nobody unnamed was there who
  // could have been them. Never logged by itself either way.
  for (const s of invited) {
    if (found.has(s.profileId)) continue;
    const sure = s.googleId !== null || rest.length === 0;
    verdicts.push({
      profileId: s.profileId,
      ms: totalMs(mentorTime),
      attendance: sure ? ATTENDANCE.ABSENT : null,
      via: "invite",
      certain: false,
    });
  }
  return verdicts;
}

/**
 * The day a meeting falls on, in the calendar's own time zone, as the UTC
 * midnight `Session.date` is stored as. Google writes an event's start as
 * local time with its offset — "2026-10-13T23:30:00+05:00" — so the first ten
 * characters ARE the local date; converting to UTC first would put a late
 * evening meeting in Tashkent on the wrong day.
 */
export function localDay(dateTime: string): Date | null {
  const day = dateTime.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}
