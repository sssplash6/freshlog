import { saveSat } from "@/lib/actions/applications";
import { bodyOf } from "@/lib/api/v1/body";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import type { SatChange } from "@/lib/api/v1/types";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Sets or clears the SAT alone (`saveSat`), as a Results card does: the rest
 * of the application (IELTS, school, GPA) is left as it is. "" clears it.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { sat } = ((await bodyOf(request)) ?? {}) as Partial<Record<keyof SatChange, unknown>>;
  if (typeof sat !== "string") return refused("That isn't a valid value.", 400, { field: "sat" });
  const form = new FormData();
  form.set("studentProfileId", (await params).id);
  form.set("sat", sat);
  return fromAction(await saveSat(null, form));
}
