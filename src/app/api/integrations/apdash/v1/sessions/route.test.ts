import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APDASH_SOURCE, STALE_CLAIM_MS } from "@/lib/apdash-import";
import { ATTENDANCE, SESSION_STATUS } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { allocation, enroll, mentor, pairing, program, student } from "@/test/db";
import { programToday } from "@/lib/when";

import { POST } from "./route";

// The meeting is logged by the real `logSession`, as the mentor, with nobody
// signed in: the dashboard's request is nobody, as the Meet sync's cron is.
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const SECRET = "test-apdash-secret-0123456789";
const URL = "https://www.freshlog.net/api/integrations/apdash/v1/sessions";

function post(body: unknown, auth: string | null = `Bearer ${SECRET}`) {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return POST(
    new Request(URL, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

let savedSecret: string | undefined;
let savedMap: string | undefined;
beforeEach(() => {
  savedSecret = process.env.APDASH_API_SECRET;
  savedMap = process.env.APDASH_PROGRAMS;
  process.env.APDASH_API_SECRET = SECRET;
  delete process.env.APDASH_PROGRAMS;
});
afterEach(() => {
  if (savedSecret === undefined) delete process.env.APDASH_API_SECRET;
  else process.env.APDASH_API_SECRET = savedSecret;
  if (savedMap === undefined) delete process.env.APDASH_PROGRAMS;
  else process.env.APDASH_PROGRAMS = savedMap;
});

/** A mentor paired into a program, a student in it holding two hours with them. */
async function world() {
  const ga = await program("Global Admissions Program");
  const m = await mentor("Malika Mentor");
  await pairing({ mentorId: m.id, programId: ga.id });
  const s = await student({ programId: ga.id, name: "Aziz Student" });
  await allocation({ studentId: s.id, programId: ga.id, mentorId: m.id, minutes: 120 });
  const studentUser = await prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
  return { ga, m, s, studentUser };
}

/** The payload the dashboard's worker sends (apdash src/server/freshlog-export.ts). */
function payload(
  w: Awaited<ReturnType<typeof world>>,
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    version: 1,
    source: "apdash",
    loggedSessionId: "log-1",
    occurredAt: `${programToday()}T15:30`,
    minutes: 60,
    outcome: "conducted",
    note: "Went through the Common App essay.",
    roundId: "round-2",
    mentor: { id: "apdash-mentor", email: w.m.email, name: w.m.name },
    student: { id: "apdash-student", email: w.studentUser.email, name: "Aziz Student", telegram: null },
    program: { id: "fa-ap-2026", name: "Freshman Academy Admissions Program" },
    ...over,
  };
}

describe("the gate", () => {
  it("answers nobody when no secret is configured", async () => {
    delete process.env.APDASH_API_SECRET;
    expect((await post({})).status).toBe(503);
  });

  it("refuses a missing or wrong secret before reading the body", async () => {
    expect((await post({}, null)).status).toBe(401);
    expect((await post({}, "Bearer nope")).status).toBe(401);
    expect(await prisma.session.count()).toBe(0);
  });

  it("refuses what it cannot read", async () => {
    const w = await world();
    expect((await post("{not json")).status).toBe(400);
    expect((await post(payload(w, { version: 2 }))).status).toBe(400);
    expect((await post(payload(w, { outcome: "late" }))).status).toBe(400);
    expect((await post(payload(w, { occurredAt: "yesterday" }))).status).toBe(400);
    expect((await post(payload(w, { minutes: 0 }))).status).toBe(400);
    expect((await post(payload(w, { minutes: 1.5 }))).status).toBe(400);
    expect(await prisma.session.count()).toBe(0);
  });
});

describe("a consultation from the dashboard", () => {
  it("is logged in the mentor's name, against their time with the student", async () => {
    const w = await world();
    const res = await post(payload(w));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const session = await prisma.session.findUniqueOrThrow({ where: { id } });
    expect(session).toMatchObject({
      mentorId: w.m.id,
      studentId: w.s.id,
      programId: w.ga.id,
      minutes: 60,
      attended: true,
      status: SESSION_STATUS.ACTIVE,
      withinPlan: true,
      note: "Went through the Common App essay.",
    });
    expect(session.date.toISOString()).toBe(`${programToday()}T00:00:00.000Z`);
    expect(
      await prisma.importedSession.findUniqueOrThrow({
        where: { source_externalId: { source: APDASH_SOURCE, externalId: "log-1" } },
      })
    ).toMatchObject({ sessionId: id });
    // The student is told, as for any session a mentor logs.
    expect(await prisma.notification.count({ where: { userId: w.studentUser.id } })).toBe(1);
  });

  it("is logged once however often it is sent", async () => {
    const w = await world();
    const first = (await (await post(payload(w))).json()) as { id: string };
    const again = await post(payload(w));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ id: first.id, duplicate: true });
    expect(await prisma.session.count()).toBe(1);
  });

  it("is logged once when the same meeting arrives twice at the same moment", async () => {
    const w = await world();
    const answers = await Promise.all([post(payload(w)), post(payload(w))]);
    expect(answers.map((a) => a.status).sort()).toContain(201);
    expect(await prisma.session.count()).toBe(1);
  });

  it("takes the dashboard's outcomes as Freshlog's attendance", async () => {
    const w = await world();
    const noShow = (await (await post(payload(w, { loggedSessionId: "a", minutes: 45, outcome: "no-show" }))).json()) as { id: string };
    const excused = (await (await post(payload(w, { loggedSessionId: "b", minutes: 30, outcome: "excused" }))).json()) as { id: string };
    // A no-show is charged and tallied as missed; an excused one charges nothing.
    expect(await prisma.session.findUniqueOrThrow({ where: { id: noShow.id } })).toMatchObject({
      attended: false,
      status: SESSION_STATUS.ACTIVE,
    });
    expect(await prisma.session.findUniqueOrThrow({ where: { id: excused.id } })).toMatchObject({
      status: SESSION_STATUS.RESCHEDULED,
    });
    expect(ATTENDANCE.RESCHEDULED).toBe("RESCHEDULED");
  });

  it("adopts the same meeting the mentor already typed in by hand", async () => {
    const w = await world();
    const typed = await prisma.session.create({
      data: {
        studentId: w.s.id,
        programId: w.ga.id,
        mentorId: w.m.id,
        minutes: 60,
        date: new Date(`${programToday()}T00:00:00.000Z`),
      },
    });
    const res = await post(payload(w));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: typed.id, duplicate: true });
    expect(await prisma.session.count()).toBe(1);
    // A second, separate meeting of another length is still logged.
    expect((await post(payload(w, { loggedSessionId: "log-2", minutes: 30 }))).status).toBe(201);
    expect(await prisma.session.count()).toBe(2);
  });
});

