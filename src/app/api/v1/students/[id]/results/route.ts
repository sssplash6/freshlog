import { saveResult } from "@/lib/actions/results";
import { bodyOf } from "@/lib/api/v1/body";
import { resultForm } from "@/lib/api/v1/result-forms";
import { fromAction, inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import { studentResultsFor } from "@/lib/api/v1/results";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * One student's card on the website's Results (`studentResultsFor`), with the
 * form's words. A student none of whose results the reader reads and one who
 * does not exist are answered alike.
 */
export async function GET(_request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const results = await studentResultsFor(user, (await params).id);
  if (!results) return refused("Not found.", 404);
  return ok(results);
}

/**
 * Records a result for them (`saveResult`), in a program of theirs the reader
 * administers. The same thing recorded again is one result: it replaces the
 * first, as a retake's score does.
 */
export async function POST(request: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const form = resultForm(await bodyOf(request), { studentProfileId: (await params).id });
  if (!(form instanceof FormData)) return refused(form.error, 400, { field: form.field });
  return fromAction(await saveResult(null, form));
}
