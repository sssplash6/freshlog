import { describe, expect, it, vi } from "vitest";

import { ROLES } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { allocation, grant, mentor, pairing, platformAdmin, program, student } from "@/test/db";

/**
 * Limited access: a mentor sees only the students they are linked to, wherever
 * the app asks. Every case here has a general mentor beside the limited one,
 * since "nothing changes for the mentors we have" is the other half of it.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { applicationAccess, assertExchangeSender, assertTaskAssigner, mentorReaches } = await import("@/lib/authz");
const { mentorCaseload, reachablePrograms } = await import("@/lib/queries");
const { searchFor } = await import("@/lib/search");
const { createMentor, updateMentor } = await import("@/lib/actions/mentors");
const { setMentorAccessRule } = await import("@/lib/actions/mentor-access");
const { logSession } = await import("@/lib/actions/sessions");

const userOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const profileOf = (id: string) =>
  prisma.studentProfile.findUniqueOrThrow({
    where: { id },
    include: { user: true, enrollments: { include: { program: true } } },
  });

async function school() {
  const prog = await program("Global Admissions");
  await prisma.program.update({ where: { id: prog.id }, data: { tracksAdmissions: true } });
  const other = await program("Masters");
  const limited = await mentor("Limited Mentor");
  await prisma.user.update({ where: { id: limited.id }, data: { mentorAccess: "LIMITED" } });
  const general = await mentor("General Mentor");
  for (const m of [limited, general]) {
    await pairing({ mentorId: m.id, programId: prog.id });
    await pairing({ mentorId: m.id, programId: other.id });
  }
  const mine = await student({ programId: prog.id, name: "Zed Linked" });
  const stranger = await student({ programId: prog.id, name: "Zed Stranger" });
  await prisma.studentEnrollment.create({
    data: { studentId: mine.id, programId: other.id, createdById: mine.userId },
  });
  for (const m of [limited, general]) {
    await allocation({ studentId: mine.id, programId: prog.id, mentorId: m.id, minutes: 600 });
  }
  // An hour bank of the program, which any general mentor's meeting may draw on.
  const banked = await student({ programId: prog.id, name: "Zed Banked" });
  await allocation({ studentId: banked.id, programId: prog.id, mentorId: null, minutes: 300 });
  await prisma.hourAllocation.updateMany({ where: { studentId: banked.id }, data: { isBank: true } });
  // Unassigned time, which a general mentor of the program may claim.
  await allocation({ studentId: stranger.id, programId: prog.id, mentorId: null, minutes: 300 });
  return {
    prog,
    other,
    limited: await userOf(limited.id),
    general: await userOf(general.id),
    mine: await profileOf(mine.id),
    banked,
    stranger: await profileOf(stranger.id),
  };
}

const logForm = (studentId: string, programId: string, mentorId?: string) => {
  const f = new FormData();
  f.set("studentProfileId", studentId);
  f.set("programId", programId);
  f.set("minutes", "60");
  f.set("date", new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  if (mentorId) f.set("mentorId", mentorId);
  return f;
};

describe("a mentor with limited access", () => {
  it("opens and finds only the students linked to them", async () => {
    const s = await school();
    expect(await mentorReaches(s.limited, s.mine)).toBe(true);
    expect(await mentorReaches(s.limited, s.stranger)).toBe(false);
    expect(await mentorReaches(s.general, s.stranger)).toBe(true);

    const found = async (u: typeof s.limited) => (await searchFor(u, "Zed"))!.students.map((x) => x.id).sort();
    expect(await found(s.limited)).toEqual([s.mine.id]);
    expect(await found(s.general)).toEqual([s.mine.id, s.stranger.id, s.banked.id].sort());
  });

  it("is offered nobody else to log for, unassigned time included", async () => {
    const s = await school();
    const seen = async (id: string) => {
      const c = await mentorCaseload(id);
      return new Set([...c.students.map((r) => r.profile.id), ...c.loggable.map((r) => r.id)]);
    };
    expect([...(await seen(s.limited.id))]).toEqual([s.mine.id]);
    for (const other of [s.stranger, s.banked]) expect((await seen(s.general.id)).has(other.id)).toBe(true);
    // Linked in one program is not linked in the other they share.
    expect((await reachablePrograms(s.limited.id, s.mine)).map((p) => p.id)).toEqual([s.prog.id]);
    expect((await reachablePrograms(s.general.id, s.mine)).length).toBe(2);
  });

  it("is refused a log for anybody else, which an admin may still make for them", async () => {
    const s = await school();
    actor.value = s.limited;
    expect(await logSession(null, logForm(s.stranger.id, s.prog.id))).toMatchObject({ ok: false, field: "studentProfileId" });
    expect(await logSession(null, logForm(s.mine.id, s.prog.id))).toMatchObject({ ok: true });
    actor.value = await platformAdmin();
    expect(await logSession(null, logForm(s.stranger.id, s.prog.id, s.limited.id))).toMatchObject({ ok: true });
    // The meeting is a link, so the student is theirs from here.
    expect(await mentorReaches(s.limited, s.stranger)).toBe(true);
  });

  it("reads no application, sets no task and sends nobody it isn't linked to", async () => {
    const s = await school();
    const refused = { ok: false };
    expect(await applicationAccess(s.limited, s.stranger)).toEqual({ read: false, write: false });
    expect(await applicationAccess(s.limited, s.mine)).toEqual({ read: true, write: true });
    expect(await applicationAccess(s.general, s.stranger)).toEqual({ read: true, write: true });
    for (const assert of [assertTaskAssigner, assertExchangeSender]) {
      expect(await assert(s.limited, s.stranger, s.prog.id)).toMatchObject(refused);
      expect(await assert(s.limited, s.mine, s.prog.id)).toBeNull();
      expect(await assert(s.limited, s.mine, s.other.id)).toMatchObject(refused);
      expect(await assert(s.general, s.stranger, s.prog.id)).toBeNull();
    }
  });
});

describe("what each kind allows", () => {
  const flip = (level: string, ability: string, on: boolean) => {
    const f = new FormData();
    f.set("level", level);
    f.set("ability", ability);
    f.set("on", String(on));
    return setMentorAccessRule(null, f);
  };

  it("is a platform admin's to change, and takes effect", async () => {
    const s = await school();
    actor.value = s.general;
    expect(await flip("LIMITED", "programStudents", true)).toMatchObject({ ok: false });
    expect(await mentorReaches(s.limited, s.stranger)).toBe(false);

    actor.value = await platformAdmin();
    expect(await flip("LIMITED", "programStudents", true)).toMatchObject({ ok: true });
    expect(await mentorReaches(s.limited, s.stranger)).toBe(true);
    await flip("LIMITED", "studentTasks", false);
    await flip("GENERAL", "applications", false);
    expect(await assertTaskAssigner(s.limited, s.mine, s.prog.id)).toMatchObject({ ok: false });
    expect(await assertTaskAssigner(s.general, s.mine, s.prog.id)).toBeNull();
    expect(await applicationAccess(s.general, s.mine)).toEqual({ read: false, write: false });
    // The second switch left the first alone.
    expect(await mentorReaches(s.limited, s.stranger)).toBe(true);
  });
});

describe("choosing a mentor's access", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };

  it("registers the kind asked for, and general when the app does not ask", async () => {
    const prog = await program();
    actor.value = await platformAdmin();
    const base = { firstName: "New", lastName: "Mentor", targets: `p:${prog.id}` };
    await createMentor(null, form({ ...base, email: "a@test.invalid", access: "LIMITED" }));
    await createMentor(null, form({ ...base, email: "b@test.invalid" }));
    expect(await createMentor(null, form({ ...base, email: "c@test.invalid", access: "ALL" }))).toMatchObject({ ok: false });
    const kinds = await prisma.user.findMany({ where: { role: ROLES.MENTOR }, orderBy: { email: "asc" }, select: { mentorAccess: true } });
    expect(kinds.map((k) => k.mentorAccess)).toEqual(["LIMITED", "GENERAL"]);
  });

  it("is changed only by an admin of every program they work in", async () => {
    const s = await school();
    const edit = (access?: string) =>
      updateMentor(null, (() => {
        const f = form({ mentorId: s.limited.id, name: s.limited.name!, email: s.limited.email, ...(access ? { access } : {}) });
        f.append("targets", `p:${s.prog.id}`);
        f.append("targets", `p:${s.other.id}`);
        return f;
      })());
    const kind = async () => (await userOf(s.limited.id)).mentorAccess;
    const boss = await mentor("Program Admin");
    await grant({ userId: boss.id, programId: s.prog.id });
    actor.value = boss;
    expect(await edit("GENERAL")).toMatchObject({ ok: false });
    // Saved without the field, as the app saves it, it stays what it was.
    expect(await edit()).toMatchObject({ ok: true });
    expect(await kind()).toBe("LIMITED");
    await grant({ userId: boss.id, programId: s.other.id });
    expect(await edit("GENERAL")).toMatchObject({ ok: true });
    expect(await kind()).toBe("GENERAL");
  });
});
