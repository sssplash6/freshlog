"use server";

import { revalidatePath } from "next/cache";

import { parseDateField } from "@/lib/actions/shared";
import { assertProgramScope } from "@/lib/authz";
import { EXCHANGE_STATUS, NOTIFICATION_TYPES, STUDENT_CHANGE, isArchived } from "@/lib/constants";
import { getCurrentUser } from "@/lib/dal";
import { formatDate, toDateInputValue } from "@/lib/format";
import {
  dateMovedNotice,
  dateRestoredNotice,
  newDeadline,
  recordDateMove,
} from "@/lib/grant-date-writes";
import { ARCHIVED_STUDENT, planMoves, type DatedGrant } from "@/lib/grant-dates";
import { notify, notificationHref } from "@/lib/notify";
import { prisma } from "@/lib/prisma";
import { studentsWithHours } from "@/lib/queries";
import { dateRows } from "@/lib/screens/program-dates";
import { programToday } from "@/lib/when";
import type { Prisma } from "@/generated/prisma/client";

/** One grant in an answer: named, so the reader can find it. */
export type MovedGrant = { id: string; student: string; whose: string };

export type MoveDatesState =
  | {
      ok: true;
      did: "moved" | "undone";
      /** The date chosen, or the one taken back. */
      date: string;
      done: MovedGrant[];
      /** Students behind `done`, each told once. */
      students: number;
      left: (MovedGrant & { why: string })[];
      /** Posted back to `undoMoveDates`; null when nothing moved. */
      undo: string | null;
    }
  | { ok: false; error: string }
  | null;

/** One moved grant, as its Undo sends it back. */
type Moved = { id: string; from: string; to: string; stage: string | null };

/** More rows than a program has; a longer list is not from the page. */
const MOST = 1000;
/** The way back closes a day after the move. The page offers it only until it is left. */
const UNDO_MS = 24 * 60 * 60 * 1000;
/** Hundreds of small writes, in one piece: longer than Prisma's five seconds at worst. */
const TX = { timeout: 30_000, maxWait: 10_000 };

const whoseOf = (kind: DatedGrant["kind"], mentor: string | null) =>
  kind === "bank" ? "Hour bank" : (mentor ?? "Not assigned yet");

/** " in Imkon", for a student who studies in more than one program. */
async function programNotes(studentIds: string[], programName: string) {
  const rows = await prisma.studentEnrollment.groupBy({
    by: ["studentId"],
    where: { studentId: { in: studentIds } },
    _count: true,
  });
  const several = new Set(rows.filter((r) => r._count > 1).map((r) => r.studentId));
  return (studentId: string) => (several.has(studentId) ? ` in ${programName}` : "");
}

/** Rows by student, for the one notice each of them gets. */
function byStudent<T extends { studentId: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(row.studentId, [...(groups.get(row.studentId) ?? []), row]);
  return groups;
}

/**
 * Write one grant's date, only over the date it was judged by. False when
 * somebody else moved it first; their date stands.
 */
async function writeDate(
  tx: Prisma.TransactionClient,
  grant: { id: string; studentId: string; programId: string; mentorId: string | null; deadline: Date },
  actorId: string,
  data: { deadline: Date; deadlineStage?: string | null }
): Promise<boolean> {
  const { count } = await tx.hourAllocation.updateMany({
    where: { id: grant.id, deadline: grant.deadline },
    data,
  });
  if (count === 0) return false;
  await recordDateMove(tx, grant, actorId, grant.deadline, data.deadline);
  return true;
}

/**
 * Move the use-by date of many grants of one program to one later day.
 *
 * What `setMentorAllocation` does for a new date and nothing else, by the same
 * rules (`lib/grant-dates.ts`): hours, money and tasks are not touched. A grant
 * the rules refuse stays as it is and is named in the answer; the others go
 * through. Each student gets one notice, however many of their grants moved.
 *
 * Every `grant` field is `<id>|<YYYY-MM-DD>`: the date the reader saw. A grant
 * that has another date by now was changed by somebody else since the page was
 * read, and is left alone.
 */
