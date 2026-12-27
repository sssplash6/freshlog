import { noticeCategory, pushSwitch } from "@/lib/api/v1/account-forms";
import { bodyOf } from "@/lib/api/v1/body";
import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import type { WriteResult } from "@/lib/api/v1/types";
import { getCurrentUser } from "@/lib/dal";
import { setPushPreference } from "@/lib/push-preference";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * One category's Push switch, the reader's own (`setPushPreference`). Push is
 * the app's alone: the website has no switch for it, and no action.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ category: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const category = noticeCategory((await params).category);
  if (!category) return refused("Not found.", 404);
  const form = pushSwitch(await bodyOf(request));
  if (!("on" in form)) return refused(form.error, 400, { field: form.field });
  await setPushPreference(user.id, category, form.on);
  return ok({ ok: true } satisfies WriteResult);
}
