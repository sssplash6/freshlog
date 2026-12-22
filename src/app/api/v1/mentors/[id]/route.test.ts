import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, allocation, grant, mentor, pairing, platformAdmin, program, session, student } from "@/test/db";

/**
 * A mentor's record. What is pinned: who may read it (the mentor, an admin who
 * manages them), that an admin reads only their own programs of it, and that
 * ratings come as a score and a count, never who.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { GET } = await import("@/app/api/v1/mentors/[id]/route");
const get = (id: string, query = "") => GET(new Request(`http://test/api/v1/mentors/${id}${query}`), { params: Promise.resolve({ id }) });

/** A mentor in two programs, a student in each, a session and a rating. */
async function scene() {
  const ga = await program("Global Admissions");
  const mp = await program("Master's Program");
  const m = await mentor("Dilnoza Yusupova");
  await pairing({ mentorId: m.id, programId: ga.id });
  await pairing({ mentorId: m.id, programId: mp.id });
  const aziz = await student({ programId: ga.id, name: "Aziz Tursunov" });
  const bek = await student({ programId: mp.id, name: "Bekzod Ergashev" });
  await allocation({ studentId: aziz.id, mentorId: m.id, minutes: 300, deadlineInDays: 10 });
  await allocation({ studentId: bek.id, mentorId: m.id, minutes: 600, deadlineInDays: 40 });
  await session({ studentId: aziz.id, mentorId: m.id, minutes: 60 });
  await prisma.mentorFeedback.create({ data: { studentId: aziz.id, mentorId: m.id, rating: 4, comment: "Aziz says thanks" } });
  return { ga, mp, m, aziz, bek };
}

beforeEach(() => {
  actor.value = null;
});

