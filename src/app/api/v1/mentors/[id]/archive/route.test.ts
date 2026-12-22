import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, pairing, platformAdmin, program, student } from "@/test/db";

/** Archive and restore a mentor who has left: the website's actions, behind the record's gate. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { POST, DELETE } = await import("@/app/api/v1/mentors/[id]/archive/route");
const record = (await import("@/app/api/v1/mentors/[id]/route")).GET;
const list = (await import("@/app/api/v1/mentors/route")).GET;
const editOf = (await import("@/app/api/v1/mentors/[id]/edit/route")).GET;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const call = (route: typeof POST, id: string) => route(new Request("http://test", { method: "POST" }), ctx(id));
const rows = async (query = "") =>
  ((await (await list(new Request(`http://test/api/v1/mentors${query}`))).json()).rows as { mentor: { name: string }; archived: boolean }[]).map(
    (r) => `${r.mentor.name}${r.archived ? " (archived)" : ""}`
  );

const as = (id: string) => {
  actor.value = { id };
};

beforeEach(() => {
  actor.value = null;
});

async function setUp() {
  const p = await program("Global Admissions");
  const dilnoza = await mentor("Dilnoza Yusupova");
  await pairing({ mentorId: dilnoza.id, programId: p.id });
  const nodira = await admin("Nodira Aliyeva");
  await grant({ userId: nodira.id, programId: p.id });
  return { p, dilnoza, nodira };
}

describe("POST and DELETE /api/v1/mentors/:id/archive", () => {
  it("answers 401, 404 for a mentor the reader does not manage, and 403 to a Leader", async () => {
    const { p, dilnoza } = await setUp();
    expect((await call(POST, dilnoza.id)).status).toBe(401);
    const other = await admin("Elsewhere");
    await grant({ userId: other.id, programId: (await program("Other")).id });
    actor.value = { id: other.id };
    expect((await call(POST, dilnoza.id)).status).toBe(404);
    expect((await call(POST, "c-made-up")).status).toBe(404);
    const leader = await admin("Lola Leader");
    await grant({ userId: leader.id, programId: p.id, role: "LEADER" });
    actor.value = { id: leader.id };
    expect((await call(POST, dilnoza.id)).status).toBe(403);
  });

  it("archives them onto the Archived chip, says so on their record, then restores them", async () => {
    const { dilnoza, nodira } = await setUp();
    actor.value = { id: nodira.id };
    expect((await (await record(new Request("http://test"), ctx(dilnoza.id))).json()).archived).toBeNull();
    const res = await call(POST, dilnoza.id);
    expect((await res.json()).message).toBe("Dilnoza Yusupova is archived. Their sessions and the hours students hold with them are kept.");
    expect(await rows()).toEqual([]);
    expect(await rows("?status=archived")).toEqual(["Dilnoza Yusupova (archived)"]);
    const after = await (await record(new Request("http://test"), ctx(dilnoza.id))).json();
    expect(after.archived).toEqual({ day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), by: "Nodira Aliyeva" });
    // The app offers Restore to whoever its Edit answers, so it still answers for an archived mentor.
    expect((await editOf(new Request("http://test"), ctx(dilnoza.id))).status).toBe(200);
    expect((await (await call(DELETE, dilnoza.id)).json()).message).toBe("Dilnoza Yusupova is restored and can sign in again.");
    expect(await rows()).toEqual(["Dilnoza Yusupova"]);
  });

  // Archiving a mentor ends the whole account's sign-in, so a student who mentors is asked about their studies too.
  describe.each([
    ["archive", POST, "ACTIVE"],
    ["restore", DELETE, "ARCHIVED"],
  ] as const)("%s, for a mentor who also studies", (_name, route, status) => {
    async function studying(where: "elsewhere" | "here") {
      const { p, nodira } = await setUp();
      const elsewhere = await program("Master's Program");
      const kamola = await student({ programId: where === "here" ? p.id : elsewhere.id, name: "Kamola Saidova" });
      await prisma.user.update({ where: { id: kamola.userId }, data: { isMentor: true, status } });
      await pairing({ mentorId: kamola.userId, programId: p.id });
      return { nodira, userId: kamola.userId };
    }
    const statusOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).status;

    it("is refused to an admin of their pairing when they study in a program the admin doesn't run, and a platform admin's to do", async () => {
      const { nodira, userId } = await studying("elsewhere");
      as(nodira.id);
      const res = await call(route, userId);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/^They also study in a program you don't administer/);
      expect(await statusOf(userId)).toBe(status);
      as((await platformAdmin()).id);
      expect((await call(route, userId)).status).toBe(200);
      expect(await statusOf(userId)).not.toBe(status);
    });

    it("is the admin's to do when they study only in the admin's programs", async () => {
      const { nodira, userId } = await studying("here");
      as(nodira.id);
      expect((await call(route, userId)).status).toBe(200);
      expect(await statusOf(userId)).not.toBe(status);
    });
  });
});
