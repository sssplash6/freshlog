import { scopeCovers, scopeProgramFilter, studentScope } from "@/lib/authz";
import { enrollmentLabel } from "@/lib/enrollments";
import { studentNotes } from "@/lib/screens/student-notes";
import { MAX_STUDENT_NOTE } from "@/lib/student-notes";

import type { ManagedStudent } from "./admin-student";
import { nameOf, type Reader } from "./sessions";
import type { StudentNotes } from "./types";

/**
 * A student's notes as the website's Notes button lists them on their page, for a reader who manages them
 * (`managedStudent`): the reader's programs' notes, who may correct or delete each, and where they may add one.
 */
export async function notesFor(reader: Reader, profile: ManagedStudent): Promise<StudentNotes> {
  const { user } = reader;
  const [notes, visible] = await Promise.all([
    studentNotes(profile.id, scopeProgramFilter(reader.read)),
    studentScope(user, profile),
  ]);
  const enrollments = profile.enrollments.filter((e) => visible.includes(e.programId));
  // A program's name on a note only when they could be about more than one.
  const programCount = new Set([...enrollments.map((e) => e.programId), ...notes.map((n) => n.program.id)]).size;
  return {
    notes: notes.map((n) => {
      // A note is its writer's to correct, while they still administer its program; a platform admin may delete one.
      const own = n.author?.id === user.id && scopeCovers(reader.write, n.program.id);
      return {
        id: n.id,
        body: n.body,
        at: n.at.toISOString(),
        edited: n.editedAt != null,
        author: n.author ? { id: n.author.id, name: nameOf(n.author) } : null,
        program: programCount > 1 ? n.program.name : null,
        can: { edit: own, delete: own || user.platformAdmin },
      };
    }),
    programs: enrollments.filter((e) => scopeCovers(reader.write, e.programId)).map((e) => ({ id: e.programId, label: enrollmentLabel(e) })),
    max: MAX_STUDENT_NOTE,
  };
}
