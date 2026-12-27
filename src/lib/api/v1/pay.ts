import "server-only";

import type { PayLive } from "@/lib/api/v1/types";
import { monthKeys, monthView, rateOnDay, type LiveHours } from "@/shared/hours-live/view";

const cents = (minuteCents: number) => Math.round(minuteCents / 60);

/**
 * The card's figures for the app: FreshWeek's answer (`payCardFor`, the card
 * the website's mentor Home renders and /api/pay/live polls) with this month
 * worked out by the card's own arithmetic (`monthView`), so the phone shows the
 * website's figures without a copy of it.
 */
export function payLiveOf(live: LiveHours, payroll: string): PayLive {
  if (live.state !== "ok") return live;
  const { data } = live;
  const months = monthKeys(data.startsOn, data.today);
  const key = months.length > 0 ? months[months.length - 1] : null;
  const view = key ? monthView(data, key) : null;
  const today = view?.days.find((d) => d.today) ?? null;
  return {
    state: "ok",
    generatedAt: data.generatedAt,
    today: data.today,
    startsOn: data.startsOn,
    startRate: rateOnDay(data.rates, data.startsOn),
    month: view && {
      month: view.key,
      cents: cents(view.minuteCents),
      todayCents: today ? cents(today.minuteCents) : 0,
      minutes: view.minutes,
      sessions: view.sessionCount,
      rates: view.rates,
      missedSessions: view.missedCount,
      missedMinutes: view.missedMinutes,
      open: cents(view.byStatus.open),
      filed: cents(view.byStatus.filed),
      paid: cents(view.byStatus.paid),
    },
    next: data.next,
    payroll,
  };
}
