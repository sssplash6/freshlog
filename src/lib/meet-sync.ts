import "server-only";

import type { User } from "@/generated/prisma/client";
import { actAs } from "@/lib/acting-as";
import { logSession } from "@/lib/actions/sessions";
import { CLASS_STATUS } from "@/lib/class-schedule";
import {
  ATTENDANCE,
  canActAsMentor,
  isArchived,
  MAX_SESSION_MINUTES,
  NOTIFICATION_TYPES,
  SESSION_STATUS,
} from "@/lib/constants";
import { formatFullDate, formatMinutes, toDateInputValue } from "@/lib/format";
import {
  accessToken,
  googleConfigured,
  GoogleError,
  listAttendance,
  listEvents,
  listHostedConferences,
  meetingCodeOf,
  MEETING_CODE,
  openToken,
  type CalendarEvent,
  type ConferenceRecord,
} from "@/lib/google";
import {
  judgeCall,
  localDay,
  roundMinutes,
  type CallStudent,
  type MeetParticipant,
  type Verdict,
} from "@/lib/meet-drafts";
import { notify } from "@/lib/notify";
import { prisma } from "@/lib/prisma";
import { logSessionOptions, mentorCaseload } from "@/lib/queries";
import { programToday, programWallClock } from "@/lib/when";

/**
 * Turn the Google Meet calls each connected mentor hosted into sessions.
 *
 * Run every ten minutes through /api/cron/meet-sync. For each mentor it reads
 * every call they hosted in the last two days — Meet lists only those whose
 * organiser is the mentor — and lays each against their calendar:
 *
 *   - BOOKED: the call was held on the link of an event on their calendar (a
 *     booking page, Calendly, an invite they sent). The event says when the
 *     lesson was meant to start, so lateness can be said, and who was invited,
 *     which names a student who joined from an account Freshlog does not know.
 *   - NOT BOOKED: an instant meet.new link, a link sent in Telegram, a personal
 *     room. Only the people in it say who it was with.
 *
 * Either way the call is read against everybody the mentor may log for
 * (`judgeCall` in lib/meet-drafts.ts). A student it is sure of is LOGGED, as the
 * mentor, through the ordinary `logSession` — the same gates, ledger, notice to
 * the student and right to dispute as pressing Save — and the mentor is told.
 * Anything less sure, every absence, and every student with two programs to
 * choose between becomes a draft in their Sessions to be confirmed instead.
 *
 * IDEMPOTENT BY CONSTRUCTION. It looks back two days on every run instead of
 * remembering where it stopped, and writes nothing for a student who already
 * has a session (not voided) or a draft with this mentor that day — so a run
 * that fails half way, or a call the extension already logged, is not logged
 * twice. Two days because a call is not readable until it has ended, and a
 * mentor whose token failed over a weekend should still get Friday's meetings
 * once they reconnect.
 */

const LOOK_BACK_MS = 2 * 24 * 60 * 60 * 1000;
/** A call can open a little before its booked start; this still finds it. */
const EARLY_JOIN_MS = 30 * 60 * 1000;
/**
 * A call nobody booked is read once its link has been quiet this long. A
 * dropped call is usually back on the same link within minutes, and reading
 * it before then would log half a lesson and skip the other half as "already
 * logged that day".
 */
const SETTLE_MS = 15 * 60 * 1000;
/** Shorter than this together, a call nobody booked is a test or a wrong link. */
const MIN_LESSON_MS = 3 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export type SyncResult = {
  configured: boolean;
  mentors: number;
  /** Sessions logged by themselves. */
  logged: number;
  /** Drafts left in a mentor's Sessions to be confirmed. */
  drafts: number;
  failed: number;
};

type Tally = { logged: number; drafts: number };

