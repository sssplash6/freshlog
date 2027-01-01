import { mentorAccessLevels } from "@/lib/api/v1/mentors";
import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import { readerFor } from "@/lib/api/v1/sessions";
import { scopeIsEmpty } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * The kinds of access a mentor can have, each with what it allows now: the
 * choice Register a mentor and Edit mentor draw (`MentorAccessField` on the
 * website, with the words behind its "i"). A reader who may change no program
 * is answered like a page that does not exist, as the program options are.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const reader = await readerFor(user);
  if (scopeIsEmpty(reader.write)) return refused("Not found.", 404);
  return ok(await mentorAccessLevels());
}