describe("who and where", () => {
  it("refuses a mentor or a student Freshlog does not know, and writes nothing", async () => {
    const w = await world();
    const nobody = await post(payload(w, { mentor: { email: "nobody@freshman.academy" } }));
    expect(nobody.status).toBe(422);
    expect(await nobody.json()).toMatchObject({ field: "mentor" });

    const stranger = await post(payload(w, { student: { email: "stranger@example.com", name: "Stranger" } }));
    expect(stranger.status).toBe(422);
    expect(await stranger.json()).toMatchObject({ field: "student" });

    const noEmail = await post(payload(w, { student: { email: null, name: "No Email" } }));
    expect(noEmail.status).toBe(422);

    expect(await prisma.session.count()).toBe(0);
    // A refusal leaves no claim behind, so the next try starts clean.
    expect(await prisma.importedSession.count()).toBe(0);
  });

  it("refuses a mentor who does not reach the student here", async () => {
    const w = await world();
    const other = await mentor("Other Mentor");
    const res = await post(payload(w, { mentor: { email: other.email } }));
    expect(res.status).toBe(422);
    expect(await prisma.session.count()).toBe(0);
  });

  it("refuses a day that has not happened yet, as the form does", async () => {
    const w = await world();
    const res = await post(payload(w, { occurredAt: "2099-01-01T10:00" }));
    expect(res.status).toBe(422);
    expect(await prisma.importedSession.count()).toBe(0);
  });

  it("asks which program when the two share more than one, and goes by name or the map", async () => {
    const w = await world();
    const sat = await program("SAT Individuals");
    await pairing({ mentorId: w.m.id, programId: sat.id });
    await enroll({ studentId: w.s.id, programId: sat.id });

    const unsure = await post(payload(w));
    expect(unsure.status).toBe(422);
    expect(((await unsure.json()) as { error: string }).error).toContain("more than one");

    // The dashboard program's own name, when Freshlog has one called that.
    const byName = await post(payload(w, { program: { id: "x", name: "sat individuals" } }));
    expect(byName.status).toBe(201);
    const named = (await byName.json()) as { id: string };
    expect((await prisma.session.findUniqueOrThrow({ where: { id: named.id } })).programId).toBe(sat.id);

    // Or the map, by Freshlog program id or name.
    process.env.APDASH_PROGRAMS = JSON.stringify({ "fa-ap-2026": w.ga.id });
    const mapped = (await (await post(payload(w, { loggedSessionId: "log-3" }))).json()) as { id: string };
    expect((await prisma.session.findUniqueOrThrow({ where: { id: mapped.id } })).programId).toBe(w.ga.id);
  });
});

describe("a log that died half way", () => {
  it("is busy while fresh, and logged once it is stale and wrote nothing", async () => {
    const w = await world();
    await prisma.importedSession.create({ data: { source: APDASH_SOURCE, externalId: "log-1" } });
    expect((await post(payload(w))).status).toBe(409);

    await prisma.importedSession.updateMany({
      data: { updatedAt: new Date(Date.now() - STALE_CLAIM_MS - 1000) },
    });
    const res = await post(payload(w));
    expect(res.status).toBe(201);
    expect(await prisma.session.count()).toBe(1);
    expect(await prisma.importedSession.count()).toBe(1);
  });

  it("adopts the session it did write", async () => {
    const w = await world();
    const stale = new Date(Date.now() - STALE_CLAIM_MS - 1000);
    await prisma.importedSession.create({
      data: { source: APDASH_SOURCE, externalId: "log-1", createdAt: stale, updatedAt: stale },
    });
    const written = await prisma.session.create({
      data: {
        studentId: w.s.id,
        programId: w.ga.id,
        mentorId: w.m.id,
        minutes: 60,
        date: new Date(`${programToday()}T00:00:00.000Z`),
      },
    });
    // Prisma sets updatedAt itself on create; put the claim back in the past.
    await prisma.importedSession.updateMany({ data: { updatedAt: stale } });
    const res = await post(payload(w));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: written.id, duplicate: true });
    expect(await prisma.session.count()).toBe(1);
  });
});
