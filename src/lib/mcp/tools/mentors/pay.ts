import "server-only";

import * as z from "zod";

import { setMentorRate } from "@/lib/actions/pay";
import { nameOf } from "@/lib/api/v1/sessions";
import { canActAsMentor, isArchived } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";
import {
  data,
  day,
  defineTool,
  formOf,
  fromActionState,
  id,
  NOT_FOUND,
  pageOf,
  paging,
  refused,
  TURNED_AWAY,
  type AnyTool,
} from "@/lib/mcp/define";
import { withLines } from "@/lib/mcp/tools/changes";
import { MAX_CENTS_PER_HOUR, monthPay, roundCents, type MonthPay, type RateRow } from "@/lib/pay";
import { payCardFor } from "@/lib/pay-card";
import { prisma } from "@/lib/prisma";
import { mentorPayScreen, ownPayScreen, ratesNow } from "@/lib/screens/mentor-pay";
import { monthView } from "@/shared/hours-live/view";

/**
 * What a mentor is paid per logged hour, and what that comes to. Confidential:
 * a platform admin reads everybody's, a mentor their own, and nobody else any.
 * So the tools about everybody ask before they look, and the tools about one's
 * own take no id at all.
 */

const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Write the month as YYYY-MM.");

const usd = (cents: number) => cents / 100;

const rate = (r: RateRow) => ({ usd_per_hour: usd(r.centsPerHour), from: toDateInputValue(r.effectiveFrom) });

/** Missed time stands beside the paid time and is never in it. */
const month = (pay: MonthPay) => ({
  month: pay.month,
  sessions: pay.sessions,
  payable_minutes: pay.minutes,
  amount_usd: usd(pay.cents),
  missed_unpaid_sessions: pay.missedSessions,
  missed_unpaid_minutes: pay.missedMinutes,
});

const setRate = defineTool({
  name: "set_mentor_rate",
  title: "Set what a mentor is paid an hour",
  description:
    "Sets a mentor's hourly rate in US dollars from a day on, for every program or for one, where it then wins over the general rate. FreshWeek's payroll pays by it. Platform admins only. A rate can't be deleted: setting one for the same day again replaces it, and 0 means unpaid from then. The mentor isn't told but can see it.",
  group: "pay",
  keywords: "salary raise",
  kind: "destructive",
  input: z
    .object({
      mentor_id: id("The mentor, from list_mentor_pay."),
      usd_per_hour: z
        .number()
        .min(0)
        .max(usd(MAX_CENTS_PER_HOUR))
        .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "At most two decimals: 25 or 22.5.")
        .describe("US dollars an hour, 0 to 1000, at most two decimals."),
      from: day("The first day it counts, from the 1st of this month to a year from today."),
      program_id: id("Only for hours in this program, from list_programs. Leave out for every program.").optional(),
    })
    .strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async ({ facts }, { mentor_id, usd_per_hour, from, program_id }) => {
    if (!facts.platformAdmin) return refused(TURNED_AWAY);
    const mentor = await prisma.user.findUnique({ where: { id: mentor_id } });
    // The form offers nobody who has left.
    if (!mentor || !canActAsMentor(mentor) || isArchived(mentor)) return refused(NOT_FOUND, "mentor_id");
    if (program_id && (await prisma.program.count({ where: { id: program_id } })) === 0) return refused(NOT_FOUND, "program_id");
    // What that day was priced at until now, by the same kind of rate: the general one, or this program's own.
    const { history, inForce } = await mentorPayScreen();
    const before = history
      .filter((r) => r.mentorId === mentor_id && r.programId === (program_id ?? null) && inForce.has(r.id) && toDateInputValue(r.effectiveFrom) <= from)
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0];
    const state = await setMentorRate(
      null,
      formOf({ mentorId: mentor_id, dollarsPerHour: usd_per_hour.toFixed(2), effectiveFrom: from, programId: program_id })
    );
    // What is left to refuse is the day, which the action calls by the form's name.
    if (state && !state.ok) return refused(state.error, state.field === "effectiveFrom" ? "from" : undefined);
    const was = before ? `$${usd(before.centsPerHour)}/h, from ${toDateInputValue(before.effectiveFrom)}` : program_id ? "no rate of the program's own" : "no rate";
    return withLines(fromActionState(state), [`Before, for that day: ${was}.`]);
  },
});

