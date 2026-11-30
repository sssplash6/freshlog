import "server-only";

import { canActAsMentor } from "@/lib/constants";
import { ratesOf } from "@/lib/pay-data";
import { freshweekConfigured, liveHoursFromFreshWeek } from "@/lib/payroll-api/freshweek";
import type { LiveHours } from "@/shared/hours-live/view";

/** The cookie that remembers a mentor hid the hours-pay card on /mentor. */
export const PAY_CARD_COOKIE = "fl_pay_card";

/**
 * The live hours-pay card for whoever is signed in: what the /mentor page
 * renders first and what /api/pay/live answers each minute after.
 *
 * Only a mentor with a rate here asks FreshWeek anything — everyone else has
 * no card, and FreshWeek is not called for them. FreshWeek decides the rest
 * exactly as for its own dashboard: department leads, who keep a typed
 * salary, get no card there and none here.
 *
 * Their own figures only: the email asked about is the viewer's.
 */
export async function payCardFor(user: {
  id: string;
  email: string;
  role: string;
  isMentor?: boolean | null;
}): Promise<LiveHours> {
  if (!freshweekConfigured() || !canActAsMentor(user)) return { state: "none" };
  if ((await ratesOf(user.id)).length === 0) return { state: "none" };
  return liveHoursFromFreshWeek(user.email);
}
