import { getCurrentUser } from "@/lib/dal";
import { payCardFor } from "@/lib/pay-card";

/**
 * GET /api/pay/live — the signed-in mentor's live hours pay, as JSON: what
 * the card on /mentor (src/shared/hours-live/card.tsx) polls every minute
 * while the page is open. Only ever the viewer's own figures; nothing in the
 * request chooses whose.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return Response.json({ error: "Sign in." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  return Response.json(await payCardFor(user), { headers: { "Cache-Control": "no-store" } });
}
