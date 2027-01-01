import { expect, it, vi } from "vitest";

import { noticeDue } from "@/lib/new-version";
import { prisma } from "@/lib/prisma";
import { mentor } from "@/test/db";

const actor = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.id ? prisma.user.findUnique({ where: { id: actor.id } }) : null,
}));

const { POST } = await import("./route");
const send = async (body: string) =>
  (await POST(new Request("http://localhost/api/look", { method: "POST", body }))).status;

it("shows the update notice once per person, and an old page's note does not count as reading it", async () => {
  const before = new Date("2026-12-01");
  const [me, other] = [await mentor("Me"), await mentor("Somebody Else")];
  await prisma.user.updateMany({ data: { createdAt: before } });
  const row = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

  expect(await send("told")).toBe(401);

  actor.id = me.id;
  expect(await send("new")).toBe(400);
  expect(noticeDue(await row(me.id))).toBe(true);

  expect(await send("told")).toBe(204);
  expect(noticeDue(await row(me.id))).toBe(false);
  expect(noticeDue(await row(other.id))).toBe(true);
});

it("says nothing to somebody who joined after the update", () => {
  expect(noticeDue({ look: null, createdAt: new Date("2027-01-10") })).toBe(false);
});