describe("GET /api/v1/mentors/:id", () => {
  it("answers 401 with no user", async () => expect((await get("x")).status).toBe(401));

  it("gives a mentor their whole record, ratings as a score and a count only", async () => {
    const { m, aziz } = await scene();
    actor.value = { id: m.id };
    const body = await (await get(m.id)).json();
    expect(body).toMatchObject({ self: true, period: "90d", mentor: { id: m.id, name: "Dilnoza Yusupova" } });
    expect(body.programs.map((p: { name: string }) => p.name).sort()).toEqual(["Global Admissions", "Master's Program"]);
    expect(body.time).toEqual({ delivered: 60, missed: 0, sessions: 1, extra: 0, held: 1, missedSessions: 0, students: 1 });
    // Every hour granted with them and where it went: 60 of Aziz's 300 completed, Bekzod's 600 untouched.
    expect(body.granted).toEqual({
      allotted: 900,
      completed: 60,
      missed: 0,
      expired: 0,
      remaining: 840,
      students: 2,
      outside: { bankCompleted: 0, bankMissed: 0, extra: 0 },
    });
    // Soonest use-by first.
    expect(body.students.map((s: { student: { name: string } }) => s.student.name)).toEqual(["Aziz Tursunov", "Bekzod Ergashev"]);
    expect(body.students[0]).toMatchObject({ completed: 60, remaining: 240, allocated: 300, pending: false });
    expect(body.ratings).toEqual({ count: 1, average: 4 });
    expect(body.ratingsReadable).toBe(true);
    expect(JSON.stringify(body.ratings)).not.toContain(aziz.id);
    expect(JSON.stringify(body)).not.toContain("Aziz says thanks");
  });

  it("gives a SALES grant the mentor's time but no ratings, and says so", async () => {
    const { ga, m } = await scene();
    const sales = await admin("Sardor Sales");
    await grant({ userId: sales.id, programId: ga.id, role: "SALES" });
    actor.value = { id: sales.id };
    const body = await (await get(m.id)).json();
    expect(body.self).toBe(false);
    expect(body.ratings).toBeNull();
    expect(body.ratingsReadable).toBe(false);
  });

  it("narrows an admin's read to their own programs", async () => {
    const { ga, m } = await scene();
    const a = await admin("GA Admin");
    await grant({ userId: a.id, programId: ga.id });
    actor.value = { id: a.id };
    const body = await (await get(m.id)).json();
    expect(body.self).toBe(false);
    expect(body.programs.map((p: { name: string }) => p.name)).toEqual(["Global Admissions"]);
    expect(body.students.map((s: { student: { name: string } }) => s.student.name)).toEqual(["Aziz Tursunov"]);
    expect(JSON.stringify(body)).not.toContain("Master");
  });

  it("gives a platform admin every program", async () => {
    const { m } = await scene();
    actor.value = { id: (await platformAdmin()).id };
    expect((await (await get(m.id)).json()).programs).toHaveLength(2);
  });

  it("answers a student, an admin of another program and a colleague as it answers no such mentor", async () => {
    const { m, aziz } = await scene();
    const elsewhere = await admin("Other Admin");
    await grant({ userId: elsewhere.id, programId: (await program("Other")).id });
    const missing = async () => (await get("nobody")).json();
    for (const reader of [aziz.userId, elsewhere.id, (await mentor("Colleague")).id]) {
      actor.value = { id: reader };
      const res = await get(m.id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(await missing());
    }
  });

  it("reads the period as the page's tabs write it", async () => {
    const { m } = await scene();
    actor.value = { id: m.id };
    expect((await (await get(m.id, "?period=30d")).json()).period).toBe("30d");
    expect((await (await get(m.id, "?period=all")).json()).period).toBe("all");
    expect((await (await get(m.id, "?period=forever")).json()).period).toBe("90d");
  });

  it("takes the Custom tab's typed range, and says the window as the page does", async () => {
    const { m } = await scene();
    actor.value = { id: m.id };
    const body = await (await get(m.id, "?from=2026-01-01&to=2026-01-31")).json();
    expect(body.period).toBe("custom");
    expect(body.window).toMatchObject({ from: "2026-01-01", to: "2026-01-31" });
    // Nothing happened then, so the period's figures are empty; the program table is the ledger, whatever the window.
    expect(body.time).toEqual({ delivered: 0, missed: 0, sessions: 0, extra: 0, held: 0, missedSessions: 0, students: 0 });
    // The grants are all time, so the range leaves them as they are.
    expect(body.granted).toMatchObject({ allotted: 900, completed: 60, remaining: 840 });
    expect(body.recent).toEqual([]);
    expect(body.programTable.find((r: { program: { name: string } }) => r.program.name === "Global Admissions")).toMatchObject({ completed: 60, total: 300 });
  });

  it("counts missed and extra time apart from completed, and says where every granted hour went", async () => {
    const { m, aziz, bek } = await scene();
    // Aziz misses one meeting and gets half an hour out of plan; a voided meeting is nobody's.
    await session({ studentId: aziz.id, mentorId: m.id, minutes: 45, attended: false });
    await session({ studentId: aziz.id, mentorId: m.id, minutes: 30, withinPlan: false });
    await session({ studentId: aziz.id, mentorId: m.id, minutes: 90, status: "VOIDED" });
    // Bekzod is met once through his hour bank, which spends none of this mentor's grant.
    await session({ studentId: bek.id, mentorId: m.id, minutes: 20, fromBank: true });
    // A third student's grant ran out with most of it unused.
    const dina = await student({ programId: (await prisma.program.findFirstOrThrow({ where: { name: "Global Admissions" } })).id, name: "Dina Karimova" });
    await allocation({ studentId: dina.id, mentorId: m.id, minutes: 120, deadlineInDays: -5 });
    await session({ studentId: dina.id, mentorId: m.id, minutes: 30 });

    actor.value = { id: m.id };
    const body = await (await get(m.id)).json();
    // The range: completed is attended, in-plan time (60 + 20 from the bank + 30), and nothing missed or extra is in it.
    expect(body.time).toEqual({
      delivered: 110,
      missed: 45,
      extra: 30,
      // Five active meetings: four were held, one was missed.
      sessions: 5,
      held: 4,
      missedSessions: 1,
      students: 3,
    });
    // All time: 300 + 600 + 120 granted. The parts add up to it.
    expect(body.granted).toEqual({
      allotted: 1020,
      completed: 90,
      missed: 45,
      expired: 90,
      remaining: 795,
      students: 3,
      outside: { bankCompleted: 20, bankMissed: 0, extra: 30 },
    });
    const g = body.granted;
    expect(g.completed + g.missed + g.expired + g.remaining).toBe(g.allotted);
  });

  it("has the page's table per program, counting a student in two programs twice", async () => {
    const { ga, mp, m, aziz } = await scene();
    await prisma.studentEnrollment.create({ data: { studentId: aziz.id, programId: mp.id } });
    await allocation({ studentId: aziz.id, programId: mp.id, mentorId: m.id, minutes: 120, deadlineInDays: 20 });
    actor.value = { id: m.id };
    const body = await (await get(m.id)).json();
    const row = (id: string) => body.programTable.find((r: { program: { id: string } }) => r.program.id === id);
    expect(row(ga.id)).toMatchObject({ students: 1, completed: 60, remaining: 240, total: 300 });
    expect(row(mp.id)).toMatchObject({ students: 2, completed: 0, total: 720 });
    expect(body.programTable.reduce((n: number, r: { students: number }) => n + r.students, 0)).toBe(3);
  });

  it("lists the period's ten newest sessions as sessions, with how many it holds", async () => {
    const { m, aziz } = await scene();
    for (let i = 0; i < 11; i++) await session({ studentId: aziz.id, mentorId: m.id, minutes: 30 });
    actor.value = { id: m.id };
    const body = await (await get(m.id)).json();
    expect(body.sessionCount).toBe(12);
    expect(body.recent).toHaveLength(10);
    expect(body.recent[0]).toMatchObject({ mentor: { id: m.id }, student: { name: "Aziz Tursunov" }, statuses: expect.any(Array) });
  });

  it("keeps a mentor's own recent sessions anonymous to them, whatever grants they hold, as the page does", async () => {
    const { ga, m, aziz } = await scene();
    await grant({ userId: m.id, programId: ga.id });
    const s = await prisma.session.findFirstOrThrow({ where: { mentorId: m.id, studentId: aziz.id } });
    await prisma.session.update({ where: { id: s.id }, data: { studentAnswer: "CONFIRMED", studentRating: 2, studentNote: "Too fast." } });
    actor.value = { id: m.id };
    const body = await (await get(m.id)).json();
    expect(body.recent[0]).toMatchObject({ answer: "CONFIRMED", answerRating: null, answerNote: null });
  });

  it("shows an admin a program the mentor works in where nothing has happened yet as an idle row", async () => {
    const { ga, m } = await scene();
    const quiet = await program("Imkon");
    await pairing({ mentorId: m.id, programId: quiet.id });
    actor.value = { id: (await platformAdmin()).id };
    const body = await (await get(m.id)).json();
    expect(body.programTable.find((r: { program: { id: string } }) => r.program.id === quiet.id)).toMatchObject({ idle: true, students: 0 });
    expect(body.programTable.find((r: { program: { id: string } }) => r.program.id === ga.id).idle).toBeUndefined();
  });
});