export async function moveDates(
  _prev: MoveDatesState,
  formData: FormData
): Promise<MoveDatesState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };
  const programId = String(formData.get("programId") ?? "");
  const denied = await assertProgramScope(actor, programId);
  if (denied) return denied;

  const parsed = parseDateField(formData.get("date"));
  if ("error" in parsed) return { ok: false, error: "Choose the new date." };
  const to = parsed.value;
  if (toDateInputValue(to) < programToday()) {
    return { ok: false, error: "Choose today or a later day." };
  }
  const seen = new Map(
    formData.getAll("grant").map((raw) => {
      const [id, day] = String(raw).split("|");
      return [id, day ?? ""] as const;
    })
  );
  if (seen.size === 0) return { ok: false, error: "Pick at least one row." };
  if (seen.size > MOST) return { ok: false, error: "That is too many rows at once." };

  const program = await prisma.program.findUnique({ where: { id: programId } });
  if (!program) return { ok: false, error: "You don't administer that program." };

  // The page's own read, archived students included so they can be named.
  const rows = await dateRows(
    await studentsWithHours(
      {
        enrollments: { some: { programId } },
        hourAllocations: { some: { id: { in: [...seen.keys()] }, programId } },
      },
      { programIds: [programId], includeArchived: true }
    ),
    programId,
    new Date()
  );
  const picked = rows.filter((r) => seen.has(r.id));
  const noteFor = await programNotes([...new Set(picked.map((r) => r.studentId))], program.name);

  const outcome = await prisma.$transaction(async (tx) => {
    // The dates again, from inside: the ones above are stale the moment a
    // second admin saves, and so are the bank's and the exchange's.
    const inside = await tx.hourAllocation.findMany({
      where: { programId, studentId: { in: picked.map((r) => r.studentId) } },
    });
    const now = new Map(inside.map((a) => [a.id, a]));
    const banks = new Map(inside.filter((a) => a.isBank).map((a) => [a.studentId, a.deadline]));
    const exchanges = new Map(
      (
        await tx.programExchange.findMany({
          where: {
            toProgramId: programId,
            studentId: { in: picked.map((r) => r.studentId) },
            status: EXCHANGE_STATUS.OPEN,
            enrollment: { isNot: null },
          },
        })
      ).map((e) => [e.studentId, e.deadline])
    );

    type Row = (typeof picked)[number];
    const left: { grant: Row; why: string }[] = [];
    const fresh = picked.flatMap((row) => {
      const current = now.get(row.id);
      if (!current || toDateInputValue(current.deadline) !== seen.get(row.id)) {
        left.push({
          grant: row,
          why: current
            ? `Somebody else changed this date to ${formatDate(current.deadline)} meanwhile.`
            : "Somebody else removed these hours meanwhile.",
        });
        return [];
      }
      if (row.unused <= 0) {
        left.push({ grant: row, why: "Nothing unused is left on it any more." });
        return [];
      }
      return [
        {
          ...row,
          deadline: current.deadline,
          bankEnds: banks.get(row.studentId) ?? null,
          exchangeEnds: exchanges.get(row.studentId) ?? null,
        },
      ];
    });

    const plan = planMoves(fresh, to, program.name);
    left.push(...plan.stays);
    const moved: (Row & { undo: Moved })[] = [];
    for (const row of plan.moves) {
      const current = now.get(row.id)!;
      if (await writeDate(tx, current, actor.id, newDeadline(current.deadline, to))) {
        moved.push({
          ...row,
          undo: {
            id: row.id,
            from: toDateInputValue(current.deadline),
            to: toDateInputValue(to),
            stage: current.deadlineStage,
          },
        });
      } else {
        left.push({ grant: row, why: "Somebody else changed this date meanwhile." });
      }
    }

    const users = new Map(
      (
        await tx.studentProfile.findMany({
          where: { id: { in: moved.map((m) => m.studentId) } },
          select: { id: true, userId: true },
        })
      ).map((p) => [p.id, p.userId])
    );
    const told = byStudent(moved);
    for (const [studentId, grants] of told) {
      await notify(tx, {
        to: [users.get(studentId)!],
        type: NOTIFICATION_TYPES.HOURS_GRANTED,
        actorId: actor.id,
        href: notificationHref.studentHome(),
        message: dateMovedNotice(
          grants.map((g) => ({ kind: g.kind, mentor: g.mentor?.name ?? null })),
          noteFor(studentId),
          to
        ),
      });
    }
    return { moved, left, students: told.size };
  }, TX);

  const named = (row: (typeof picked)[number]): MovedGrant => ({
    id: row.id,
    student: row.student.name ?? row.student.email,
    whose: whoseOf(row.kind, row.mentor?.name ?? null),
  });
  const left = outcome.left.map(({ grant, why }) => ({ ...named(grant), why }));
  // An id that is no grant of this program. Never named, and another program's
  // is not told apart from one that is gone, so an id cannot be used to ask.
  const unknown = seen.size - picked.length;
  if (unknown > 0) {
    left.push({
      id: "unknown",
      student: unknown === 1 ? "One more row" : `${unknown} more rows`,
      whose: "",
      why: `Not in ${program.name}.`,
    });
  }
  if (outcome.moved.length > 0 || left.length > 0) revalidatePath("/", "layout");
  return {
    ok: true,
    did: "moved",
    date: toDateInputValue(to),
    done: outcome.moved.map(named),
    students: outcome.students,
    left,
    undo: outcome.moved.length > 0 ? JSON.stringify(outcome.moved.map((m) => m.undo)) : null,
  };
}

const STAGES = new Set<unknown>([null, "UPCOMING_SENT", "PASSED_SENT"]);

