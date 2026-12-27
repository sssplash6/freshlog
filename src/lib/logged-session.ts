import {
  parseDateField,
  parseMinutesField,
  type ActionReceipt,
} from "@/lib/actions/shared";
import {
  ATTENDANCE,
  ATTENDANCE_META,
  attendanceOf,
  CHARGED_SESSION,
  SESSION_STATUS,
  TIME_KIND,
  TIME_KIND_META,
  timeKindOf,
} from "@/lib/constants";
import { chargeableAgainst } from "@/lib/deadlines";
import { formatDuration, formatFullDate, formatMinutes } from "@/lib/format";
import { bankDrawnBy, bankRemaining } from "@/lib/hours";
import { prisma } from "@/lib/prisma";
import { parseNewAgendaField } from "@/lib/tasks";

/**
 * What the log action and the log page both have to know about a session that
 * was just written: which row a repeated press would be, and what to say about
 * it. Not in `actions/sessions.ts`, where every export is an address anybody
 * can post to.
 */

/**
 * Which of the four kinds of meeting this was. Defaults to Attended, so a form
 * that somehow arrives without the field records the ordinary case rather than
 * failing — and an unknown value is never written.
 */
export function readAttendance(raw: FormDataEntryValue | null): string {
  const value = String(raw ?? "").trim().toUpperCase();
  return value in ATTENDANCE_META ? value : ATTENDANCE.ATTENDED;
}

/**
 * Whether these hours come out of the student's allocation. Defaults to in-plan
 * for the same reason attendance defaults to Attended: a form that somehow
 * arrives without the field should record the ordinary case, and the ordinary
 * case is a meeting the student paid for.
 */
export function readHoursKind(raw: FormDataEntryValue | null): string {
  const value = String(raw ?? "").trim().toUpperCase();
  return value in TIME_KIND_META ? value : TIME_KIND.PLAN;
}

/** Remaining hours the student holds with this mentor, in this program. */
export async function remainingWith(
  studentProfileId: string,
  programId: string,
  mentorId: string,
  allocatedHours: number
): Promise<number> {
  const sum = await prisma.session.aggregate({
    where: {
      studentId: studentProfileId,
      programId,
      mentorId,
      ...CHARGED_SESSION,
    },
    _sum: { minutes: true },
  });
  return allocatedHours - (sum._sum.minutes ?? 0);
}

/**
 * Whether a session held on `date` lands past the hours' use-by `deadline` —
 * held after it, or written down after the late-logging window closed. Never
 * a refusal: a deadline is a use-by date, not a wall, and a meeting that
 * happened is recorded. The verdict is what the receipt and the staff note
 * say out loud instead.
 */
export function pastDeadline(
  source: { deadline: Date } | null,
  date: Date
): Date | null {
  if (!source) return null;
  return chargeableAgainst(source.deadline, date).ok ? null : source.deadline;
}

/** The receipt's line for time given on top of the plan. */
export const EXTRA_NOTE = "On top of the plan, so their balance is unchanged.";

/** The receipt's line for a session logged past the hours' use-by. */
export function lateNote(deadline: Date): string {
  return `These hours were to be used by ${formatFullDate(deadline)} — logged past the deadline.`;
}

/** The receipt's line for what an hour bank holds now. */
export function bankNote(left: number): string {
  return left >= 0
    ? `${formatDuration(left)} left in their hour bank.`
    : `Heads up: their hour bank is now overdrawn by ${formatDuration(-left)}. Ask an admin to add to it, or correct this session to extra time.`;
}

/** The receipt's line for what the student holds with this mentor now. */
export function balanceNote(remaining: number, allocated: boolean, theirs: string): string {
  if (remaining >= 0) return `${formatDuration(remaining)} remaining with ${theirs}.`;
  return allocated
    ? `Heads up: they are now overdrawn by ${formatDuration(-remaining)} with ${theirs}.`
    : // No allocation at all, so this overdraw isn't a balance run down —
      // it is time nobody has granted yet. Name the two ways out rather
      // than leaving a red number the mentor can't act on.
      `Heads up: no time is allocated to ${theirs} for them, so they are overdrawn by ${formatDuration(-remaining)} with ${theirs}. Ask an admin to allocate it, or correct this session to extra time.`;
}

/**
 * The same mentor, student, program, duration and date, written within the last
 * minute: one session, pressed twice.
 */
export function findTwin(
  of: {
    mentorId: string;
    studentId: string;
    programId: string;
    minutes: number;
    date: Date;
  },
  statuses: string[] = [SESSION_STATUS.ACTIVE]
) {
  return prisma.session.findFirst({
    where: {
      ...of,
      status: { in: statuses },
      createdAt: { gte: new Date(Date.now() - 60_000) },
    },
    orderBy: { createdAt: "desc" },
    include: { assignment: { select: { purpose: true } } },
  });
}

