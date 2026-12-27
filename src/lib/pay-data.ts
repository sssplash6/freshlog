import "server-only";

import { SESSION_STATUS } from "@/lib/constants";
import {
  missedSessions,
  paidFrom,
  payableSessions,
  type RateRow,
  type SessionForPay,
} from "@/lib/pay";
import type { MissedSession, PayableSession } from "@/lib/payroll-api/contract";
import { prisma } from "@/lib/prisma";

/**
 * A mentor's rates, payable sessions and missed sessions, read from the
 * database.
 *
 * The pricing rules are `lib/pay.ts`'s; this only fetches what they need. The
 * payroll API, the platform admin's Mentors list, mentor's page and program
 * settings, and the mentor's own My pay page all read through here, so the figure a mentor sees is the figure FreshWeek is
 * sent.
 *
 * NOT A GATE. Pay is confidential: every caller decides first who may see it.
 */

/** Every rate row of one mentor, in no particular order — `pay.ts` orders. */
export async function ratesOf(mentorId: string): Promise<RateRow[]> {
  const rows = await prisma.mentorPayRate.findMany({
    where: { mentorId },
    select: RATE_SELECT,
  });
  return rows.map(rateRow);
}

/** The rate rows of several mentors, by mentor. Nobody without one is in it. */
export async function ratesOfMentors(mentorIds: string[]): Promise<Map<string, RateRow[]>> {
  const rows = await prisma.mentorPayRate.findMany({
    where: { mentorId: { in: mentorIds } },
    select: { ...RATE_SELECT, mentorId: true },
  });
  const byMentor = new Map<string, RateRow[]>();
  for (const { mentorId, ...rate } of rows) {
    byMentor.set(mentorId, [...(byMentor.get(mentorId) ?? []), rateRow(rate)]);
  }
  return byMentor;
}

/** What the rules read of a rate row, with its program's name for display. */
const RATE_SELECT = {
  id: true,
  centsPerHour: true,
  effectiveFrom: true,
  createdAt: true,
  programId: true,
  program: { select: { name: true } },
} as const;

function rateRow({
  program,
  ...r
}: {
  id: string;
  centsPerHour: number;
  effectiveFrom: Date;
  createdAt: Date;
  programId: string | null;
  program: { name: string } | null;
}): RateRow {
  return { ...r, programName: program?.name ?? null };
}

/** The student as the contract names them: their name, or their email. */
function studentLabel(user: { name: string | null; email: string }): string {
  return user.name?.trim() || user.email;
}

/**
 * The sessions that could be payable for these rates, missed ones included.
 * Narrowed in the query to what the rules would keep anyway — ACTIVE, with
 * minutes, from the first rate's day — and then split by `payableSessions`
 * and `missedSessions`, which are the rule.
 */
async function candidateSessions(
  mentorIds: string[],
  from: Date
): Promise<(SessionForPay & { mentorId: string })[]> {
  const rows = await prisma.session.findMany({
    where: {
      mentorId: { in: mentorIds },
      status: SESSION_STATUS.ACTIVE,
      minutes: { gt: 0 },
      date: { gte: from },
    },
    select: {
      id: true,
      mentorId: true,
      programId: true,
      date: true,
      createdAt: true,
      minutes: true,
      status: true,
      attended: true,
      withinPlan: true,
      studentAnswer: true,
      student: { select: { user: { select: { name: true, email: true } } } },
      program: { select: { name: true } },
    },
  });
  return rows.map(({ student, program, ...s }) => ({
    ...s,
    student: studentLabel(student.user),
    program: program.name,
  }));
}

export type MentorPay = {
  rates: RateRow[];
  /** Every session they are paid for. */
  payable: PayableSession[];
  /** Every session a student missed: unpaid for now, and never in `payable`. */
  missed: MissedSession[];
};

/** One mentor's rates, every session they are paid for, and every missed one. */
export async function mentorPay(mentorId: string): Promise<MentorPay> {
  const rates = await ratesOf(mentorId);
  const from = paidFrom(rates);
  if (!from) return { rates, payable: [], missed: [] };
  const sessions = await candidateSessions([mentorId], from);
  return {
    rates,
    payable: payableSessions(rates, sessions),
    missed: missedSessions(rates, sessions),
  };
}

/**
 * Every mentor who has a rate, each with their rates, payable sessions and
 * missed sessions, in two queries however many there are. `mentorIds` narrows
 * it to some of them: one page of the Mentors list.
 */
export async function everyMentorPay(mentorIds?: string[]): Promise<
  Map<string, MentorPay & { mentor: { id: string; name: string | null; email: string } }>
> {
  const rows = await prisma.mentorPayRate.findMany({
    where: mentorIds ? { mentorId: { in: mentorIds } } : undefined,
    select: { ...RATE_SELECT, mentor: { select: { id: true, name: true, email: true } } },
  });
  const byMentor = new Map<
    string,
    MentorPay & { mentor: { id: string; name: string | null; email: string } }
  >();
  for (const { mentor, ...rate } of rows) {
    const held = byMentor.get(mentor.id) ?? { mentor, rates: [], payable: [], missed: [] };
    held.rates.push(rateRow(rate));
    byMentor.set(mentor.id, held);
  }
  if (byMentor.size === 0) return byMentor;

  // One query from the earliest first rate; each mentor's own first rate is
  // then applied by `payableSessions`.
  const earliest = new Date(
    Math.min(...[...byMentor.values()].map((m) => paidFrom(m.rates)!.getTime()))
  );
  const sessions = await candidateSessions([...byMentor.keys()], earliest);
  const sessionsOf = new Map<string, SessionForPay[]>();
  for (const s of sessions) {
    const list = sessionsOf.get(s.mentorId) ?? [];
    list.push(s);
    sessionsOf.set(s.mentorId, list);
  }
  for (const [id, m] of byMentor) {
    m.payable = payableSessions(m.rates, sessionsOf.get(id) ?? []);
    m.missed = missedSessions(m.rates, sessionsOf.get(id) ?? []);
  }
  return byMentor;
}
