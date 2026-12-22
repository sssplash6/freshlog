import { payLiveOf } from "@/lib/api/v1/pay";
import { inactive, mayUse, ok, signInAgain } from "@/lib/api/v1/respond";
import { getCurrentUser } from "@/lib/dal";
import { payCardFor } from "@/lib/pay-card";
import { freshweekPayrollUrl } from "@/lib/payroll-api/freshweek";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * The reader's own live hours pay, as the website's /api/pay/live answers
 * it: only ever the viewer's figures, `none` for anybody without a rate here
 * (FreshWeek is not asked for them). Nothing in the request chooses whose.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  return ok(payLiveOf(await payCardFor(user), freshweekPayrollUrl()));
}
