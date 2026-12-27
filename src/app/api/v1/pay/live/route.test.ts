import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { LiveHoursData } from "@/shared/hours-live/view";
import { admin, mentor } from "@/test/db";

/** The live pay card: the reader's own, FreshWeek asked only about them and only with a rate. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));
const freshweek = vi.hoisted(() => ({ live: vi.fn() }));
vi.mock("@/lib/payroll-api/freshweek", () => ({
  freshweekConfigured: () => true,
  freshweekPayrollUrl: () => "https://fw.test/payroll",
  liveHoursFromFreshWeek: freshweek.live,
}));

const { GET } = await import("@/app/api/v1/pay/live/route");

const DATA: LiveHoursData = {
  generatedAt: "2026-12-15T06:00:00.000Z",
  today: "2026-12-15",
  startsOn: "2026-12-01",
  rates: [{ effectiveFrom: "2026-12-01", centsPerHour: 2500 }],
  sessions: [
    { id: "a", date: "2026-12-03", minutes: 60, centsPerHour: 2500, student: "Aziz", program: "GA", noShow: false, extra: false, disputed: false, status: "paid" },
    { id: "b", date: "2026-12-10", minutes: 45, centsPerHour: 0, student: "Aziz", program: "GA", noShow: true, extra: false, disputed: false, status: "missed" },
    { id: "c", date: "2026-12-15", minutes: 30, centsPerHour: 2500, student: "Malika", program: "GA", noShow: false, extra: false, disputed: false, status: "open" },
  ],
  next: { salary: 13, minutes: 30 },
};

async function withRate() {
  const m = await mentor("Akmal Karimov");
  await prisma.mentorPayRate.create({
    data: { mentorId: m.id, centsPerHour: 2500, effectiveFrom: new Date("2026-12-01T00:00:00.000Z"), createdById: (await admin()).id },
  });
  return m;
}

beforeEach(() => {
  actor.value = null;
  freshweek.live.mockReset();
});

describe("GET /api/v1/pay/live", () => {
  it("has no card for a mentor without a rate, and never asks FreshWeek about them", async () => {
    expect((await GET()).status).toBe(401);
    actor.value = { id: (await mentor()).id };
    expect(await (await GET()).json()).toEqual({ state: "none" });
    expect(freshweek.live).not.toHaveBeenCalled();
  });

  it("works this month out as the card does, asking FreshWeek about the reader alone", async () => {
    const m = await withRate();
    freshweek.live.mockResolvedValue({ state: "ok", data: DATA });
    actor.value = { id: m.id };
    expect(await (await GET()).json()).toEqual({
      state: "ok",
      generatedAt: DATA.generatedAt,
      today: "2026-12-15",
      startsOn: "2026-12-01",
      startRate: 2500,
      month: { month: "2026-12", cents: 3750, todayCents: 1250, minutes: 90, sessions: 2, rates: [2500], missedSessions: 1, missedMinutes: 45, open: 1250, filed: 0, paid: 2500 },
      next: { salary: 13, minutes: 30 },
      payroll: "https://fw.test/payroll",
    });
    expect(freshweek.live.mock.calls).toEqual([[m.email]]);
  });

  it("has no month before hourly pay starts, and passes FreshWeek's trouble on in its words", async () => {
    const m = await withRate();
    actor.value = { id: m.id };
    freshweek.live.mockResolvedValue({ state: "ok", data: { ...DATA, startsOn: "2027-01-05", sessions: [] } });
    expect(await (await GET()).json()).toMatchObject({ state: "ok", startsOn: "2027-01-05", startRate: 2500, month: null });
    freshweek.live.mockResolvedValue({ state: "unavailable", message: "Couldn't reach FreshWeek." });
    expect(await (await GET()).json()).toEqual({ state: "unavailable", message: "Couldn't reach FreshWeek." });
  });
});
