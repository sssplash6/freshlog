import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, platformAdmin, program, student } from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";
import { TOOLS } from "@/lib/mcp/tools";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const held = async (userId: string) =>
  Object.fromEntries((await prisma.programStaff.findMany({ where: { userId } })).map((g) => [g.programId, g.role]));

type Access = { people: { user_id: string; runs_platform: boolean; programs: { name: string; level: string }[] }[]; total: number; next_offset: number | null };

describe("the platform tools", () => {
  it("are nobody's but a platform admin's, a program's own admin included", async () => {
    const p = await program();
    const boss = await admin();
    await grant({ userId: boss.id, programId: p.id });
    const pupil = await student({ programId: p.id });
    const others = [boss, await mentor(), await prisma.user.findUniqueOrThrow({ where: { id: pupil.userId } })];
    const calls: [string, object][] = [
      ["get_platform_access", {}],
      ["grant_program_access", { user_id: boss.id, program_ids: [p.id], level: "ADMIN" }],
      ["revoke_program_access", { user_id: boss.id, program_ids: [p.id] }],
      ["set_platform_admin", { user_id: boss.id, runs_platform: true }],
    ];
    for (const user of others) {
      for (const [tool, args] of calls) {
        expect((await callTool(user, tool, args)).isError, tool).toBe(true);
        expect(await TOOLS.find((t) => t.name === tool)!.available(await contextOf(user))).toBe(false);
      }
    }
    expect(await held(boss.id)).toEqual({ [p.id]: "ADMIN" });
    expect(await prisma.user.count({ where: { platformAdmin: true } })).toBe(0);
  });
});

describe("get_platform_access", () => {
  it("lists staff and mentors with what they hold, and no student", async () => {
    const p = await program("Test Program A");
    const boss = await platformAdmin("Boss");
    const lead = await admin("Lead Person");
    await grant({ userId: lead.id, programId: p.id, role: "LEADER" });
    await mentor("Some Mentor");
    await student({ programId: p.id, name: "Not Offered" });

    const all = await callTool(boss, "get_platform_access");
    expect(wordsOf(all)).not.toContain("Not Offered");
    expect(all.structuredContent).toMatchObject({ programs: [{ program_id: p.id, name: "Test Program A" }] });
    const some = (await callTool(boss, "get_platform_access", { search: "lead p" })).structuredContent as Access;
    expect(some.people).toMatchObject([{ user_id: lead.id, runs_platform: false, programs: [{ program_id: p.id, name: "Test Program A", level: "LEADER" }] }]);
    const holding = (await callTool(boss, "get_platform_access", { with_access_only: true, limit: 1 })).structuredContent as Access;
    expect(holding).toMatchObject({ total: 2, next_offset: 1 });
  });
});

describe("grant_program_access and revoke_program_access", () => {
  it("change the programs named and no other", async () => {
    const [a, b, c] = [await program("A"), await program("B"), await program("C")];
    const boss = await platformAdmin();
    const m = await mentor("Test Mentor");
    await grant({ userId: m.id, programId: a.id, role: "SALES" });

    const given = await callTool(boss, "grant_program_access", { user_id: m.id, program_ids: [b.id, c.id], level: "LEADER" });
    expect(wordsOf(given)).toBe(
      "Test Mentor is now a leader for B. Test Mentor is now a leader for C.\nB: no access before, LEADER now.\nC: no access before, LEADER now."
    );
    expect(await held(m.id)).toEqual({ [a.id]: "SALES", [b.id]: "LEADER", [c.id]: "LEADER" });

    const taken = await callTool(boss, "revoke_program_access", { user_id: m.id, program_ids: [b.id] });
    expect(wordsOf(taken)).toBe("Test Mentor no longer has access to B.");
    expect(await held(m.id)).toEqual({ [a.id]: "SALES", [c.id]: "LEADER" });
    // Nothing there to take is said, and not called a removal.
    expect(wordsOf(await callTool(boss, "revoke_program_access", { user_id: m.id, program_ids: [b.id] }))).toContain("nothing changed");
  });

  it("change nothing when one program does not exist, or the person can't be given access", async () => {
    const p = await program();
    const boss = await platformAdmin();
    const m = await mentor();
    const pupil = await student({ programId: p.id });
    const give = (user_id: string, program_ids: string[], level = "ADMIN") =>
      callTool(boss, "grant_program_access", { user_id, program_ids, level });

    expect((await give(m.id, [p.id, "no-such-program"])).isError).toBe(true);
    expect((await give(m.id, [p.id], "OWNER")).isError).toBe(true);
    // A student is not on the page this is done from, so they are nobody here.
    const asPupil = await give(pupil.userId, [p.id]);
    expect(asPupil.isError).toBe(true);
    expect(wordsOf(asPupil)).toBe(wordsOf(await give("no-such-person", [p.id])));
    expect(await prisma.programStaff.count()).toBe(0);
  });
});

describe("several changes of access sent at once", () => {
  it("leaves one platform admin, and says what each level was", async () => {
    const boss = await platformAdmin("Boss");
    const second = await platformAdmin("Second");
    await Promise.all([second, boss].map((who) => callTool(boss, "set_platform_admin", { user_id: who.id, runs_platform: false })));
    expect(await prisma.user.count({ where: { platformAdmin: true } })).toBe(1);

    const [p, q] = [await program("One"), await program("Two")];
    const other = await admin("Other");
    const give = (args: object) => callTool(boss, "grant_program_access", { user_id: other.id, ...args });
    const answers = await Promise.all([give({ program_ids: [p.id], level: "ADMIN" }), give({ program_ids: [p.id, q.id], level: "SALES" })]);
    expect(answers.map(wordsOf).join("\n")).toMatch(/One: no access before, ADMIN now\.[\s\S]*One: ADMIN before, SALES now\.\nTwo: no access before, SALES now\./);
    expect((await prisma.programStaff.findMany({ where: { userId: other.id } })).map((g) => g.role)).toEqual(["SALES", "SALES"]);
  });
});

describe("set_platform_admin", () => {
  it("gives it, takes it away, and never from the last one", async () => {
    const boss = await platformAdmin("Boss");
    const other = await admin("Other");
    const runs = async (userId: string) => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).platformAdmin;

    // Left out, the action would read it as "take it away".
    expect((await callTool(boss, "set_platform_admin", { user_id: boss.id })).isError).toBe(true);
    const last = await callTool(boss, "set_platform_admin", { user_id: boss.id, runs_platform: false });
    expect([last.isError, await runs(boss.id)]).toEqual([true, true]);
    expect(wordsOf(await callTool(boss, "set_platform_admin", { user_id: other.id, runs_platform: true }))).toBe("Other runs the platform.");
    expect(await runs(other.id)).toBe(true);
    await callTool(other, "set_platform_admin", { user_id: boss.id, runs_platform: false });
    expect(await runs(boss.id)).toBe(false);
    expect(wordsOf(await callTool(other, "set_platform_admin", { user_id: "nobody", runs_platform: true }))).toContain("Nobody with that id");
  });
});
