import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, enroll, grant, pairing, platformAdmin, program, student } from "@/test/db";

/** Archive and restore a student who has left: the website's actions, behind the admin's gate. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { POST, DELETE } = await import("@/app/api/v1/students/[id]/archive/route");
const roster = (await import("@/app/api/v1/students/route")).GET;

const call = (route: typeof POST, id: string) =>
  route(new Request("http://test", { method: "POST" }), { params: Promise.resolve({ id }) });
const names = async (query = "") =>
  ((await (await roster(new Request(`http://test/api/v1/students${query}`))).json()).rows as { student: { name: string }; archived: boolean }[]).map(
    (r) => `${r.student.name}${r.archived ? " (archived)" : ""}`
  );

beforeEach(() => {
  actor.value = null;
});

async function setUp() {
  const p = await program("Global Admissions");
  const aziz = await student({ programId: p.id, name: "Aziz Tursunov" });
  const nodira = await admin("Nodira Aliyeva");
  await grant({ userId: nodira.id, programId: p.id });
  return { p, aziz, nodira };
}

const statusOf = async (userId: string) => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).status;

describe("POST and DELETE /api/v1/students/:id/archive", () => {
  it("answers 401, 404 for a student the reader does not read, and 403 to a Leader, changing nothing", async () => {
    const { p, aziz } = await setUp();
    expect((await call(POST, aziz.id)).status).toBe(401);
    const other = await admin("Elsewhere");
    await grant({ userId: other.id, programId: (await program("Other")).id });
    actor.value = { id: other.id };
    expect((await call(POST, aziz.id)).status).toBe(404);
    const leader = await admin("Lola Leader");
    await grant({ userId: leader.id, programId: p.id, role: "LEADER" });
    actor.value = { id: leader.id };
    expect((await call(POST, aziz.id)).status).toBe(403);
    expect(await statusOf(aziz.userId)).toBe("ACTIVE");
  });

  it("archives them off the roster and onto its Archived list, then restores them, in the website's words", async () => {
    const { aziz, nodira } = await setUp();
    actor.value = { id: nodira.id };
    const res = await call(POST, aziz.id);
    expect(await res.json()).toEqual({ ok: true, message: "Aziz Tursunov is archived. Their hours and history are kept." });
    expect(await statusOf(aziz.userId)).toBe("ARCHIVED");
    expect(await names()).toEqual([]);
    expect(await names("?status=archived")).toEqual(["Aziz Tursunov (archived)"]);
    const back = await call(DELETE, aziz.id);
    expect(await back.json()).toEqual({ ok: true, message: "Aziz Tursunov is restored and can sign in again." });
    expect(await names()).toEqual(["Aziz Tursunov"]);
  });

  it("is refused, in the action's words, to an admin of only one of their programs", async () => {
    const { aziz, nodira } = await setUp();
    await enroll({ studentId: aziz.id, programId: (await program("Master's Program")).id });
    actor.value = { id: nodira.id };
    const res = await call(POST, aziz.id);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/^They are also in a program you don't administer/);
    expect(await statusOf(aziz.userId)).toBe("ACTIVE");
  });

  // Archiving a student ends the whole account's sign-in, so its other roles are asked about too.
  describe.each([
    ["archive", POST, "ACTIVE"],
    ["restore", DELETE, "ARCHIVED"],
  ] as const)("%s, for an account that also works somewhere", (_name, route, status) => {
    async function worker() {
      const found = await setUp();
      await prisma.user.update({ where: { id: found.aziz.userId }, data: { status, isMentor: true } });
      return { ...found, elsewhere: await program("Master's Program") };
    }

    it("is refused to a program admin when the account also holds a staff grant, wherever it is", async () => {
      const { aziz, nodira, p } = await worker();
      await grant({ userId: aziz.userId, programId: p.id, role: "LEADER" });
      actor.value = { id: nodira.id };
      const res = await call(route, aziz.id);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("They are also an admin, so only a platform admin can archive or restore them.");
      expect(await statusOf(aziz.userId)).toBe(status);
    });

    it("is refused when they also mentor in a program the admin doesn't run, and allowed when it is theirs", async () => {
      const { aziz, nodira, p, elsewhere } = await worker();
      const there = await pairing({ mentorId: aziz.userId, programId: elsewhere.id });
      actor.value = { id: nodira.id };
      const res = await call(route, aziz.id);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/^They also mentor in a program you don't administer/);
      expect(await statusOf(aziz.userId)).toBe(status);
      await prisma.mentorAssignment.delete({ where: { id: there.id } });
      await pairing({ mentorId: aziz.userId, programId: p.id });
      expect((await call(route, aziz.id)).status).toBe(200);
      expect(await statusOf(aziz.userId)).not.toBe(status);
    });

    it("is a platform admin's to do", async () => {
      const { aziz, elsewhere } = await worker();
      await grant({ userId: aziz.userId, programId: elsewhere.id });
      actor.value = { id: (await platformAdmin()).id };
      expect((await call(route, aziz.id)).status).toBe(200);
      expect(await statusOf(aziz.userId)).not.toBe(status);
    });
  });
});
