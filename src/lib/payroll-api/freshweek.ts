import "server-only";

import { LiveHoursUnreadable, parseLiveHours, type LiveHours } from "@/shared/hours-live/view";

/**
 * The other direction of the payroll link: this app asking FreshWeek, server
 * to server, for one mentor's live hours pay — the card on /mentor
 * (src/shared/hours-live). Freshlog knows the hours and rates; only FreshWeek
 * knows which sessions are filed and paid and what the next request comes to,
 * so it works the card out (calling back here for the hours, as its payroll
 * always does) and we show what it sends.
 *
 * Configured by FRESHWEEK_URL, and authorised with the PAYROLL_API_SECRET
 * FreshWeek already uses to call us — one secret, both directions. Either
 * unset: no card for anybody.
 *
 * Read-only and display-only: nothing here moves money, and any failure —
 * FreshWeek down, slow, or answering something unreadable — shows as the
 * card's "couldn't refresh", never as a figure.
 */

/** FreshWeek answers after asking Freshlog itself (up to ~16 s on a bad day). */
const TIMEOUT_MS = 20_000;

export function freshweekConfigured(): boolean {
  return Boolean(process.env.FRESHWEEK_URL && process.env.PAYROLL_API_SECRET);
}

/** Where a mentor files their pay request: FreshWeek's payroll page. */
export function freshweekPayrollUrl(): string {
  return new URL("payroll", withSlash(process.env.FRESHWEEK_URL || "https://www.freshweek.org")).toString();
}

function withSlash(base: string): string {
  return base.endsWith("/") ? base : `${base}/`;
}

/** One mentor's card, by their email here. */
export async function liveHoursFromFreshWeek(email: string): Promise<LiveHours> {
  const base = process.env.FRESHWEEK_URL;
  const secret = process.env.PAYROLL_API_SECRET;
  if (!base || !secret) return { state: "none" };
  const url = new URL(
    `api/hours/v1/live?email=${encodeURIComponent(email.trim().toLowerCase())}`,
    withSlash(base)
  );
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${secret}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseLiveHours(await res.json());
  } catch (e) {
    console.error(
      "[pay-card] FreshWeek live hours failed",
      e instanceof LiveHoursUnreadable ? e.message : e
    );
    return { state: "unavailable", message: "Couldn't reach FreshWeek." };
  }
}
