import "server-only";

import { cache } from "react";

import { apdashConfig, apdashPeople, type ApdashPerson } from "@/lib/apdash-client";

/**
 * Is this email somebody with an account in the Admissions Program app too?
 * Compared as apdash stores it, lowercased and trimmed. Pure, for tests.
 */
export function inBothApps(
  email: string | null | undefined,
  people: readonly Pick<ApdashPerson, "email">[] | null
): boolean {
  const mine = email?.trim().toLowerCase();
  if (!mine || !people) return false;
  return people.some((p) => p.email === mine);
}

/**
 * Where the Consultations | Admissions programs switch sends this person, or
 * null for everybody who has no account over there — which, while the link is
 * not configured or apdash cannot be reached, is everybody. Request-cached; the
 * people list behind it is cached for five minutes (`apdash-client.ts`).
 */
export const admissionsSwitchHref = cache(
  async (user: { email: string | null }): Promise<string | null> => {
    const config = apdashConfig();
    if (!config) return null;
    return inBothApps(user.email, await apdashPeople()) ? config.publicUrl : null;
  }
);
