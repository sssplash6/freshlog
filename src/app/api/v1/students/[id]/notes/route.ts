import { addStudentNote } from "@/lib/actions/student-notes";
import { managedStudent } from "@/lib/api/v1/admin-student";
import { bodyOf } from "@/lib/api/v1/body";
import { fromAction, inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import { readerFor } from "@/lib/api/v1/sessions";
import { notesFor } from "@/lib/api/v1/student-notes";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * The admins' notes about a student (GET, `StudentNotes`), and a new one
 * (POST, `StudentNoteAdd`, through the website's `addStudentNote`). Only a
 * reader who manages the student reads them, as on the website, where the
 * Notes button is drawn for nobody else: anyone else gets the 404 a missing
 * student gets. A reader who manages them and administers none of their
 * programs (a Leader or Sales grant) reads them and is refused a new one.
 */
export async function GET(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const reader = await readerFor(user);
  const managed = await managedStudent(reader, (await params).id);
  if (!managed) return refused("Not found.", 404);
  return ok(await notesFor(reader, managed.profile));
}

export async function POST(request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { id } = await params;
  const managed = await managedStudent(await readerFor(user), id);
  if (!managed) return refused("Not found.", 404);
  if (!managed.writes) return refused("You don't administer any program this student is in.", 403);
  const body = await bodyOf(request);
  if (!body) return refused("Send the note as JSON.", 400);
  const form = new FormData();
  form.set("studentProfileId", id);
  form.set("programId", typeof body.program === "string" ? body.program : "");
  form.set("body", typeof body.body === "string" ? body.body : "");
  return fromAction(await addStudentNote(null, form));
}
