import { beforeEach, describe, expect, it, vi } from "vitest";

import { toDateInputValue } from "@/lib/format";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { rateDayBounds, shiftMonth } from "@/lib/pay";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import type { LiveHours } from "@/shared/hours-live/view";
import { admin, grant, mentor, pairing, platformAdmin, program, session, student } from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";
import { TOOLS } from "@/lib/mcp/tools";
import type { User } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));

/** What FreshWeek would answer, and whom it was asked about. The real one is never called. */
const freshweek = vi.hoisted(() => ({ card: null as unknown, asked: [] as string[] }));
vi.mock("@/lib/payroll-api/freshweek", () => ({
  freshweekConfigured: () => true,
  liveHoursFromFreshWeek: async (email: string) => {
    freshweek.asked.push(email);
    return freshweek.card as LiveHours;
  },
}));

beforeEach(() => {
  forgetAnswers();
  forgetHits();
  freshweek.card = { state: "none" };
  freshweek.asked = [];
});

const TODAY = programToday();
const MONTH = TODAY.slice(0, 7);
const FIRST = rateDayBounds().min;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const answer = async (user: User, tool: string, args: object = {}): Promise<any> => {
  const result = await callTool(user, tool, args);
  if (result.isError) throw new Error(wordsOf(result));
  return result.structuredContent;
};

/** A mentor paid $25 an hour since last month, who met a student for 90 minutes this month and was stood up for 60. */
async function paid() {
  const [boss, top] = [await admin("Program Admin"), await platformAdmin("Top Admin")];
  const p = await program("Mine");
  await grant({ userId: boss.id, programId: p.id });
  const [m, colleague] = [await mentor("Paid Mentor"), await mentor("Unpaid Mentor")];
  await pairing({ mentorId: m.id, programId: p.id });
  await pairing({ mentorId: colleague.id, programId: p.id });
  await prisma.mentorPayRate.create({
    data: { mentorId: m.id, centsPerHour: 2500, effectiveFrom: new Date(`${shiftMonth(MONTH, -1)}-01T00:00:00.000Z`), createdById: top.id },
  });
  const s = await student({ programId: p.id, name: "Known Student" });
  const day = new Date(`${TODAY}T00:00:00.000Z`);
  for (const [minutes, attended] of [[90, true], [60, false]] as const) {
    const made = await session({ studentId: s.id, mentorId: m.id, minutes, attended });
    await prisma.session.update({ where: { id: made.id }, data: { date: day } });
  }
  return { boss, top, p, m, colleague, s };
}

describe("who sees pay", () => {
  it("is a platform admin, and a mentor their own: never a program's admin, a colleague or a student", async () => {
    const { boss, top, m, colleague, s } = await paid();
    const pupil = await prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
    const offered = async (user: User) => {
      const ctx = await contextOf(user);
      const names: string[] = [];
      for (const tool of TOOLS.filter((t) => t.group === "pay")) if (await tool.available(ctx)) names.push(tool.name);
      return names;
    };
    expect(await offered(top)).toEqual(["set_mentor_rate", "list_mentor_pay", "list_rate_history"]);
    expect(await offered(m)).toEqual(["get_my_pay", "get_my_live_hours"]);
    expect(await offered(boss)).toEqual([]);
    expect(await offered(pupil)).toEqual([]);

    for (const user of [boss, colleague, m, pupil]) {
      for (const [tool, args] of [
        ["list_mentor_pay", { mentor_id: m.id }],
        ["list_rate_history", {}],
        ["set_mentor_rate", { mentor_id: m.id, usd_per_hour: 99, from: TODAY }],
      ] as const) {
        const result = await callTool(user, tool, args);
        expect(result.isError, tool).toBe(true);
        expect(wordsOf(result), tool).not.toContain("25");
      }
    }
    expect(await prisma.mentorPayRate.count()).toBe(1);
  });

  it("says nothing of it in the mentor's record or list", async () => {
    const { boss, top, m } = await paid();
    for (const user of [boss, top]) {
      const seen = JSON.stringify([await answer(user, "get_mentor_record", { mentor_id: m.id }), await answer(user, "list_mentors")]);
      expect(seen).not.toMatch(/usd|rate_|per_hour|cents/i);
    }
  });
});

