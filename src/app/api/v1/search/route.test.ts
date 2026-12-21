import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, allocation, grant, mentor, pairing, program, student } from "@/test/db";

/** Search: the command palette's people, to the readers it answers, and nobody else. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { GET } = await import("@/app/api/v1/search/route");
const get = (q?: string, as?: string) =>
  GET(new Request(`http://test/api/v1/search?${new URLSearchParams({ ...(q === undefined ? {} : { q }), ...(as ? { as } : {}) })}`));

beforeEach(() => {
  actor.value = null;
});

describe("GET /api/v1/search", () => {
  it("answers 401 with no user, and 404 to a student, asked or not", async () => {
    expect((await get("az")).status).toBe(401);
    const s = await student();
    actor.value = { id: s.userId };
    expect((await get("az")).status).toBe(404);
    expect((await get()).status).toBe(404);
  });

  it("finds an admin's students and mentors in their programs only, best match first", async () => {
    const ga = await program("Global Admissions");
    const other = await program("Other");
    await student({ programId: ga.id, name: "Nazarbek Aliev" });
    await student({ programId: ga.id, name: "Aziza Karimova" });
    await student({ programId: other.id, name: "Azamat Elsewhere" });
    const m = await mentor("Azim Mentor");
    await pairing({ mentorId: m.id, programId: ga.id });
    const a = await admin();
    await grant({ userId: a.id, programId: ga.id });
    actor.value = { id: a.id };
    const body = await (await get("az")).json();
    expect(body.students.map((s: { name: string }) => s.name)).toEqual(["Aziza Karimova", "Nazarbek Aliev"]);
    expect(body.students[0].programs).toEqual(["Global Admissions"]);
    expect(body.mentors.map((x: { name: string }) => x.name)).toEqual(["Azim Mentor"]);
    expect(JSON.stringify(body)).not.toContain("Elsewhere");
    expect(await (await get("")).json()).toEqual({ students: [], mentors: [] });
  });

  it("on the mentor side, finds an admin who mentors their own mentee and no mentors, not their staff roster", async () => {
    const ga = await program("Global Admissions");
    const mp = await program("Master's");
    const a = await mentor("Nilufar Admin");
    await grant({ userId: a.id, programId: ga.id });
    await pairing({ mentorId: a.id, programId: mp.id });
    const mine = await student({ programId: mp.id, name: "Bobur Mine" });
    await allocation({ studentId: mine.id, mentorId: a.id, minutes: 60 });
    await student({ programId: ga.id, name: "Bobur Staff" });
    const other = await mentor("Bobur Mentor");
    await pairing({ mentorId: other.id, programId: ga.id });
    actor.value = { id: a.id };
    // The staff side is the website's palette: the program they administer.
    const staff = await (await get("bobur")).json();
    expect(staff.students.map((s: { name: string }) => s.name)).toEqual(["Bobur Staff"]);
    expect(staff.mentors.map((x: { name: string }) => x.name)).toEqual(["Bobur Mentor"]);
    const side = await (await get("bobur", "mentor")).json();
    expect(side.students.map((s: { name: string }) => s.name)).toEqual(["Bobur Mine"]);
    expect(side.mentors).toEqual([]);
  });

  it("finds a mentor's own students only, and no mentors", async () => {
    const ga = await program();
    const m = await mentor();
    await pairing({ mentorId: m.id, programId: ga.id });
    const mine = await student({ programId: ga.id, name: "Aziz Mine" });
    await allocation({ studentId: mine.id, mentorId: m.id, minutes: 60 });
    await student({ programId: (await program("Far")).id, name: "Aziz Theirs" });
    actor.value = { id: m.id };
    const body = await (await get("aziz")).json();
    expect(body.students.map((s: { name: string }) => s.name)).toEqual(["Aziz Mine"]);
    expect(body.mentors).toEqual([]);
    // No program has them any more: the website's palette finds nobody for them.
    await prisma.user.update({ where: { id: m.id }, data: { status: "UNASSIGNED" } });
    expect(await (await get("aziz")).json()).toEqual({ students: [], mentors: [] });
  });
});
