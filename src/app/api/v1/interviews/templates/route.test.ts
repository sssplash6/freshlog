import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, platformAdmin, program } from "@/test/db";

/** Interview templates: what students rehearse, with the questions, for whoever administers a program. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { GET } = await import("@/app/api/v1/interviews/templates/route");

beforeEach(() => {
  actor.value = null;
});

describe("GET /api/v1/interviews/templates", () => {
  it("answers 401 with no user, and a reader who administers nothing like a page that does not exist", async () => {
    expect((await GET()).status).toBe(401);
    actor.value = { id: (await mentor()).id };
    const res = await GET();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "Not found." });
  });

  it("lists the picker's templates in order with their questions, and the retired ones apart", async () => {
    await prisma.interviewTemplate.updateMany({ data: { retiredAt: new Date() } });
    await prisma.interviewTemplate.create({
      data: { name: "Why this school", summary: "", questions: JSON.stringify(["Why us?"]), position: 2 },
    });
    const first = await prisma.interviewTemplate.create({
      data: { name: "Behavioral", summary: "Who you are", questions: JSON.stringify(["Tell me about yourself.", "A failure?"]), position: 1 },
    });
    const p = await program("Global Admissions");
    const nodira = await admin("Nodira Aliyeva");
    await grant({ userId: nodira.id, programId: p.id });

    actor.value = { id: nodira.id };
    const body = await (await GET()).json();
    expect(body.canEdit).toBe(false);
    expect(body.live).toEqual([
      { id: first.id, name: "Behavioral", summary: "Who you are", questions: ["Tell me about yourself.", "A failure?"] },
      { id: expect.any(String), name: "Why this school", summary: "", questions: ["Why us?"] },
    ]);
    expect(body.retired.length).toBeGreaterThan(0);

    actor.value = { id: (await platformAdmin()).id };
    expect((await (await GET()).json()).canEdit).toBe(true);
  });
});
