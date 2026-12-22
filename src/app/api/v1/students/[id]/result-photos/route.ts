import { addResultPhoto } from "@/lib/actions/applications";
import { multipartOf } from "@/lib/api/v1/account-forms";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Puts a photo on their Results card (`addResultPhoto`): the request's
 * multipart body, one image as "photo". The app shrinks it first, as the
 * browser does; the action sniffs the bytes and checks the size and the
 * card's limit either way. Whose card is the path's, never the body's.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const form = await multipartOf(request);
  if (!form) return refused("Send the photo as multipart/form-data.", 400, { field: "photo" });
  form.set("studentProfileId", (await params).id);
  const result = await addResultPhoto(form);
  return fromAction(result && !result.ok ? { ...result, field: result.field ?? "photo" } : result);
}
