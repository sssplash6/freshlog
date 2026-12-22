import "server-only";

import { prisma } from "@/lib/prisma";

/**
 * A student's admin notes, read once for the Notes button on
 * `/students/[id]`: what the program's admins wrote down about them for each
 * other, oldest first, the way a comment thread reads.
 *
 * WHAT A READER MAY SEE is the reader's programs, not the student's, as the
 * change log is read (`screens/student-changes.ts`) and for its reason. A note
 * names the program it was written in, and `programIds` is every program the
 * reader has a grant in (undefined for a platform admin, who reads them all).
 * So an admin of Global Admissions opening a student who also studies in the
 * Master's Program reads Global Admissions' notes and none of the other's; and
 * a note written in a program the student has since left is still there for
 * that program's admins.
 *
 * Never read for a mentor or a student: the page asks only for a reader who
 * manages the student, and so does the app's `GET /api/v1/students/:id/notes`.
 */

/** The most notes sent to the page: the latest ones, which are the ones read. */
const NOTE_CAP = 200;

type Person = {
  id: string;
  name: string | null;
  email: string;
  avatarUpdatedAt: Date | null;
};

export type StudentNoteEntry = {
  id: string;
  body: string;
  at: Date;
  /** When its writer last corrected it; null as first written. */
  editedAt: Date | null;
  /** Who wrote it; null for an account since deleted. */
  author: Person | null;
  program: { id: string; name: string };
};

export async function studentNotes(
  studentId: string,
  /** The reader's programs; undefined reads every program's. */
  programIds: readonly string[] | undefined
): Promise<StudentNoteEntry[]> {
  const rows = await prisma.studentNote.findMany({
    where: {
      studentId,
      ...(programIds ? { programId: { in: [...programIds] } } : {}),
    },
    include: {
      author: { select: { id: true, name: true, email: true, avatarUpdatedAt: true } },
      program: { select: { id: true, name: true } },
    },
    // The id breaks a tie, so two notes of one instant keep one order.
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: NOTE_CAP,
  });
  return rows.reverse().map((n) => ({
    id: n.id,
    body: n.body,
    at: n.createdAt,
    editedAt: n.editedAt,
    author: n.author,
    program: n.program,
  }));
}
