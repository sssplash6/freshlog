import { deleteStudentNote, editStudentNote } from "@/lib/actions/student-notes";
import { bodyOf } from "@/lib/api/v1/body";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * One admin note about a student: its writer corrects it (PATCH,
 * `StudentNoteEdit`), and its writer or a platform admin deletes it (DELETE),
 * through the website's `editStudentNote` and `deleteStudentNote`. The actions
 * are the gate: a note somebody may not change answers as one that does not
 * exist, "That note isn't yours to change.", so neither says what is there.
 */
export async function PATCH(request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const body = await bodyOf(request);
  if (!body) return refused("Send the note as JSON.", 400);
  const form = new FormData();
  form.set("noteId", (await params).id);
  form.set("body", typeof body.body === "string" ? body.body : "");
  return fromAction(await editStudentNote(null, form));
}

export async function DELETE(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const form = new FormData();
  form.set("noteId", (await params).id);
  return fromAction(await deleteStudentNote(null, form));
}
