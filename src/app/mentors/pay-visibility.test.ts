import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ChangeRateButton } from "@/components/forms/pay-rate-form";
import { MentorPay } from "@/components/mentor-pay";
import { MentorsTable } from "@/components/mentors-table";
import { RateSummary } from "@/components/rate-summary";
import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, platformAdmin, program } from "@/test/db";

/**
 * Pay is confidential: a rate is read by platform admins, on three pages that
 * program admins and mentors open too. Each must neither show nor fetch one
 * for them.
 */
const session = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@/lib/auth", () => ({
  auth: async () => (session.id ? { user: { id: session.id } } : null),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const read = vi.hoisted(() => ({ rates: 0 }));
vi.mock("@/lib/pay-data", async (original) => {
  const real = await original<typeof import("@/lib/pay-data")>();
  return {
    ...real,
    everyMentorPay: (ids?: string[]) => (read.rates++, real.everyMentorPay(ids)),
    ratesOfMentors: (ids: string[]) => (read.rates++, real.ratesOfMentors(ids)),
  };
});

/** Every element of one type in what a page returned. */
function find(node: ReactNode, type: unknown): { props: Record<string, unknown> }[] {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, type));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [
    ...(node.type === type ? [node] : []),
    ...Object.values(node.props).flatMap((v) => find(v as ReactNode, type)),
  ];
}

async function setup() {
  const p = await program("Flexible Program");
  const other = await program("Global Admissions");
  const boss = await platformAdmin();
  const progAdmin = await admin();
  await grant({ userId: progAdmin.id, programId: p.id });
  const m = await mentor("Malika Karimova");
  await prisma.mentorAssignment.create({ data: { mentorId: m.id, programId: p.id } });
  await prisma.mentorPayRate.create({
    data: {
      mentorId: m.id,
      centsPerHour: 2500,
      effectiveFrom: new Date("2026-12-01T00:00:00.000Z"),
      createdById: boss.id,
    },
  });
  return { p, other, boss, progAdmin, m };
}

const mentorPage = async (id: string) =>
  (await import("@/app/mentors/[id]/page")).default({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({}),
  });
const listPage = async () =>
  (await import("@/app/mentors/page")).default({ searchParams: Promise.resolve({}) });
const settingsPage = async (id: string) =>
  (await import("@/app/programs/[id]/settings/page")).default({ params: Promise.resolve({ id }) });

/** The mentor page hands its reader to one of two components; render the one it chose. */
async function record(id: string) {
  const el = (await mentorPage(id)) as unknown as {
    type: (props: unknown) => Promise<ReactNode>;
    props: unknown;
  };
  return el.type(el.props);
}

// `getCurrentUser` is wrapped in React's `cache`, but `cache` only holds inside
// a server render, so each call here reads the session afresh.
beforeEach(() => {
  session.id = null;
  read.rates = 0;
});

describe("a mentor's page", () => {
  it("has the Pay section for a platform admin", async () => {
    const { boss, m } = await setup();
    session.id = boss.id;
    expect(find(await record(m.id), MentorPay)).toHaveLength(1);
  });

  it("has none for a program admin, nor for the mentor themself", async () => {
    const { progAdmin, m } = await setup();
    for (const id of [progAdmin.id, m.id]) {
      session.id = id;
      expect(find(await record(m.id), MentorPay)).toHaveLength(0);
    }
  });
});

describe("the Mentors list", () => {
  it("carries rates for a platform admin", async () => {
    const { boss, m } = await setup();
    session.id = boss.id;
    const [table] = find(await listPage(), MentorsTable);
    const rows = table.props.rows as { id: string; pay?: { rates: unknown[] } }[];
    expect(rows.find((r) => r.id === m.id)?.pay?.rates).toHaveLength(1);
    expect(table.props.payDay).toBeInstanceOf(Date);
  });

  it("neither reads nor passes a rate for a program admin", async () => {
    const { progAdmin, m } = await setup();
    session.id = progAdmin.id;
    const [table] = find(await listPage(), MentorsTable);
    const rows = table.props.rows as { id: string; pay?: unknown }[];
    expect(rows.map((r) => r.id)).toContain(m.id);
    expect(rows.every((r) => !("pay" in r))).toBe(true);
    expect(table.props.payDay).toBeUndefined();
    expect(read.rates).toBe(0);
  });
});

describe("a program's settings", () => {
  it("shows a platform admin each mentor's rate, changed for this program alone", async () => {
    const { boss, p } = await setup();
    session.id = boss.id;
    const page = await settingsPage(p.id);
    expect(find(page, RateSummary)).toHaveLength(1);
    const [button] = find(page, ChangeRateButton);
    expect(button.props.defaultProgramId).toBe(p.id);
    // Another program's name is not offered from here.
    expect(button.props.programs).toEqual([{ value: p.id, label: "Flexible Program only" }]);
  });

  it("neither reads nor shows a rate to the program's own admin", async () => {
    const { progAdmin, p } = await setup();
    session.id = progAdmin.id;
    const page = await settingsPage(p.id);
    expect(find(page, RateSummary)).toHaveLength(0);
    expect(find(page, ChangeRateButton)).toHaveLength(0);
    expect(read.rates).toBe(0);
  });
});
