import { inactive, mayUse, ok, signInAgain } from "@/lib/api/v1/respond";
import type { AdmissionsApp } from "@/lib/api/v1/types";
import { admissionsSwitchHref } from "@/lib/apdash-switch";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * The website's app switch (Consultations | Admissions programs) for the app:
 * the Admissions Program app's address for somebody with an account there too,
 * else null. Five minutes' cache and a five-second limit behind it
 * (`apdash-client.ts`); anything wrong is null, as on the website.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  return ok({ url: await admissionsSwitchHref(user) } satisfies AdmissionsApp);
}
