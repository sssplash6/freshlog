import { expect, it, vi } from "vitest";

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

it("notes the caller's own version, the last one winning, and nobody else's", async () => {
  const [me, other] = [await mentor("Me"), await mentor("Somebody Else")];
  const row = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

  expect(await send("new")).toBe(401);

  actor.id = me.id;
  expect(await send("new")).toBe(204);
  expect((await row(me.id)).look).toBe("new");
  expect(await send("old")).toBe(204);
  expect((await row(me.id)).look).toBe("old");
  expect(Date.now() - (await row(me.id)).lookAt!.getTime()).toBeLessThan(5000);

  expect(await send("something else")).toBe(400);
  expect((await row(me.id)).look).toBe("old");
  expect((await row(other.id)).look).toBeNull();
});