/**
 * The receipt for a draft that has just been logged, or undefined.
 *
 * A tab opened before a deploy still saves, but Next throws away an answer
 * from another build and loads the address again — and the address held the
 * draft, so the mentor who pressed Log session was shown the same filled form
 * and no word that it had saved (December 2026). So the page asks the ledger
 * before it offers a draft: is this the session `logSession` would refuse as a
 * double, answered the same way throughout? Then it is logged, and the page
 * says so.
 *
 * Asked of the database rather than of a mark the browser left, because the
 * tab that needs it is running the old version's code, and because a row is
 * the only proof that anything was saved.
 */
export async function loggedFromDraft(
  draft: {
    programId?: string;
    assignmentId?: string;
    agendaName?: string;
    minutes?: string;
    date?: string;
    note?: string;
    attendance?: string;
    timeKind?: string;
  },
  {
    mentorId,
    student,
    theirs,
  }: {
    mentorId: string;
    /** The student as the picker offers them: only programs this reader may log into. */
    student: { profileId: string; label: string; programs: { value: string; label: string }[] };
    /** "you", or the mentor's name when an admin logs for them. */
    theirs: string;
  }
): Promise<ActionReceipt | undefined> {
  const minutes = parseMinutesField(draft.minutes ?? null, { min: 1, label: "Minutes" });
  const date = parseDateField(draft.date ?? null);
  const program = draft.programId
    ? student.programs.find((p) => p.value === draft.programId)
    : student.programs.length === 1
      ? student.programs[0]
      : undefined;
  if ("error" in minutes || "error" in date || !program) return undefined;

  const row = await findTwin(
    {
      mentorId,
      studentId: student.profileId,
      programId: program.value,
      minutes: minutes.value,
      date: date.value,
    },
    // A rescheduled meeting is logged by the same button and gets the same card.
    [SESSION_STATUS.ACTIVE, SESSION_STATUS.RESCHEDULED]
  );
  if (!row) return undefined;

  // Every other answer too: a second, different meeting of the same length is
  // still being written, and calling it logged would lose it.
  if (attendanceOf(row) !== readAttendance(draft.attendance ?? null)) return undefined;
  if (timeKindOf(row) !== readHoursKind(draft.timeKind ?? null)) return undefined;
  const named = parseNewAgendaField(draft.assignmentId ?? null, draft.agendaName ?? null);
  if (named) {
    if ("error" in named) return undefined;
    if (row.assignment?.purpose.trim().toLowerCase() !== named.name.trim().toLowerCase()) {
      return undefined;
    }
  } else if ((draft.assignmentId ?? null) !== row.assignmentId) {
    return undefined;
  }
  // The address may hold only the start of the note: it is written half a
  // second behind the typing, and leaves out a note too long for it.
  if (!(row.note ?? "").startsWith((draft.note ?? "").trim())) return undefined;

  const bank = row.fromBank
    ? await bankDrawnBy(prisma, row.studentId, row.programId, mentorId)
    : null;
  const allocation = bank
    ? null
    : await prisma.hourAllocation.findUnique({
        where: {
          studentId_programId_mentorId: {
            studentId: row.studentId,
            programId: row.programId,
            mentorId,
          },
        },
      });

  const state = attendanceOf(row);
  const rescheduled = state === ATTENDANCE.RESCHEDULED;
  const notes: string[] = [];
  if (state !== ATTENDANCE.ATTENDED) {
    notes.push(`Recorded as ${ATTENDANCE_META[state].label.toLowerCase()}.`);
  }
  const late = row.withinPlan ? pastDeadline(bank ?? allocation, row.date) : null;
  if (late) notes.push(lateNote(late));
  if (!row.withinPlan) {
    notes.push(EXTRA_NOTE);
  } else if (bank && rescheduled) {
    notes.push("Their hour bank is untouched.");
  } else if (bank) {
    notes.push(bankNote(await bankRemaining(prisma, bank)));
  } else if (allocation || !rescheduled) {
    const remaining = await remainingWith(
      row.studentId,
      row.programId,
      mentorId,
      allocation?.minutes ?? 0
    );
    notes.push(balanceNote(remaining, allocation !== null, theirs));
  }

  const inProgram = student.programs.length > 1 ? ` in ${program.label}` : "";
  return {
    id: row.id,
    headline:
      rescheduled && row.withinPlan
        ? `Rescheduled meeting with ${student.label}${inProgram} recorded — no time charged.`
        : `Logged ${formatMinutes(row.minutes)} with ${student.label}${inProgram}${row.withinPlan ? "" : " as extra time"}.`,
    notes,
    subject: { kind: "student", id: row.studentId, name: student.label },
  };
}
