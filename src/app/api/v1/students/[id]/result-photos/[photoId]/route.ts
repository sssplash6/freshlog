import { removeResultPhoto } from "@/lib/actions/applications";
import { fromAction, inactive, mayUse, signInAgain } from "@/lib/api/v1/respond";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/** Takes a photo off their Results card (`removeResultPhoto`). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; photoId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { id, photoId } = await params;
  const form = new FormData();
  form.set("studentProfileId", id);
  form.set("id", photoId);
  return fromAction(await removeResultPhoto(form));
}
