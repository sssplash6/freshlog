import { archiveMentor, restoreMentor } from "@/lib/actions/archive";
import type { ActionState } from "@/lib/actions/shared";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import { canAdministerMentor, canManageMentor } from "@/lib/authz";
import { canActAsMentor, ROLES } from "@/lib/constants";
import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Archives a mentor who has left (POST) or brings them back (DELETE), through
 * the website's `archiveMentor` and `restoreMentor`: their pairings, sessions
 * and the hours students hold with them are kept. The answer's `message` is the
 * website's sentence.
 *
 * The record's own gate first: a mentor the reader does not manage is a 404,
 * like one who does not exist, and one they read but may not change (the
 * website's page offers them no Archive) a 403. Then the action's rule: an
 * admin of every program they mentor in, a platform admin for one who is also
 * an admin, never one's own account, in its words.
 */
export async function POST(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  return run(user, (await params).id, archiveMentor);
}

export async function DELETE(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  return run(user, (await params).id, restoreMentor);
}

async function run(user: User, id: string, action: (prev: ActionState, form: FormData) => Promise<ActionState>) {
  const mentor = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, isMentor: true } });
  if (!mentor || !canActAsMentor(mentor) || user.role === ROLES.STUDENT || !(await canManageMentor(user, id))) {
    return refused("Not found.", 404);
  }
  if (!(await canAdministerMentor(user, id))) return refused("You don't administer any program this mentor works in.", 403);
  const form = new FormData();
  form.set("mentorId", id);
  return fromAction(await action(null, form));
}
