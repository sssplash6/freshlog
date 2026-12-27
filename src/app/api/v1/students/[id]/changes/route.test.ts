import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, enroll, grant, mentor, program, student } from "@/test/db";

/** All changes: who changed what about a student, for whoever manages them, their programs' rows only. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { GET } = await import("@/app/api/v1/students/[id]/changes/route");
const get = (id: string, query = "") =>
  GET(new Request(`http://test/api/v1/students/${id}/changes${query}`), { params: Promise.resolve({ id }) });

beforeEach(() => {
  actor.value = null;
});

async function school() {
  const ga = await program("Global Admissions");
  const masters = await program("Master's Program");
  const akmal = await mentor("Akmal Karimov");
  const aziz = await student({ programId: ga.id, name: "Aziz Tursunov" });
  await enroll({ studentId: aziz.id, programId: masters.id });
  const nodira = await admin("Nodira Aliyeva");
  await grant({ userId: nodira.id, programId: ga.id });
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 10, 6, minutes));
  await prisma.hourAllotmentChange.create({
    data: { studentId: aziz.id, programId: ga.id, mentorId: akmal.id, changedById: nodira.id, oldMinutes: 180, newMinutes: 300, createdAt: at(0) },
  });
  await prisma.hourAllotmentChange.create({
    data: { studentId: aziz.id, programId: masters.id, changedById: nodira.id, oldMinutes: 0, newMinutes: 60, createdAt: at(1) },
  });
  await prisma.studentChange.create({
    data: { studentId: aziz.id, kind: "DEADLINE", programId: ga.id, mentorId: akmal.id, changedById: nodira.id, oldValue: "2026-12-20", newValue: "2027-01-10", createdAt: at(2) },
  });
  await prisma.studentChange.create({
    data: { studentId: aziz.id, kind: "TELEGRAM", changedById: null, oldValue: null, newValue: "aziz", createdAt: at(3) },
  });
  return { ga, akmal, aziz, nodira };
}

describe("GET /api/v1/students/:id/changes", () => {
  it("answers 401 with no user, and a reader who doesn't manage them as if nobody were there", async () => {
    const { aziz } = await school();
    expect((await get(aziz.id)).status).toBe(401);
    actor.value = { id: (await mentor("Somebody Else")).id };
    expect((await get(aziz.id)).status).toBe(404);
    actor.value = { id: (await admin("No Grant")).id };
    expect(await (await get("nobody")).json()).toEqual({ ok: false, error: "Not found." });
  });

  it("lists the reader's programs' changes and the person's, newest first, in Tashkent time", async () => {
    const { ga, akmal, aziz, nodira } = await school();
    actor.value = { id: nodira.id };
    const res = await get(aziz.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ student: { id: aziz.id, name: "Aziz Tursunov" }, type: null, page: 1, pages: 1, total: 3 });
    expect(body.types).toEqual([
      { key: "time", label: "Time" },
      { key: "deadlines", label: "Deadlines" },
      { key: "account", label: "Account" },
    ]);
    expect(body.entries.map((e: { kind: string }) => e.kind)).toEqual(["TELEGRAM", "DEADLINE", "HOURS"]);
    expect(body.entries[0]).toMatchObject({ by: null, program: null, mentor: null, from: null, to: "aziz", day: "2026-12-10", time: "11:03" });
    expect(body.entries[2]).toMatchObject({
      by: { id: nodira.id, name: "Nodira Aliyeva" },
      program: { id: ga.id, name: "Global Admissions" },
      mentor: { id: akmal.id, name: "Akmal Karimov" },
      bank: false,
      from: "180",
      to: "300",
    });
    // The Master's Program's grant is not this reader's to read.
    expect(JSON.stringify(body)).not.toContain("Master");
  });

  it("narrows to one type, and ignores one it doesn't know", async () => {
    const { aziz, nodira } = await school();
    actor.value = { id: nodira.id };
    const deadlines = await (await get(aziz.id, "?type=deadlines")).json();
    expect(deadlines).toMatchObject({ type: "deadlines", total: 1 });
    expect(deadlines.entries.map((e: { kind: string }) => e.kind)).toEqual(["DEADLINE"]);
    expect((await (await get(aziz.id, "?type=nonsense")).json()).type).toBeNull();
  });
});
