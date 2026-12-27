import "server-only";

import { canActAsMentor, ROLES } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";
import {
  monthOf,
  monthsPay,
  paidFrom,
  rateOn,
  rateSchedule,
  shiftMonth,
  type RateRow,
} from "@/lib/pay";
import { everyMentorPay, mentorPay } from "@/lib/pay-data";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";

/**
 * The two pay pages, read: every mentor's rate and months for a platform admin
 * (the connector's; the website shows them on the Mentors list, a mentor's page
 * and a program's Settings), and a mentor's own (`/mentor/pay`). Moved here
 * from the pages, unchanged.
 *
 * NOT A GATE, as `pay-data.ts` is not. Pay is confidential: every caller
 * decides first who may see it.
 */

/** Everybody's pay, for a platform admin. */
export async function mentorPayScreen() {
  const todayText = programToday();
  const today = new Date(`${todayText}T00:00:00.000Z`);
  const thisMonth = todayText.slice(0, 7);
  const lastMonth = shiftMonth(thisMonth, -1);

  const [people, history, pay] = await Promise.all([
    prisma.user.findMany({
      where: { OR: [{ isMentor: true }, { role: ROLES.MENTOR }, { payRates: { some: {} } }] },
      select: { id: true, name: true, email: true, role: true, isMentor: true, status: true, avatarUpdatedAt: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    }),
    prisma.mentorPayRate.findMany({
      include: {
        mentor: { select: { id: true, name: true, email: true } },
        createdBy: { select: { name: true, email: true } },
        program: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    everyMentorPay(),
  ]);

  // Whoever can mentor now, plus anybody who was ever given a rate: somebody
  // who left this month may still be owed for it.
  const roster = people.filter((p) => canActAsMentor(p) || pay.has(p.id));

  // A row that lost its day to a newer one never priced anything.
  const inForce = new Set<string>();
  for (const m of pay.values()) for (const r of rateSchedule(m.rates)) inForce.add(r.id);

  return { todayText, today, thisMonth, lastMonth, roster, pay, history, inForce };
}

/**
 * Today's rate and since when, with the next one if it is already set; then
 * any program's own rate, which wins over it in that program.
 */
export function ratesNow(rates: readonly RateRow[], today: Date) {
  const general = rates.filter((r) => !r.programId);
  const now = rateOn(general, today);
  const next = rateSchedule(general).find((r) => r.effectiveFrom.getTime() > today.getTime());
  const programIds = [...new Set(rates.flatMap((r) => (r.programId ? [r.programId] : [])))];
  const byProgram = programIds.map((id) => {
    const own = rates.filter((r) => r.programId === id);
    return {
      id,
      name: own[0].programName ?? "A program",
      rate: rateOn(own, today, id) ?? rateSchedule(own)[0],
    };
  });
  return { general, now, next, byProgram };
}

/** One mentor's own pay; null for somebody with no rate. */
export async function ownPayScreen(mentorId: string) {
  const { rates, payable, missed } = await mentorPay(mentorId);
  const todayText = programToday();
  const today = new Date(`${todayText}T00:00:00.000Z`);
  const from = paidFrom(rates);

  if (!from) return null;

  const now = rateOn(rates, today);
  const schedule = rateSchedule(rates);
  // A program's own rate in force today, which wins over `now` there.
  const programNow = [...new Set(rates.flatMap((r) => (r.programId ? [r.programId] : [])))]
    .map((id) => rateOn(rates.filter((r) => r.programId === id), today, id))
    .filter((r) => r !== null);
  const firstMonth = monthOf(toDateInputValue(from));
  // Empty while pay has not started yet.
  const months = monthsPay(payable, firstMonth, monthOf(todayText), missed);
  return { today, from, now, schedule, programNow, firstMonth, months };
}
