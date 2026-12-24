import { beforeEach, describe, expect, it, vi } from "vitest";

import { USER_STATUS } from "@/lib/constants";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, partner, partnerEmail, partnerMentor, partnerStaffEmail, platformAdmin, program } from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const rate = (partnerId: string, given: { mentorId?: string; session?: number; rating: number; comment?: string; email?: string }) =>
  prisma.partnerFeedback.create({
    data: {
      partnerId,
      kind: given.mentorId ? "MENTOR" : "SESSION",
      studentEmail: given.email ?? "pupil@test.invalid",
      mentorId: given.mentorId ?? null,
      sessionNumber: given.session ?? null,
      name: given.session ? "Test Pupil" : null,
      rating: given.rating,
      comment: given.comment ?? "Fine.",
    },
  });

describe("the partner tools", () => {
  it("are a platform admin's alone, and an unknown partner is an unknown partner", async () => {
    const p = await partner();
    const listed = await partnerStaffEmail(p.id, "head@test.invalid");
    const pr = await program();
    const boss = await admin();
    await grant({ userId: boss.id, programId: pr.id });
    const calls = (partner_id: string): [string, object][] => [
      ["get_partner_feedback", { partner_id }],
      ["get_partner_settings", { partner_id }],
      ["update_partner", { partner_id, form_open: false }],
      ["add_partner_students", { partner_id, emails: ["a@test.invalid"] }],
      ["add_partner_staff", { partner_id, emails: ["a@test.invalid"] }],
      ["remove_partner_email", { partner_id, list: "staff", email_id: listed.id }],
      ["set_partner_mentors", { partner_id, remove_mentor_ids: ["x"] }],
    ];
    for (const user of [boss, await mentor()]) {
      for (const [tool, args] of [...calls(p.id), ["list_partners", {}], ["create_partner", { name: "New", slug: "new" }]] as [string, object][]) {
        expect((await callTool(user, tool, args)).isError, tool).toBe(true);
      }
    }
    const top = await platformAdmin();
    for (const [tool, args] of calls("no-such-partner")) {
      expect(wordsOf(await callTool(top, tool, args)), tool).toContain("nothing with that id");
    }
    expect(await prisma.feedbackPartner.findMany({ select: { id: true, active: true } })).toEqual([{ id: p.id, active: true }]);
    expect(await prisma.partnerStaff.count()).toBe(1);
  });
});

describe("list_partners and get_partner_feedback", () => {
  it("count and average one partner's ratings, narrowed by the filters", async () => {
    const top = await platformAdmin();
    const [p, other] = [await partner({ name: "Alpha", active: false }), await partner({ name: "Beta" })];
    const [a, b] = [await mentor("Mentor A"), await mentor("Mentor B")];
    await rate(p.id, { mentorId: a.id, rating: 5, comment: "Very clear" });
    await rate(p.id, { mentorId: b.id, rating: 2 });
    await rate(p.id, { session: 4, rating: 4, email: "someone@test.invalid" });
    await rate(other.id, { session: 4, rating: 1, comment: "Elsewhere" });

    const list = (await callTool(top, "list_partners")).structuredContent!;
    expect(list.partners).toMatchObject([
      { partner_id: p.id, form_open: false, ratings: 3, average_rating: 3.7 },
      { partner_id: other.id, form_open: true, ratings: 1, average_rating: 1 },
    ]);

    const ask = async (args: object) => callTool(top, "get_partner_feedback", { partner_id: p.id, ...args });
    const all = await ask({ limit: 2 });
    expect(all.structuredContent).toMatchObject({ total: 3, average_rating: 3.7, next_offset: 2, by_mentor: [{ name: "Mentor B" }, { name: "Mentor A" }] });
    expect(wordsOf(all)).not.toContain("Elsewhere");
    expect((await ask({ limit: 2, offset: 2 })).structuredContent).toMatchObject({ next_offset: null });
    expect((await ask({ mentor_id: a.id })).structuredContent).toMatchObject({ total: 1, average_rating: 5, feedback: [{ comment: "Very clear", mentor: { name: "Mentor A" } }] });
    expect((await ask({ about: "SESSION" })).structuredContent).toMatchObject({ total: 1, feedback: [{ session_number: 4, student_name: "Test Pupil" }] });
    expect((await ask({ rating: 2 })).structuredContent).toMatchObject({ total: 1 });
    expect((await ask({ search: "someone" })).structuredContent).toMatchObject({ total: 1 });
    expect((await ask({ to: "2020-01-01" })).structuredContent).toMatchObject({ total: 0, average_rating: null });
  });
});