describe("list_mentor_pay", () => {
  it("counts missed time beside what is owed and never in it", async () => {
    const { top, m, colleague } = await paid();
    const got = await answer(top, "list_mentor_pay");
    expect(got.total).toBe(2);
    const of = (id: string) => got.mentors.find((x: { mentor_id: string }) => x.mentor_id === id);
    expect(of(m.id)).toMatchObject({
      paid_by_the_hour: true,
      rate: { usd_per_hour: 25 },
      next_rate: null,
      this_month: { month: MONTH, sessions: 1, payable_minutes: 90, amount_usd: 37.5, missed_unpaid_minutes: 60 },
      last_month: { sessions: 0, amount_usd: 0 },
    });
    expect(of(colleague.id)).toMatchObject({ paid_by_the_hour: false, rate: null, this_month: null });
    expect((await answer(top, "list_mentor_pay", { only_with_rate: true })).total).toBe(1);
    expect((await callTool(top, "list_mentor_pay", { mentor_id: "nope" })).isError).toBe(true);
  });
});

describe("set_mentor_rate", () => {
  it("adds a rate, and one for the same day replaces it", async () => {
    const { top, m, p } = await paid();
    const set = (args: object) => callTool(top, "set_mentor_rate", { mentor_id: m.id, from: TODAY, ...args });
    expect(wordsOf(await set({ usd_per_hour: 30 }))).toMatch(/\$30\/h[\s\S]*Before, for that day: \$25\/h, from /);
    expect(wordsOf(await set({ usd_per_hour: 22.5 }))).toContain(`Before, for that day: $30/h, from ${TODAY}.`);
    expect(wordsOf(await set({ usd_per_hour: 40, program_id: p.id }))).toContain("no rate of the program's own");
    const now = (await answer(top, "list_mentor_pay", { mentor_id: m.id })).mentors[0];
    expect(now.rate).toEqual({ usd_per_hour: 22.5, from: TODAY });
    expect(now.program_rates).toEqual([{ program_id: p.id, program: "Mine", usd_per_hour: 40, from: TODAY }]);
    // The program's own rate wins there.
    expect(now.this_month.amount_usd).toBe(60);

    const history = await answer(top, "list_rate_history", { mentor_id: m.id });
    expect(history.rates.map((r: { usd_per_hour: number; replaced: boolean }) => [r.usd_per_hour, r.replaced])).toEqual([
      [40, false],
      [22.5, false],
      [30, true],
      [25, false],
    ]);
    expect(history.rates[0]).toMatchObject({ set_by: "Top Admin", program: "Mine", set_on: toDateInputValue(new Date()) });
  });

  it("does not set the same one twice in a row", async () => {
    const { top, m } = await paid();
    const args = { mentor_id: m.id, usd_per_hour: 30, from: TODAY };
    await callTool(top, "set_mentor_rate", args);
    expect(wordsOf(await callTool(top, "set_mentor_rate", args))).toContain("not done twice");
    expect(await prisma.mentorPayRate.count()).toBe(2);
  });

  it("refuses a day already paid, a third decimal, too much, and somebody who has left", async () => {
    const { top, m, boss, colleague } = await paid();
    const set = (args: object) => callTool(top, "set_mentor_rate", { mentor_id: m.id, usd_per_hour: 30, from: TODAY, ...args });
    const before = `${shiftMonth(MONTH, -1)}-15`;
    expect(wordsOf(await set({ from: before }))).toMatch(/^from: A rate can start no earlier/);
    for (const args of [{ usd_per_hour: 22.555 }, { usd_per_hour: 1000.01 }, { usd_per_hour: -1 }, { program_id: "nope" }]) {
      expect((await set(args)).isError).toBe(true);
    }
    const said = wordsOf(await set({ mentor_id: "nope" }));
    expect(wordsOf(await set({ mentor_id: boss.id }))).toBe(said);
    await prisma.user.update({ where: { id: colleague.id }, data: { status: "ARCHIVED" } });
    expect(wordsOf(await set({ mentor_id: colleague.id }))).toBe(said);
    expect(await prisma.mentorPayRate.count()).toBe(1);
    // Nothing paid from a day on is a rate too.
    expect((await set({ usd_per_hour: 0, from: FIRST })).isError).toBeUndefined();
  });
});

