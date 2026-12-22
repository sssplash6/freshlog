import { saveResult } from "@/lib/actions/results";
import { bodyOf } from "@/lib/api/v1/body";
import { resultForm } from "@/lib/api/v1/result-forms";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/** Corrects one result row on their card (`saveResult` with its `id`): staff's entry, or the student's report. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; resultId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { id, resultId } = await params;
  const form = resultForm(await bodyOf(request), { studentProfileId: id, id: resultId });
  if (!(form instanceof FormData)) return refused(form.error, 400, { field: form.field });
  return fromAction(await saveResult(null, form));
}