describe("setting a partner up", () => {
  it("adds one, and gives its id and links", async () => {
    const top = await platformAdmin();
    const made = await callTool(top, "create_partner", { name: "Test School", slug: "Test-School" });
    const row = await prisma.feedbackPartner.findUniqueOrThrow({ where: { slug: "test-school" } });
    expect(made.isError).toBeUndefined();
    expect(made.structuredContent).toMatchObject({ partner_id: row.id });
    expect(made.structuredContent!.form_url).toMatch(/\/f\/test-school$/);
    const taken = await callTool(top, "create_partner", { name: "Another", slug: "test-school" });
    expect([taken.isError, wordsOf(taken)]).toEqual([true, "slug: That link is already used."]);
    expect((await callTool(top, "create_partner", { name: "Another", slug: "a/b" })).isError).toBe(true);
  });

  it("renames without closing the form, and closes without renaming", async () => {
    const top = await platformAdmin();
    const p = await partner({ name: "Old" });
    const now = () => prisma.feedbackPartner.findUniqueOrThrow({ where: { id: p.id }, select: { name: true, active: true } });
    await callTool(top, "update_partner", { partner_id: p.id, name: "New" });
    expect(await now()).toEqual({ name: "New", active: true });
    expect(wordsOf(await callTool(top, "update_partner", { partner_id: p.id, form_open: false }))).toContain("Saved. New's form is closed.\nIt was open.");
    expect(await now()).toEqual({ name: "New", active: false });
    await partnerEmail(p.id, "one@test.invalid");
    expect(wordsOf(await callTool(top, "update_partner", { partner_id: p.id, form_open: true }))).toContain(
      "It was closed. Now 1 student email can rate, and 0 of the school's staff can read every rating."
    );
    await callTool(top, "update_partner", { partner_id: p.id, form_open: false });
    await callTool(top, "update_partner", { partner_id: p.id, name: "Newer" });
    expect(await now()).toEqual({ name: "Newer", active: false });
    expect((await callTool(top, "update_partner", { partner_id: p.id })).isError).toBe(true);
  });

  it("keeps the two email lists apart, and takes off only what is on the list named", async () => {
    const top = await platformAdmin();
    const [p, other] = [await partner({ name: "Alpha" }), await partner()];
    await partnerEmail(p.id, "old@test.invalid");
    const theirs = await partnerEmail(other.id, "theirs@test.invalid");
    const added = await callTool(top, "add_partner_students", { partner_id: p.id, emails: ["NEW@test.invalid", "old@test.invalid", "not-an-email"] });
    expect(wordsOf(added)).toBe("Added 1. 1 already listed. 1 not valid: not-an-email.");
    await callTool(top, "add_partner_staff", { partner_id: p.id, emails: ["head@test.invalid"] });

    const listOf = async (list: string, more: object = {}) =>
      (await callTool(top, "get_partner_settings", { partner_id: p.id, list, ...more })).structuredContent as Record<string, { email_id: string; email: string }[]>;
    expect((await listOf("students")).students.map((e) => e.email)).toEqual(["new@test.invalid", "old@test.invalid"]);
    const [head] = (await listOf("staff")).staff;
    expect(head.email).toBe("head@test.invalid");
    const [old] = (await listOf("students", { search: "old" })).students;

    const remove = (list: string, email_id: string) => callTool(top, "remove_partner_email", { partner_id: p.id, list, email_id });
    // Another school's entry, and an entry of the other list, are not there.
    const elsewhere = wordsOf(await remove("students", theirs.id));
    expect(elsewhere).toContain("nothing with that id");
    expect(wordsOf(await remove("students", head.email_id))).toBe(elsewhere);
    expect(wordsOf(await remove("students", old.email_id))).toContain("old@test.invalid is off Alpha's students list");
    expect(wordsOf(await remove("staff", head.email_id))).toContain("can no longer read the feedback");
    expect((await prisma.partnerStudent.findMany()).map((e) => e.email).sort()).toEqual(["new@test.invalid", "theirs@test.invalid"]);
    expect(await prisma.partnerStaff.count()).toBe(0);
  });

  it("puts mentors on the form and takes them off, leaving the rest", async () => {
    const top = await platformAdmin();
    const p = await partner();
    const [a, b, c] = [await mentor("Mentor A"), await mentor("Mentor B"), await mentor("Mentor C")];
    const gone = await mentor("Left");
    await prisma.user.update({ where: { id: gone.id }, data: { status: USER_STATUS.ARCHIVED } });
    await partnerMentor(p.id, a.id);
    await partnerMentor(p.id, b.id);
    const ticked = async () => (await prisma.partnerMentor.findMany({ where: { partnerId: p.id } })).map((m) => m.mentorId).sort();
    const set = (args: object) => callTool(top, "set_partner_mentors", { partner_id: p.id, ...args });

    // Both, though the action replaces the whole list and they were sent at once.
    const d = await mentor("Mentor D");
    await Promise.all([set({ add_mentor_ids: [c.id] }), set({ add_mentor_ids: [d.id] })]);
    expect(await ticked()).toEqual([a.id, b.id, c.id, d.id].sort());
    await set({ remove_mentor_ids: [d.id] });
    expect(wordsOf(await set({ remove_mentor_ids: [b.id] }))).toContain("Mentor A, Mentor C");
    expect(await ticked()).toEqual([a.id, c.id].sort());
    // Not offered on the page, so not here, and nothing else is saved with them.
    for (const wrong of [gone.id, (await admin()).id, "nobody"]) {
      expect((await set({ add_mentor_ids: [b.id, wrong] })).isError).toBe(true);
    }
    expect((await set({})).isError).toBe(true);
    expect(await ticked()).toEqual([a.id, c.id].sort());
    const { mentors } = (await callTool(top, "get_partner_settings", { partner_id: p.id })).structuredContent as { mentors: { name: string; on_the_form: boolean }[] };
    expect(mentors.map((m) => [m.name, m.on_the_form])).toEqual([["Mentor A", true], ["Mentor B", false], ["Mentor C", true], ["Mentor D", false]]);
  });
});