function readUndo(raw: FormDataEntryValue | null): Moved[] | null {
  try {
    const items: unknown = JSON.parse(String(raw ?? ""));
    if (!Array.isArray(items) || items.length === 0 || items.length > MOST) return null;
    const good = items.every(
      (m) =>
        typeof m?.id === "string" &&
        "value" in parseDateField(m.from) &&
        "value" in parseDateField(m.to) &&
        STAGES.has(m.stage)
    );
    return good ? (items as Moved[]) : null;
  } catch {
    return null;
  }
}

/**
 * Take a move back: each grant gets its own old date again, and the reminder
 * stage it had with it, so nobody is reminded twice of a day they were already
 * reminded of.
 *
 * What the browser sends is checked against Changes: only a move this same
 * person made here within the day can be taken back, and only while the date is
 * still the one that move wrote. The notice of the move went out with it, since
 * holding it back would need a clock of its own to send it once the page is
 * closed; so the student gets a second one that corrects it.
 */
export async function undoMoveDates(
  _prev: MoveDatesState,
  formData: FormData
): Promise<MoveDatesState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };
  const programId = String(formData.get("programId") ?? "");
  const denied = await assertProgramScope(actor, programId);
  if (denied) return denied;
  const items = readUndo(formData.get("undo"));
  if (!items) return { ok: false, error: "There is nothing to undo." };
  const program = await prisma.program.findUnique({ where: { id: programId } });
  if (!program) return { ok: false, error: "You don't administer that program." };

  const involved = await prisma.hourAllocation.findMany({
    where: { id: { in: items.map((m) => m.id) }, programId },
    select: { studentId: true },
  });
  const noteFor = await programNotes(involved.map((a) => a.studentId), program.name);

  const outcome = await prisma.$transaction(async (tx) => {
    const grants = await tx.hourAllocation.findMany({
      where: { id: { in: items.map((m) => m.id) }, programId },
      include: { mentor: true, student: { include: { user: true } } },
    });
    const mine = await tx.studentChange.findMany({
      where: {
        programId,
        kind: STUDENT_CHANGE.DEADLINE,
        changedById: actor.id,
        studentId: { in: grants.map((g) => g.studentId) },
        createdAt: { gte: new Date(Date.now() - UNDO_MS) },
      },
    });
    const move = (studentId: string, mentorId: string | null, from: string | null, to: string | null) =>
      [studentId, mentorId, from, to].join("|");
    const moves = new Set(mine.map((c) => move(c.studentId, c.mentorId, c.oldValue, c.newValue)));
    const byId = new Map(items.map((m) => [m.id, m]));

    type Grant = (typeof grants)[number];
    const left: { grant: Grant; why: string }[] = [];
    const back: { grant: Grant; studentId: string; from: Date }[] = [];
    for (const grant of grants) {
      const item = byId.get(grant.id)!;
      const from = new Date(`${item.from}T00:00:00.000Z`);
      const why = isArchived(grant.student.user)
        ? ARCHIVED_STUDENT
        : toDateInputValue(grant.deadline) !== item.to
          ? `Somebody changed this date to ${formatDate(grant.deadline)} meanwhile.`
          : !moves.has(move(grant.studentId, grant.mentorId, item.from, item.to))
            ? "This move can't be undone any more."
            : null;
      if (why) {
        left.push({ grant, why });
      } else if (
        await writeDate(tx, grant, actor.id, { deadline: from, deadlineStage: item.stage })
      ) {
        back.push({ grant, studentId: grant.studentId, from });
      } else {
        left.push({ grant, why: "Somebody changed this date meanwhile." });
      }
    }

    const told = byStudent(back);
    for (const [studentId, rows] of told) {
      await notify(tx, {
        to: [rows[0].grant.student.userId],
        type: NOTIFICATION_TYPES.HOURS_GRANTED,
        actorId: actor.id,
        href: notificationHref.studentHome(),
        message: dateRestoredNotice(
          rows.map((r) => ({
            kind: r.grant.isBank ? "bank" : r.grant.mentorId ? "mentor" : "pool",
            mentor: r.grant.mentor ? (r.grant.mentor.name ?? r.grant.mentor.email) : null,
            from: r.from,
          })),
          noteFor(studentId),
          rows[0].grant.deadline
        ),
      });
    }
    return { back: back.map((b) => b.grant), left, students: told.size };
  }, TX);

  const named = (g: (typeof outcome.back)[number]): MovedGrant => ({
    id: g.id,
    student: g.student.user.name ?? g.student.user.email,
    whose: whoseOf(
      g.isBank ? "bank" : g.mentorId ? "mentor" : "pool",
      g.mentor ? (g.mentor.name ?? g.mentor.email) : null
    ),
  });
  if (outcome.back.length + outcome.left.length === 0) {
    return { ok: false, error: "There is nothing to undo." };
  }
  revalidatePath("/", "layout");
  return {
    ok: true,
    did: "undone",
    date: items[0].to,
    done: outcome.back.map(named),
    students: outcome.students,
    left: outcome.left.map(({ grant, why }) => ({ ...named(grant), why })),
    undo: null,
  };
}