export async function syncMeetDrafts(now = new Date()): Promise<SyncResult> {
  if (!googleConfigured()) {
    return { configured: false, mentors: 0, logged: 0, drafts: 0, failed: 0 };
  }

  const connections = await prisma.googleConnection.findMany({
    where: { failedAt: null },
    include: { user: true },
  });

  let logged = 0;
  let drafts = 0;
  let failed = 0;
  let mentors = 0;
  for (const connection of connections) {
    // A mentor who has since lost the role keeps the row (they may get it
    // back) but is not read on anybody's behalf in the meantime.
    // Nor is one who has left: archiving keeps the connection for the day
    // they are restored, and stops reading their calendar until then.
    if (!canActAsMentor(connection.user) || isArchived(connection.user)) continue;
    mentors++;
    try {
      const token = await accessToken(openToken(connection.refreshToken));
      const tally = await syncMentor(connection.user, token, now);
      logged += tally.logged;
      drafts += tally.drafts;
      await prisma.googleConnection.update({
        where: { userId: connection.userId },
        data: { lastSyncAt: now, lastError: null },
      });
    } catch (error) {
      failed++;
      const revoked = error instanceof GoogleError && error.reason === "revoked";
      // Only a refused grant stops the sync for this mentor. A timeout or a
      // 500 is Google's bad minute, and the next run retries it.
      await prisma.googleConnection.update({
        where: { userId: connection.userId },
        data: {
          lastSyncAt: now,
          lastError: error instanceof Error ? error.message.slice(0, 500) : "unknown",
          ...(revoked ? { failedAt: now } : {}),
        },
      });
      console.error(`[meet-sync] ${connection.user.email}:`, error);
    }
  }
  return { configured: true, mentors, logged, drafts, failed };
}

/** A Meet event on the mentor's calendar, as far as a call can be laid against it. */
type Booking = {
  eventId: string;
  code: string;
  start: Date;
  end: Date;
  /** The day it falls on, in the calendar's own zone. */
  date: Date;
  /** Its guests, lowercased, the mentor left out. */
  emails: string[];
};

/** One lesson's worth of conference records: a booking's, or one call nobody booked. */
type Call = { key: string; booking: Booking | null; conferences: ConferenceRecord[] };

type Student = CallStudent & { programIds: string[] };

/** What one call said about one student. */
type Part = {
  verdict: Verdict;
  /** The booking's event id, or the conference record's name: what a draft is keyed on. */
  key: string;
  booked: boolean;
  date: Date;
  startsAt: Date;
  call: { start: Date; end: Date };
};

/** One mentor's last two days. */
async function syncMentor(mentor: User, token: string, now: Date): Promise<Tally> {
  const none: Tally = { logged: 0, drafts: 0 };
  const from = new Date(now.getTime() - LOOK_BACK_MS);
  const [events, hosted] = await Promise.all([
    // A little past now, so a call opened before its booked start still finds it.
    listEvents(token, from, new Date(now.getTime() + EARLY_JOIN_MS)),
    listHostedConferences(token, from, now),
  ]);
  if (hosted.length === 0) return none;

  const calls = await gatherCalls(token, hosted, events.flatMap((e) => bookingOf(e) ?? []));
  const ready = calls.filter((c) => isReady(c, hosted, now));
  if (ready.length === 0) return none;

  const students = await loggableStudents(mentor.id);
  if (students.length === 0) return none;

  const parts: Part[] = [];
  for (const call of ready) parts.push(...(await readCall(token, mentor, call, students)));
  return settle(mentor, parts, students);
}