describe("get_my_pay", () => {
  it("is one's own, month by month, and takes no one's id", async () => {
    const { m, colleague } = await paid();
    const got = await answer(m, "get_my_pay");
    expect(got).toMatchObject({ paid_by_the_hour: true, rate: { usd_per_hour: 25 }, months_total: 2 });
    expect(got.months[0]).toMatchObject({ month: MONTH, payable_minutes: 90, amount_usd: 37.5, missed_unpaid_minutes: 60 });
    expect(JSON.stringify(got)).not.toContain("Top Admin");
    expect((await callTool(colleague, "get_my_pay", { mentor_id: m.id })).isError).toBe(true);
  });

  it("says plainly that no rate is set", async () => {
    const { colleague } = await paid();
    const result = await callTool(colleague, "get_my_pay");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ paid_by_the_hour: false });
    expect(wordsOf(result)).toContain("No hourly rate is set");
  });
});

describe("get_my_live_hours", () => {
  const live = (): LiveHours => ({
    state: "ok",
    data: {
      generatedAt: "2026-12-10T08:00:00.000Z",
      today: "2026-12-10",
      startsOn: "2026-12-01",
      rates: [{ effectiveFrom: "2026-12-01", centsPerHour: 2500 }],
      sessions: [
        { id: "s-1", date: "2026-12-02", minutes: 60, centsPerHour: 2500, student: "Known Student", program: "Mine", noShow: false, extra: false, disputed: false, status: "paid" },
        { id: "s-2", date: "2026-12-03", minutes: 25, centsPerHour: 2500, student: "Known Student", program: "Mine", noShow: false, extra: false, disputed: false, status: "open" },
        { id: "s-3", date: "2026-12-04", minutes: 30, centsPerHour: 0, student: "Known Student", program: "Mine", noShow: true, extra: false, disputed: false, status: "missed" },
      ],
      next: { salary: 10, minutes: 25 },
    },
  });

  it("asks FreshWeek about the caller alone, and adds a month up", async () => {
    const { m } = await paid();
    freshweek.card = live();
    const got = await answer(m, "get_my_live_hours", { limit: 2 });
    expect(freshweek.asked).toEqual([m.email]);
    expect(got).toMatchObject({
      month: "2026-12",
      payable_minutes: 85,
      amount_usd: 35.42,
      paid_usd: 25,
      requested_usd: 0,
      still_to_request_usd: 10.42,
      missed_unpaid_minutes: 30,
      request_now: { amount_usd: 10, minutes: 25 },
      total: 3,
      next_offset: 2,
    });
    expect(got.session_list).toHaveLength(2);
    expect(await answer(m, "get_my_live_hours", { month: "2026-11" })).toMatchObject({ payable_minutes: 0, total: 0 });
  });

  it("asks nothing for a mentor with no rate, and never turns no answer into no pay", async () => {
    const { m, colleague } = await paid();
    expect(await answer(colleague, "get_my_live_hours")).toEqual({ state: "none" });
    expect(freshweek.asked).toEqual([]);
    freshweek.card = { state: "unavailable", message: "Couldn't reach FreshWeek." };
    const result = await callTool(m, "get_my_live_hours");
    expect(result.isError).toBe(true);
    expect(wordsOf(result)).toBe("Couldn't reach FreshWeek.");
  });
});