const listMentorPay = defineTool({
  name: "list_mentor_pay",
  title: "List what mentors are paid",
  description:
    "Every mentor's hourly rate, now and next, and what this month's and last month's hours come to, in US dollars. This is what is owed for hours logged, not what was paid: that is in FreshWeek. Missed sessions are unpaid and counted apart. Platform admins only; confidential.",
  group: "pay",
  keywords: "salary owe money",
  kind: "read",
  input: z
    .object({
      mentor_id: id("Only this mentor, from list_mentors.").optional(),
      only_with_rate: z.boolean().default(false).describe("true leaves out mentors with no rate."),
      ...paging(100, 50),
    })
    .strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async ({ facts }, { mentor_id, only_with_rate, limit, offset }) => {
    if (!facts.platformAdmin) return refused(TURNED_AWAY);
    const { today, thisMonth, lastMonth, roster, pay } = await mentorPayScreen();
    const rows = roster.filter((p) => (!mentor_id || p.id === mentor_id) && (!only_with_rate || pay.has(p.id)));
    if (mentor_id && rows.length === 0) return refused(NOT_FOUND, "mentor_id");
    const { items, total, next_offset } = pageOf(rows, { limit, offset });
    return data({
      mentors: items.map((p) => {
        const mine = pay.get(p.id);
        const rates = mine && ratesNow(mine.rates, today);
        return {
          mentor_id: p.id,
          name: nameOf(p),
          email: p.email,
          archived: isArchived(p),
          paid_by_the_hour: Boolean(mine),
          rate: rates?.now ? rate(rates.now) : null,
          next_rate: rates?.next ? rate(rates.next) : null,
          program_rates: (rates?.byProgram ?? []).map((b) => ({ program_id: b.id, program: b.name, ...rate(b.rate) })),
          this_month: mine ? month(monthPay(mine.payable, thisMonth, mine.missed)) : null,
          last_month: mine ? month(monthPay(mine.payable, lastMonth, mine.missed)) : null,
        };
      }),
      total,
      next_offset,
    });
  },
});

const listRateHistory = defineTool({
  name: "list_rate_history",
  title: "List every rate set",
  description:
    "Every hourly rate ever set for a mentor, the latest first: how much, from which day, for which program, and who set it when. replaced means a later one for the same day took its place, so it priced nothing. US dollars. Platform admins only; confidential.",
  group: "pay",
  kind: "read",
  input: z.object({ mentor_id: id("Only this mentor, from list_mentor_pay.").optional(), ...paging(100, 50) }).strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async ({ facts }, { mentor_id, limit, offset }) => {
    if (!facts.platformAdmin) return refused(TURNED_AWAY);
    const { history, inForce, roster } = await mentorPayScreen();
    if (mentor_id && !roster.some((p) => p.id === mentor_id)) return refused(NOT_FOUND, "mentor_id");
    const { items, total, next_offset } = pageOf(mentor_id ? history.filter((r) => r.mentor.id === mentor_id) : history, { limit, offset });
    return data({
      rates: items.map((r) => ({
        mentor_id: r.mentor.id,
        mentor: nameOf(r.mentor),
        usd_per_hour: usd(r.centsPerHour),
        from: toDateInputValue(r.effectiveFrom),
        program: r.program?.name ?? null,
        replaced: !inForce.has(r.id),
        set_by: nameOf(r.createdBy),
        set_on: toDateInputValue(r.createdAt),
      })),
      total,
      next_offset,
    });
  },
});

