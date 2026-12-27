import { archiveStudent, restoreStudent } from "@/lib/actions/archive";
import type { ActionState } from "@/lib/actions/shared";
import { managedStudent } from "@/lib/api/v1/admin-student";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import { readerFor } from "@/lib/api/v1/sessions";
import { getCurrentUser } from "@/lib/dal";
import type { User } from "@/generated/prisma/client";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Archives a student who has left (POST) or brings them back (DELETE), through
 * the website's `archiveStudent` and `restoreStudent`: their record is kept
 * whole, and they lose or regain their sign-in and their place on every list.
 * The answer's `message` is the website's sentence ("Aziz is archived. Their
 * hours and history are kept.").
 *
 * Whoever does it must administer EVERY program the student is in; the action
 * says so in its words when they don't. A student the reader does not read is
 * a 404, like one who does not exist; one they read and may not change (a
 * Leader or Sales grant) is a 403.
 */
export async function POST(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  return run(user, (await params).id, archiveStudent);
}

export async function DELETE(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  return run(user, (await params).id, restoreStudent);
}

async function run(user: User, id: string, action: (prev: ActionState, form: FormData) => Promise<ActionState>) {
  const managed = await managedStudent(await readerFor(user), id);
  if (!managed) return refused("Not found.", 404);
  if (!managed.writes) return refused("You don't administer any program this student is in.", 403);
  const form = new FormData();
  form.set("studentProfileId", id);
  return fromAction(await action(null, form));
}
