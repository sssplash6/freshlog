import { removeOwnResult } from "@/lib/actions/results";
import { fromAction, inactive, mayUse, signInAgain } from "@/lib/api/v1/respond";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/** Takes back a report of their own (`removeOwnResult`). Staff's entries are not theirs to remove. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const form = new FormData();
  form.set("id", (await params).id);
  return fromAction(await removeOwnResult(null, form));
}
