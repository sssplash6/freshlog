import "server-only";

import { STUDENT_CHANGE } from "@/lib/constants";
import { formatFullDate } from "@/lib/format";
import { recordStudentChange } from "@/lib/student-changes";
import type { DatedGrant } from "@/lib/grant-dates";
import type { Prisma } from "@/generated/prisma/client";

/** The columns a new use-by date writes: a new deadline restarts the reminder cycle. */
export function newDeadline(from: Date, to: Date) {
  return from.getTime() === to.getTime()
    ? { deadline: to }
    : { deadline: to, deadlineStage: null };
}

/** The line in Changes a moved date leaves; none when it did not move. */
export function recordDateMove(
  tx: Prisma.TransactionClient,
  grant: { studentId: string; programId: string; mentorId: string | null },
  actorId: string,
  from: Date | null,
  to: Date
) {
  return recordStudentChange(tx, {
    studentId: grant.studentId,
    kind: STUDENT_CHANGE.DEADLINE,
    programId: grant.programId,
    mentorId: grant.mentorId,
    changedById: actorId,
    from,
    to,
  });
}

const listed = (names: readonly string[]) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

type Told = { kind: DatedGrant["kind"]; mentor: string | null };

/**
 * Whose time a notice is about, in the student's words. Alone, a bank or
 * unassigned time is just "your time"; beside a mentor's it has to be named, or
 * the sentence would leave it out.
 */
function yourTime(grants: readonly Told[], programNote: string): string {
  const mentors = grants.flatMap((g) => (g.mentor ? [g.mentor] : []));
  if (mentors.length === 0) return `your time${programNote}`;
  return listed([
    `your time${programNote} with ${listed(mentors)}`,
    ...(grants.some((g) => g.kind === "bank") ? ["your hour bank"] : []),
    ...(grants.some((g) => g.kind === "pool") ? ["your time with no mentor yet"] : []),
  ]);
}

/** One notice for everything of one student's that moved to one date. */
export function dateMovedNotice(
  grants: readonly Told[],
  programNote: string,
  to: Date
): string {
  return `The deadline for ${yourTime(grants, programNote)} was updated to ${formatFullDate(to)}.`;
}

/** The correction of that notice, when the move was taken back. */
export function dateRestoredNotice(
  grants: readonly (Told & { from: Date })[],
  programNote: string,
  takenBack: Date
): string {
  const byDate = new Map<number, (Told & { from: Date })[]>();
  for (const g of grants) {
    byDate.set(g.from.getTime(), [...(byDate.get(g.from.getTime()) ?? []), g]);
  }
  const back = [...byDate.values()]
    .sort((a, b) => a[0].from.getTime() - b[0].from.getTime())
    .map((same) => `${formatFullDate(same[0].from)} for ${yourTime(same, programNote)}`);
  return `The change of your deadline to ${formatFullDate(takenBack)} was taken back. It is again ${listed(back)}.`;
}
