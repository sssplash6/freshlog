import { reportResult } from "@/lib/actions/results";
import { bodyOf } from "@/lib/api/v1/body";
import { resultForm } from "@/lib/api/v1/result-forms";
import { fromAction, inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import { ownResultsFor } from "@/lib/api/v1/results";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * The website's Your results (`ownResultsFor`): where the student may report
 * and what they have sent. A 404 to anybody the page is one to: not a
 * student, or none of their programs asks.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const own = await ownResultsFor(user);
  if (!own) return refused("Not found.", 404);
  return ok(own);
}

/**
 * Reports a result of their own (`reportResult`), to a program of theirs that
 * asks for that kind. A second report about the same thing replaces the first.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const form = resultForm(await bodyOf(request), {});
  if (!(form instanceof FormData)) return refused(form.error, 400, { field: form.field });
  return fromAction(await reportResult(null, form));
}
