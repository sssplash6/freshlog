import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import type { ApiPay } from "@/lib/api/v1/types";
import { canActAsMentor } from "@/lib/constants";
import { getCurrentUser } from "@/lib/dal";
import { toDateInputValue } from "@/lib/format";
import { monthOf, monthsPay, paidFrom, rateOn, rateSchedule } from "@/lib/pay";
import { mentorPay } from "@/lib/pay-data";
import { freshweekPayrollUrl } from "@/lib/payroll-api/freshweek";
import { programToday } from "@/lib/when";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * My pay, as the website's /mentor/pay reads it: the reader's own rates and
 * what their logged hours come to, month by month, by `lib/pay.ts`'s rules,
 * the figures FreshWeek's payroll is sent. Only ever their own: the gate is
 * "can mentor" and the id is the signed-in person's; nothing in the request
 * chooses whose. Read-only: a platform admin sets a rate, on the website.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  if (!canActAsMentor(user)) return refused("Not found.", 404);

  const { rates, payable, missed } = await mentorPay(user.id);
  const payroll = freshweekPayrollUrl();
  const from = paidFrom(rates);
  if (!from) return ok({ startsOn: null, now: null, inPrograms: [], months: [], rates: [], payroll } satisfies ApiPay);

  const todayText = programToday();
  const today = new Date(`${todayText}T00:00:00.000Z`);
  const now = rateOn(rates, today);
  // A program's own rate in force today, which wins over `now` there.
  const programNow = [...new Set(rates.flatMap((r) => (r.programId ? [r.programId] : [])))]
    .map((id) => rateOn(rates.filter((r) => r.programId === id), today, id))
    .filter((r) => r !== null);
  const day = (d: Date) => toDateInputValue(d);

  return ok({
    startsOn: day(from),
    now: now ? { centsPerHour: now.centsPerHour, since: day(now.effectiveFrom) } : null,
    inPrograms: programNow.map((r) => ({ centsPerHour: r.centsPerHour, program: r.programName ?? "one program" })),
    months: monthsPay(payable, monthOf(day(from)), monthOf(todayText), missed).map((m) => ({
      month: m.month,
      sessions: m.sessions,
      minutes: m.minutes,
      cents: m.cents,
      missedSessions: m.missedSessions,
      missedMinutes: m.missedMinutes,
    })),
    rates: [...rateSchedule(rates)].reverse().map((r) => ({
      id: r.id,
      from: day(r.effectiveFrom),
      centsPerHour: r.centsPerHour,
      program: r.programName ?? null,
      current: r.id === now?.id,
      upcoming: r.effectiveFrom.getTime() > today.getTime(),
    })),
    payroll,
  } satisfies ApiPay);
}
