"use server";

import { revalidatePath } from "next/cache";

import { adminWriteScope, scopeCovers } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import { MAX_STUDENT_NOTE } from "@/lib/student-notes";
import type { ActionState } from "@/lib/actions/shared";

/**
 * Admin notes on a student: add one, correct your own, delete your own.
 *
 * Who may write is who may change the student in that program: an ADMIN grant
 * in the note's program, or a platform admin. A LEADER or SALES grant reads
 * the notes and writes none, as it reads the rest of the page. A mentor and
 * the student never see them, so none of these answers them either.
 *
 * A note belongs to whoever wrote it. Nobody else can change its words, since
 * the name above them says who said so. Its writer may delete it; so may a
 * platform admin, who is who is left when the writer has moved on.
 *
 * Every refusal about a note or a student that exists reads the same as one
 * about a row that does not, so none of them says what is there.
 */

const NOT_YOURS_TO_ADD = "You can't add a note for that student.";
const NOT_YOURS_TO_CHANGE = "That note isn't yours to change.";

/** The words, trimmed: required, and within the limit. */
function parseBody(formData: FormData): { body: string } | { error: string } {
  // A browser posts a textarea's line breaks as CRLF; kept as one character,
  // so the limit counts what was typed and "saved as it was" compares equal.
  const body = String(formData.get("body") ?? "").replace(/\r\n?/g, "\n").trim();
  if (!body) return { error: "Write the note first." };
  if (body.length > MAX_STUDENT_NOTE) {
    return { error: `Keep the note under ${MAX_STUDENT_NOTE} characters.` };
  }
  return { body };
}

/** Write a note about a student, in one of the programs they are in. */
export async function addStudentNote(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };

  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const programId = String(formData.get("programId") ?? "");
  const student = await prisma.studentProfile.findUnique({
    where: { id: studentProfileId },
    select: { id: true, enrollments: { select: { programId: true } } },
  });
  const scope = await adminWriteScope(actor);
  // Two programs they could mean and none said: the form's own select, left
  // unpicked. Asked before the gate only for somebody who passes it for one of
  // the student's programs, so it says nothing to anybody else.
  if (
    !programId &&
    student?.enrollments.some((e) => scopeCovers(scope, e.programId))
  ) {
    return { ok: false, error: "Pick the program the note is for.", field: "programId" };
  }
  // A program the student is in, and one the actor administers. A note filed
  // under a program they are not in would be read by admins who cannot open them.
  if (
    !student ||
    !student.enrollments.some((e) => e.programId === programId) ||
    !scopeCovers(scope, programId)
  ) {
    return { ok: false, error: NOT_YOURS_TO_ADD };
  }

  const parsed = parseBody(formData);
  if ("error" in parsed) return { ok: false, error: parsed.error, field: "body" };

  await prisma.studentNote.create({
    data: { studentId: student.id, programId, authorId: actor.id, body: parsed.body },
  });

  revalidatePath(`/students/${student.id}`);
  return { ok: true, message: "Note added." };
}

/** Correct the words of a note you wrote. */
export async function editStudentNote(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };

  const note = await prisma.studentNote.findUnique({
    where: { id: String(formData.get("noteId") ?? "") },
  });
  // Still an admin of its program: a grant taken away takes the pen with it.
  if (
    !note ||
    note.authorId !== actor.id ||
    !scopeCovers(await adminWriteScope(actor), note.programId)
  ) {
    return { ok: false, error: NOT_YOURS_TO_CHANGE };
  }

  const parsed = parseBody(formData);
  if ("error" in parsed) return { ok: false, error: parsed.error, field: "body" };

  // Saved as it was is not an edit, and must not mark the note "edited".
  if (parsed.body !== note.body) {
    await prisma.studentNote.update({
      where: { id: note.id },
      data: { body: parsed.body, editedAt: new Date() },
    });
    revalidatePath(`/students/${note.studentId}`);
  }
  return { ok: true, message: "Note saved." };
}

/** Delete a note: its writer, or a platform admin. */
export async function deleteStudentNote(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };

  const note = await prisma.studentNote.findUnique({
    where: { id: String(formData.get("noteId") ?? "") },
  });
  const own =
    note?.authorId === actor.id &&
    scopeCovers(await adminWriteScope(actor), note.programId);
  if (!note || !(own || actor.platformAdmin)) {
    return { ok: false, error: NOT_YOURS_TO_CHANGE };
  }

  await prisma.studentNote.delete({ where: { id: note.id } });
  revalidatePath(`/students/${note.studentId}`);
  return { ok: true, message: "Note deleted." };
}
