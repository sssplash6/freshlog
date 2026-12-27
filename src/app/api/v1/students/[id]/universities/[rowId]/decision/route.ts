import { setUniversityDecision } from "@/lib/actions/applications";
import { bodyOf } from "@/lib/api/v1/body";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import type { DecisionChange } from "@/lib/api/v1/types";
import { isDecision } from "@/lib/applications";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Records what a university on their list answered, or puts it back to
 * waiting (`null`): `setUniversityDecision`, asked of the row's student.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string; rowId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { decision } = ((await bodyOf(request)) ?? {}) as Partial<Record<keyof DecisionChange, unknown>>;
  if (decision !== null && !isDecision(decision)) return refused("That isn't a valid value.", 400, { field: "decision" });
  const { id, rowId } = await params;
  const form = new FormData();
  form.set("studentProfileId", id);
  form.set("id", rowId);
  form.set("decision", decision ?? "");
  return fromAction(await setUniversityDecision(null, form));
}
