import { saveApScore } from "@/lib/actions/applications";
import { bodyOf } from "@/lib/api/v1/body";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import type { ApScoreAdd } from "@/lib/api/v1/types";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Records an AP exam's score (`saveApScore`): one per subject, so a retake's
 * replaces the one before. The action checks the subject and the score.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const body = ((await bodyOf(request)) ?? {}) as Partial<Record<keyof ApScoreAdd, unknown>>;
  const form = new FormData();
  form.set("studentProfileId", (await params).id);
  for (const field of ["subject", "score"] as const) {
    const value = body[field] ?? "";
    if (typeof value !== "string") return refused("That isn't a valid value.", 400, { field });
    form.set(field, value);
  }
  return fromAction(await saveApScore(null, form));
}