const getMyPay = defineTool({
  name: "get_my_pay",
  title: "My pay",
  description:
    "The signed-in mentor's own hourly rate, every rate they have had, and what their hours come to month by month, the latest first, in US dollars. This is what is owed for hours logged; pay is requested in FreshWeek. Sessions a student missed are unpaid and counted apart. Nobody else's pay can be asked for.",
  group: "pay",
  keywords: "salary earn money",
  kind: "read",
  input: z.object({ ...paging(60, 12) }).strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user, facts }, page) => {
    if (!facts.isMentor) return refused(TURNED_AWAY);
    const pay = await ownPayScreen(user.id);
    if (!pay) {
      return data({ paid_by_the_hour: false }, "No hourly rate is set for you in Freshlog. Ask your department lead in FreshWeek.");
    }
    const { items, total, next_offset } = pageOf(pay.months, page);
    return data({
      paid_by_the_hour: true,
      paid_from: toDateInputValue(pay.from),
      rate: pay.now && rate(pay.now),
      program_rates: pay.programNow.map((r) => ({ program: r.programName ?? null, ...rate(r) })),
      rates: [...pay.schedule].reverse().map((r) => ({
        ...rate(r),
        program: r.programName ?? null,
        upcoming: r.effectiveFrom.getTime() > pay.today.getTime(),
      })),
      months: items.map(month),
      months_total: total,
      next_offset,
    });
  },
});

const getMyLiveHours = defineTool({
  name: "get_my_live_hours",
  title: "My hours pay this month",
  description:
    "The signed-in mentor's own month as FreshWeek's payroll has it: hours and US dollars, how much of it is paid, requested or still to request, each session, and what a request made now would come to. Asked of FreshWeek live. get_my_pay is the longer history, from Freshlog alone.",
  group: "pay",
  kind: "read",
  openWorld: true,
  input: z
    .object({
      month: MONTH.optional().describe("Which month, as YYYY-MM. This month when left out."),
      ...paging(200, 100),
    })
    .strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user, facts }, { month: asked, limit, offset }) => {
    if (!facts.isMentor) return refused(TURNED_AWAY);
    const card = await payCardFor(user);
    if (card.state === "none") return data({ state: "none" }, "FreshWeek has no hourly pay to show for you.");
    if (card.state !== "ok") return refused(card.message);
    const view = monthView(card.data, asked ?? card.data.today.slice(0, 7));
    const { items, total, next_offset } = pageOf(
      view.days.flatMap((d) => d.sessions),
      { limit, offset }
    );
    // Minutes times cents an hour, made whole cents once, on the sum.
    const amount = (minuteCents: number) => usd(roundCents(minuteCents));
    return data({
      state: "ok",
      as_of: card.data.generatedAt,
      counts_from: card.data.startsOn,
      month: view.key,
      payable_minutes: view.minutes,
      sessions: view.sessionCount,
      amount_usd: amount(view.minuteCents),
      paid_usd: amount(view.byStatus.paid),
      requested_usd: amount(view.byStatus.filed),
      still_to_request_usd: amount(view.byStatus.open),
      missed_unpaid_sessions: view.missedCount,
      missed_unpaid_minutes: view.missedMinutes,
      request_now: card.data.next && { amount_usd: card.data.next.salary, minutes: card.data.next.minutes },
      // open: not on a request yet. typed: in a month filed by hand, so not billed here. missed: unpaid.
      session_list: items.map((s) => ({
        session_id: s.id,
        day: s.date,
        student: s.student,
        program: s.program,
        minutes: s.minutes,
        usd_per_hour: s.status === "missed" ? null : usd(s.centsPerHour),
        status: s.status,
        extra: s.extra,
        disputed: s.disputed,
      })),
      total,
      next_offset,
    });
  },
});

export const mentorPayTools: AnyTool[] = [setRate, listMentorPay, listRateHistory, getMyPay, getMyLiveHours];
