import * as z from "zod";

import { addStudentNote, deleteStudentNote, editStudentNote } from "@/lib/actions/student-notes";
import { nameOf } from "@/lib/api/v1/sessions";
import { canManageStudent, scopeCovers, scopeProgramFilter } from "@/lib/authz";
import type { ToolContext } from "@/lib/mcp/context";
import { data, defineTool, formOf, id, NOT_FOUND, pageOf, paging, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { answerOf } from "@/lib/mcp/tools/applications/shared";
import { prisma } from "@/lib/prisma";
import { studentNotes } from "@/lib/screens/student-notes";
import { MAX_STUDENT_NOTE } from "@/lib/student-notes";

/**
 * What the admins of a program write down about a student for each other.
 *
 * Every tool here asks `canManageStudent` first: a grant in one of the student's
 * programs. Being the student's mentor is not one, and neither is being the
 * student, so nobody else is told even that a note exists.
 */

const staffOnly = ({ facts }: ToolContext) => facts.isStaff();

const body = z.string().trim().min(1).max(MAX_STUDENT_NOTE);

/** The student, for a reader who manages them; null for anybody else and for nobody. */
async function managed({ user }: ToolContext, studentId: string) {
  const student = await prisma.studentProfile.findUnique({
    where: { id: studentId },
    select: {
      id: true,
      user: { select: { name: true, email: true } },
      enrollments: { select: { programId: true, program: { select: { name: true } } } },
    },
  });
  return student && (await canManageStudent(user, student)) ? student : null;
}

/** Whether this note is one the reader has on a student's page. */
async function sees(ctx: ToolContext, noteId: string): Promise<boolean> {
  const note = await prisma.studentNote.findUnique({ where: { id: noteId }, select: { studentId: true, programId: true } });
  return note !== null && scopeCovers(await ctx.facts.adminScope(), note.programId) && (await managed(ctx, note.studentId)) !== null;
}

const listStudentNotes = defineTool({
  name: "list_student_notes",
  title: "Read the admin notes on a student",
  description:
    "What program staff wrote about a student for each other (payments, penalties, agreements), newest first, from the programs the signed-in person is staff of. Students and mentors never see these notes: do not pass them on. add_to lists the programs a new note can go in.",
  group: "students",
  kind: "read",
  input: z.object({ student_id: id("The student."), ...paging(50, 20) }).strict(),
  available: staffOnly,
  run: async (ctx, { student_id, limit, offset }) => {
    const student = await managed(ctx, student_id);
    if (!student) return refused(NOT_FOUND, "student_id");
    const { user, facts } = ctx;
    const [notes, write] = await Promise.all([
      studentNotes(student.id, scopeProgramFilter(await facts.adminScope())),
      facts.writeScope(),
    ]);
    const { items, total, next_offset } = pageOf(notes.reverse(), { limit, offset });
    return data({
      student: { student_id: student.id, name: nameOf(student.user), url: siteUrl(`/students/${student.id}`) },
      notes: items.map((note) => {
        const own = note.author?.id === user.id && scopeCovers(write, note.program.id);
        return {
          note_id: note.id,
          body: note.body,
          at: note.at,
          edited_at: note.editedAt,
          author: note.author ? nameOf(note.author) : "Deleted account",
          program: note.program.name,
          can_edit: own,
          can_delete: own || user.platformAdmin,
        };
      }),
      total,
      next_offset,
      add_to: student.enrollments
        .filter((e) => scopeCovers(write, e.programId))
        .map((e) => ({ program_id: e.programId, name: e.program.name })),
    });
  },
});

const addNote = defineTool({
  name: "add_student_note",
  title: "Add an admin note on a student",
  description: `Writes a note about a student for the staff of one of their programs. Only an admin of that program can add one. Its staff read it with the writer's name; the student and their mentors never do, and nobody is notified. At most ${MAX_STUDENT_NOTE} characters.`,
  group: "students",
  kind: "write",
  input: z
    .object({
      student_id: id("The student."),
      program_id: id("The program the note is for, from add_to in list_student_notes. Can be left out when there is only one.").optional(),
      body: body.describe("The note."),
    })
    .strict(),
  available: staffOnly,
  run: async (ctx, { student_id, program_id, body: words }) => {
    const student = await managed(ctx, student_id);
    if (!student) return refused(NOT_FOUND, "student_id");
    const write = await ctx.facts.writeScope();
    const mine = student.enrollments.filter((e) => scopeCovers(write, e.programId));
    // The form sends the only program without asking, and asks when there are two.
    const programId = program_id ?? (mine.length === 1 ? mine[0].programId : undefined);
    return answerOf(await addStudentNote(null, formOf({ studentProfileId: student.id, programId, body: words })));
  },
});

const editNote = defineTool({
  name: "edit_student_note",
  title: "Correct my note on a student",
  description:
    "Replaces the words of an admin note the signed-in person wrote; the earlier words are not kept and the note is marked edited. Nobody can change somebody else's note. Nobody is notified.",
  group: "students",
  kind: "write",
  idempotent: true,
  input: z
    .object({ note_id: id("The note, from list_student_notes."), body: body.describe("The whole note as it should read now.") })
    .strict(),
  available: staffOnly,
  run: async (ctx, { note_id, body: words }) => {
    if (!(await sees(ctx, note_id))) return refused(NOT_FOUND, "note_id");
    return answerOf(await editStudentNote(null, formOf({ noteId: note_id, body: words })));
  },
});

const deleteNote = defineTool({
  name: "delete_student_note",
  title: "Delete an admin note",
  description:
    "Deletes an admin note on a student for every member of staff, for good. Only its writer or a platform admin can. Nobody is notified.",
  group: "students",
  kind: "destructive",
  input: z.object({ note_id: id("The note, from list_student_notes.") }).strict(),
  available: staffOnly,
  run: async (ctx, { note_id }) => {
    if (!(await sees(ctx, note_id))) return refused(NOT_FOUND, "note_id");
    return answerOf(await deleteStudentNote(null, formOf({ noteId: note_id })));
  },
});

export const notes: AnyTool[] = [listStudentNotes, addNote, editNote, deleteNote];
