import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ n: 0, fail: false }));
vi.mock("@/lib/attention", async (original) => {
  const real = await original<typeof import("@/lib/attention")>();
  return {
    ...real,
    attentionFor: (...args: Parameters<typeof real.attentionFor>) => {
      reads.n++;
      if (reads.fail) return Promise.reject(new Error("no answer"));
      return real.attentionFor(...args);
    },
  };
});

import { attentionFor } from "@/lib/attention";
import { issueCount } from "@/lib/issue-count";
import { prisma } from "@/lib/prisma";
import { admin, enroll, grant, mentor, pairing, platformAdmin, program, student } from "@/test/db";

/** What the bell said before the count was kept: worked out afresh. */
async function afresh(...who: Parameters<typeof attentionFor>) {
  const { statuses } = await attentionFor(...who);
  return statuses.filter((s) => s.type !== "ALL_CLEAR").length;
}

describe("issueCount", () => {
  beforeEach(() => {
    vi.useRealTimers();
    reads.n = 0;
    reads.fail = false;
  });

  it("counts once for the pages the menu loads in the same moment", async () => {
    const who = await platformAdmin();
    await mentor();
    const all = await Promise.all(Array.from({ length: 7 }, () => issueCount(who, "admin")));
    expect(new Set(all).size).toBe(1);
    expect(reads.n).toBe(1);
    expect(all[0]).toBe(await afresh(who, "admin"));
  });

  it("is right again straight after a change", async () => {
    const who = await platformAdmin();
    const before = await issueCount(who, "admin");
    const m = await mentor("Nobody's Mentor");
    const alone = await issueCount(who, "admin");
    expect(alone).toBe(await afresh(who, "admin"));
    expect(alone).toBeGreaterThan(before);
    const p = await program();
    await pairing({ mentorId: m.id, programId: p.id });
    expect(await issueCount(who, "admin")).toBe(await afresh(who, "admin"));
  });

  it("sees what another process wrote", async () => {
    const who = await platformAdmin();
    const m = await mentor();
    const before = await issueCount(who, "admin");
    const other = new Database("prisma/test.db");
    other.prepare(`UPDATE "User" SET "status" = 'ARCHIVED' WHERE id = ?`).run(m.id);
    other.close();
    expect(await issueCount(who, "admin")).toBe(await afresh(who, "admin"));
    expect(await issueCount(who, "admin")).toBeLessThan(before);
  });

  it("keeps people, and one person's two views, apart", async () => {
    const all = await platformAdmin();
    const scoped = await admin();
    const p = await program("Theirs");
    const q = await program("Not theirs");
    await grant({ userId: scoped.id, programId: p.id });
    const s = await student();
    await enroll({ studentId: s.id, programId: q.id });
    await mentor();
    const who = await prisma.user.findUniqueOrThrow({ where: { id: scoped.id } });
    const [a, b] = await Promise.all([issueCount(all, "admin"), issueCount(who, "admin")]);
    expect(a).toBe(await afresh(all, "admin"));
    expect(b).toBe(await afresh(who, "admin"));
    expect(a).not.toBe(b);
  });

  it("asks again after a while, because dates pass without a write", async () => {
    const who = await platformAdmin();
    await issueCount(who, "admin");
    await issueCount(who, "admin");
    expect(reads.n).toBe(1);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
    await issueCount(who, "admin");
    vi.restoreAllMocks();
    expect(reads.n).toBe(2);
  });

  it("does not keep a count that failed", async () => {
    const who = await platformAdmin();
    reads.fail = true;
    await expect(issueCount(who, "admin")).rejects.toThrow("no answer");
    reads.fail = false;
    expect(await issueCount(who, "admin")).toBe(await afresh(who, "admin"));
  });
});
