import { saveEntryYear } from "@/lib/actions/results";
import { bodyOf } from "@/lib/api/v1/body";
import { fromAction, inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import type { EntryYearChange } from "@/lib/api/v1/types";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Sets the year their university decisions are for, or clears it (`null`):
 * `saveEntryYear`, one for the whole list. The action checks the year is on offer.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { entryYear } = ((await bodyOf(request)) ?? {}) as Partial<Record<keyof EntryYearChange, unknown>>;
  if (entryYear !== null && !Number.isInteger(entryYear)) return refused("Pick the year of attendance.", 400, { field: "entryYear" });
  const form = new FormData();
  form.set("studentProfileId", (await params).id);
  form.set("entryYear", entryYear === null ? "" : String(entryYear));
  return fromAction(await saveEntryYear(null, form));
}
