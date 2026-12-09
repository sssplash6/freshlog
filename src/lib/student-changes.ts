import "server-only";

import type { StudentChangeKind } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";

/**
 * The one writer of `StudentChange`: what somebody changed about a student,
 * other than minutes.
 *
 * Called from inside the action that makes the change, with the same client
 * the change is written through, so the record and the change land together or
 * not at all. An audit row written after the transaction is one a crash can
 * lose, and a log with holes in it is worse than none: it is believed.
 *
 * A change that changes nothing writes nothing. The forms here post every
 * field back whether or not it was touched, and a log that said "moved the
 * use-by date: October 3 → October 3" each time an admin topped up an hour
 * would teach its readers to skip the rows about dates.
 */

type Change = {
  studentId: string;
  kind: StudentChangeKind;
  /** The program it happened in; left out for a change to the person themself. */
  programId?: string | null;
  /** The mentor whose time or task it was. */
  mentorId?: string | null;
  /** Who did it: the person who pressed the button. */
  changedById: string | null;
  /** A task's title, where a program and a mentor do not say what changed. */
  subject?: string | null;
  /** Before and after. A Date is kept as its calendar day. */
  from?: string | number | Date | null;
  to?: string | number | Date | null;
};

type Row = {
  studentId: string;
  kind: string;
  programId: string | null;
  mentorId: string | null;
  changedById: string | null;
  subject: string | null;
  oldValue: string | null;
  newValue: string | null;
};

/** `prisma` or a transaction's client: the one table is all this file writes. */
type Writer = {
  studentChange: { create: (args: { data: Row }) => PromiseLike<unknown> };
};

const asText = (value: Change["from"]): string | null =>
  value == null
    ? null
    : value instanceof Date
      ? toDateInputValue(value)
      : String(value);

/**
 * The row a change is written as, or null for one that changes nothing. For
 * the one caller that cannot `await` inside its transaction (a batch of
 * queries, `archive`): everybody else calls `recordStudentChange`.
 */
export function studentChangeRow(change: Change): Row | null {
  const oldValue = asText(change.from);
  const newValue = asText(change.to);
  // Only a change that states a before or an after can be "no change": an
  // approval or an archive states neither, and is always worth its row. Asked
  // of the keys and not the values, since "no date" to "no date" is no change
  // either and both of its values are null.
  const stated = "from" in change || "to" in change;
  if (stated && oldValue === newValue) return null;
  return {
    studentId: change.studentId,
    kind: change.kind,
    programId: change.programId ?? null,
    mentorId: change.mentorId ?? null,
    changedById: change.changedById,
    subject: change.subject ?? null,
    oldValue,
    newValue,
  };
}

export async function recordStudentChange(db: Writer, change: Change): Promise<void> {
  const data = studentChangeRow(change);
  if (data) await db.studentChange.create({ data });
}