/** The parts of an event a call can be laid against, or null when it is no Meet booking. */
function bookingOf(event: CalendarEvent): Booking | null {
  if (event.status === "cancelled") return null;
  if (event.conferenceData?.conferenceSolution?.key?.type !== "hangoutsMeet") return null;
  const code = event.conferenceData.conferenceId;
  const startText = event.start?.dateTime;
  const endText = event.end?.dateTime;
  // All-day events have a date and no time; nobody holds a lesson that way.
  if (!code || !startText || !endText) return null;
  // The event's organiser, who may be anybody, writes this field.
  if (!MEETING_CODE.test(code)) return null;
  const start = new Date(startText);
  const end = new Date(endText);
  const date = localDay(startText);
  if (!date || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const emails = (event.attendees ?? [])
    .filter((a) => !a.self && !a.resource && a.email)
    .map((a) => a.email!.toLowerCase());
  return { eventId: event.id, code, start, end, date, emails };
}

/**
 * The hosted calls as lessons: every record on a booking's link inside its
 * window is that booking (a call ended and reopened is still one lesson), and
 * every other record is a call of its own.
 */
async function gatherCalls(
  token: string,
  hosted: ConferenceRecord[],
  bookings: Booking[]
): Promise<Call[]> {
  // A link's code is only worth asking for when there is a booking to match.
  const codes = new Map<string, string | null>();
  if (bookings.length > 0) {
    for (const space of new Set(hosted.flatMap((c) => (c.space ? [c.space] : [])))) {
      codes.set(space, await meetingCodeOf(token, space));
    }
  }

  const calls = new Map<string, Call>();
  for (const c of hosted) {
    const code = c.space ? codes.get(c.space) : null;
    const start = Date.parse(c.startTime);
    const booking =
      (code &&
        bookings.find(
          (b) =>
            b.code === code &&
            start >= b.start.getTime() - EARLY_JOIN_MS &&
            start <= b.end.getTime()
        )) ||
      null;
    const key = booking ? booking.eventId : c.name;
    const call = calls.get(key);
    if (call) call.conferences.push(c);
    else calls.set(key, { key, booking, conferences: [c] });
  }
  return [...calls.values()];
}

/** Whether a call has finished being a call, so what it says is the whole of it. */
function isReady(call: Call, hosted: ConferenceRecord[], now: Date): boolean {
  if (call.conferences.some((c) => !c.endTime)) return false;
  // Booked: once the booking is over. A lesson that ran on is still running.
  if (call.booking) return call.booking.end <= now;
  // Not booked: once nothing has happened on its link for a while.
  const space = call.conferences[0].space;
  const sameLink = space ? hosted.filter((c) => c.space === space) : call.conferences;
  if (sameLink.some((c) => !c.endTime)) return false;
  const lastEnd = Math.max(...sameLink.map((c) => Date.parse(c.endTime!)));
  return now.getTime() - lastEnd >= SETTLE_MS;
}

/**
 * Everybody the log form would offer this mentor — the same question, so a
 * call is never logged for a student the form would then refuse.
 */
async function loggableStudents(mentorId: string): Promise<Student[]> {
  const options = logSessionOptions(await mentorCaseload(mentorId));
  if (options.length === 0) return [];
  const users = new Map(
    (
      await prisma.studentProfile.findMany({
        where: { id: { in: options.map((o) => o.profileId) } },
        select: { id: true, user: { select: { email: true, googleId: true } } },
      })
    ).map((p) => [p.id, p.user])
  );
  return options.map((o) => ({
    profileId: o.profileId,
    name: o.label,
    email: users.get(o.profileId)?.email ?? null,
    googleId: users.get(o.profileId)?.googleId ?? null,
    programIds: o.programs.map((p) => p.value),
  }));
}

/** Who was in one call, and for how long. */
async function readCall(
  token: string,
  mentor: User,
  call: Call,
  students: Student[]
): Promise<Part[]> {
  const people = mergeByUser(
    (await Promise.all(call.conferences.map((c) => listAttendance(token, c)))).flat()
  );
  const start = new Date(Math.min(...call.conferences.map((c) => Date.parse(c.startTime))));
  const end = new Date(Math.max(...call.conferences.map((c) => Date.parse(c.endTime!))));

  // Google accounts Freshlog knows that are none of these students: staff,
  // the mentor, another mentor's student. Never read by their name.
  const ids = people.flatMap((p) => (p.user?.startsWith("users/") ? [p.user.slice(6)] : []));
  const known =
    ids.length > 0
      ? await prisma.user.findMany({ where: { googleId: { in: ids } }, select: { googleId: true } })
      : [];
  const mine = new Set(students.flatMap((s) => (s.googleId ? [s.googleId] : [])));
  const strangers = new Set(
    known.flatMap((u) => (u.googleId && !mine.has(u.googleId) ? [`users/${u.googleId}`] : []))
  );

  const invited = new Set(call.booking?.emails ?? []);
  const verdicts = judgeCall({
    mentorGoogleId: mentor.googleId,
    mentorName: mentor.name,
    conference: { start, end },
    people,
    students,
    strangers,
    booking: call.booking
      ? {
          start: call.booking.start,
          invited: students
            .filter((s) => s.email && invited.has(s.email.toLowerCase()))
            .map((s) => s.profileId),
        }
      : null,
  });

  // A call nobody booked falls on the program's day, the way the log form
  // and the extension date one.
  const date = call.booking?.date ?? new Date(`${programToday(start)}T00:00:00.000Z`);
  return verdicts.map((verdict) => ({
    verdict,
    key: call.key,
    booked: call.booking !== null,
    date,
    startsAt: call.booking?.start ?? start,
    call: { start, end },
  }));
}

/**
 * What the calls said, one student and one day at a time: a call that dropped
 * and was reopened on a fresh link is still one lesson, so its parts add up.
 */
async function settle(mentor: User, parts: Part[], students: Student[]): Promise<Tally> {
  const tally: Tally = { logged: 0, drafts: 0 };
  const byStudentDay = new Map<string, Part[]>();
  for (const p of parts) {
    const k = `${p.verdict.profileId}:${p.date.getTime()}`;
    byStudentDay.set(k, [...(byStudentDay.get(k) ?? []), p]);
  }

  for (const group of byStudentDay.values()) {
    group.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const present = group.filter(
      (p) =>
        p.verdict.attendance === ATTENDANCE.ATTENDED || p.verdict.attendance === ATTENDANCE.LATE
    );
    const lead = present[0] ?? group[0];
    const ms = present.length > 0 ? present.reduce((sum, p) => sum + p.verdict.ms, 0) : lead.verdict.ms;
    if (!group.some((p) => p.booked) && ms < MIN_LESSON_MS) continue;

    const { profileId } = lead.verdict;
    const date = lead.date;
    // In the ledger that day already — by hand, by the extension, by an
    // earlier run — or waiting as a draft: nothing new to say. A voided
    // session logged nothing, so it does not count as that log; but it is
    // somebody saying a log that day was wrong, so it is never logged again
    // by itself.
    const [sessions, drafted] = await Promise.all([
      prisma.session.findMany({
        where: { mentorId: mentor.id, studentId: profileId, date },
        select: { status: true },
      }),
      prisma.meetDraft.count({ where: { mentorId: mentor.id, studentId: profileId, date } }),
    ]);
    if (drafted > 0 || sessions.some((s) => s.status !== SESSION_STATUS.VOIDED)) continue;

    const student = students.find((s) => s.profileId === profileId)!;
    // One program is an answer; two is the form's question to ask.
    const programId = student.programIds.length === 1 ? student.programIds[0] : null;
    // Barely together — the student came as the mentor was leaving — is
    // something to ask about, not a lesson to log.
    const certain =
      present.length > 0 && present.every((p) => p.verdict.certain) && ms >= MIN_LESSON_MS;

    if (certain && programId && sessions.length === 0) {
      const logged = await logByItself(mentor, {
        student,
        programId,
        ms,
        attendance: lead.verdict.attendance!,
        date,
        call: lead.call,
      });
      if (logged) {
        tally.logged++;
        continue;
      }
    }

    try {
      await prisma.meetDraft.create({
        data: {
          mentorId: mentor.id,
          studentId: profileId,
          programId,
          eventId: lead.key,
          startsAt: lead.startsAt,
          date,
          minutes: roundMinutes(ms),
          attendance: lead.verdict.attendance,
        },
      });
      tally.drafts++;
    } catch (error) {
      // A concurrent run wrote it first; the unique key did its job.
      if ((error as { code?: string }).code !== "P2002") throw error;
    }
  }
  return tally;
}

/**
 * Log one call as the mentor, and tell them. Exact minutes, as the extension
 * logs them: a draft's nearest five is a suggestion to type over, and nobody
 * types over this. Returns false to leave a draft instead, whatever refused.
 */
async function logByItself(
  mentor: User,
  l: {
    student: Student;
    programId: string;
    ms: number;
    attendance: string;
    date: Date;
    call: { start: Date; end: Date };
  }
): Promise<boolean> {
  const minutes = Math.min(Math.max(Math.round(l.ms / 60_000), 1), MAX_SESSION_MINUTES);
  const form = new FormData();
  form.set("studentProfileId", l.student.profileId);
  form.set("programId", l.programId);
  form.set("minutes", String(minutes));
  form.set("date", toDateInputValue(l.date));
  form.set("attendance", l.attendance);
  const classId = await diaryClass(mentor.id, l.student.profileId, l.programId, l.call);
  if (classId) form.set("classId", classId);

  try {
    const result = await actAs(mentor.id, () => logSession(null, form));
    if (!result?.ok || !result.receipt) {
      console.error(
        `[meet-sync] ${mentor.email}: left a draft, the log refused:`,
        result && !result.ok ? result.error : "no receipt"
      );
      return false;
    }
    const id = result.receipt.id;
    await notify(prisma, {
      to: [mentor.id],
      type: NOTIFICATION_TYPES.SESSION_LOGGED,
      href: `/sessions?edit=${id}#session-${id}`,
      message: `Logged ${formatMinutes(minutes)} with ${l.student.name} from your Google Meet call on ${formatFullDate(l.date)}. Correct it on Sessions if it's wrong.`,
    });
    return true;
  } catch (error) {
    console.error(`[meet-sync] ${mentor.email}: left a draft, the log failed:`, error);
    return false;
  }
}

/**
 * The class in the mentor's diary this call was, so logging it marks it held:
 * this student's, in this program, still open, and overlapping the call the
 * most — the rule the extension's calls go by (lib/call-match.ts).
 */
async function diaryClass(
  mentorId: string,
  studentId: string,
  programId: string,
  call: { start: Date; end: Date }
): Promise<string | null> {
  const callStart = programWallClock(call.start).getTime();
  const callEnd = programWallClock(call.end).getTime();
  const classes = await prisma.scheduledClass.findMany({
    where: {
      mentorId,
      studentId,
      programId,
      status: CLASS_STATUS.SCHEDULED,
      sessionId: null,
      startsAt: { gte: new Date(callStart - 12 * HOUR), lte: new Date(callEnd + HOUR) },
    },
    select: { id: true, startsAt: true, minutes: true },
  });
  const best = classes
    .map((c) => {
      const from = c.startsAt.getTime() - EARLY_JOIN_MS;
      const to = c.startsAt.getTime() + c.minutes * 60_000;
      return { id: c.id, shared: Math.min(to, callEnd) - Math.max(from, callStart) };
    })
    .filter((c) => c.shared > 0)
    .sort((a, b) => b.shared - a.shared)[0];
  return best?.id ?? null;
}

/** One row per person across a call that was ended and reopened. */
function mergeByUser(rows: MeetParticipant[]): MeetParticipant[] {
  const byUser = new Map<string, MeetParticipant>();
  const anonymous: MeetParticipant[] = [];
  for (const row of rows) {
    if (!row.user) {
      anonymous.push(row);
      continue;
    }
    const seen = byUser.get(row.user);
    if (seen) seen.sessions.push(...row.sessions);
    else byUser.set(row.user, { user: row.user, name: row.name, sessions: [...row.sessions] });
  }
  return [...byUser.values(), ...anonymous];
}
