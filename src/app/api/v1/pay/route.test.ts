import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import { admin, mentor, program, session, student } from "@/test/db";

/** My pay: the reader's own rates and months, never anybody else's. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { GET } = await import("@/app/api/v1/pay/route");

beforeEach(() => {
  actor.value = null;
});

/** A UTC midnight `days` before Tashkent's today, as rates are stored. */
const dayBack = (days: number) => new Date(Date.parse(`${programToday()}T00:00:00.000Z`) - days * 86_400_000);

async function paid(name: string, centsPerHour: number) {
  const m = await mentor(name);
  const by = await admin("Platform");
  await prisma.mentorPayRate.create({ data: { mentorId: m.id, centsPerHour, effectiveFrom: dayBack(40), createdById: by.id } });
  const s = await student({ programId: (await program(`${name}'s program`)).id, name: `${name}'s student` });
  await session({ studentId: s.id, mentorId: m.id, minutes: 90 });
  await session({ studentId: s.id, mentorId: m.id, minutes: 45, attended: false });
  return m;
}

describe("GET /api/v1/pay", () => {
  it("answers 401 with no user, and somebody who can't mentor like a page that does not exist", async () => {
    expect((await GET()).status).toBe(401);
    actor.value = { id: (await admin("Just Staff")).id };
    expect(await (await GET()).json()).toEqual({ ok: false, error: "Not found." });
  });

  it("says a mentor with no rate is not paid by the hour, with nothing in any list", async () => {
    actor.value = { id: (await mentor("Unpaid")).id };
    const body = await (await GET()).json();
    expect(body).toEqual({ startsOn: null, now: null, inPrograms: [], months: [], rates: [], payroll: expect.stringMatching(/\/payroll$/) });
  });

  it("sends the reader's own rate and months, the missed time apart, and nothing of anybody else's", async () => {
    const akmal = await paid("Akmal Karimov", 2500);
    await paid("Kamola Usmonova", 4000);
    actor.value = { id: akmal.id };
    const body = await (await GET()).json();
    expect(body.startsOn).toBe(dayBack(40).toISOString().slice(0, 10));
    expect(body.now).toEqual({ centsPerHour: 2500, since: body.startsOn });
    expect(body.inPrograms).toEqual([]);
    expect(body.rates).toEqual([{ id: expect.any(String), from: body.startsOn, centsPerHour: 2500, program: null, current: true, upcoming: false }]);
    // Newest first, every month from the first rate's.
    expect(body.months[0].month).toBe(programToday().slice(0, 7));
    const sum = (k: string) => body.months.reduce((n: number, m: Record<string, number>) => n + m[k], 0);
    expect([sum("sessions"), sum("minutes"), sum("cents"), sum("missedSessions"), sum("missedMinutes")]).toEqual([1, 90, 3750, 1, 45]);
    expect(JSON.stringify(body)).not.toContain("4000");
  });
});
