import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { TOOLS } from "@/lib/mcp/tools";
import { prisma } from "@/lib/prisma";
import { admin, allocation, assignment, grant, inDays, level, mentor, pairing, platformAdmin, program, session, student, studentTask } from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});
afterEach(() => vi.unstubAllEnvs());

type Row = Record<string, unknown>;
type ToDo = { type: string; count?: number; subject: { id: string; name: string } | null };

const userOf = (s: { userId: string }) => prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
const answer = async (...call: Parameters<typeof callTool>) => {
  const result = await callTool(...call);
  if (result.isError) throw new Error(wordsOf(result));
  return result.structuredContent!;
};
const offered = async (user: Parameters<typeof contextOf>[0], name: string) =>
  TOOLS.find((tool) => tool.name === name)!.available(await contextOf(user));

/** An institute: one program with a level, its staff, a mentor, and a student with time from them. */
async function world() {
  const p = await program("Research");
  await prisma.program.update({ where: { id: p.id }, data: { space: "INSTITUTE" } });
  const l = await level({ programId: p.id, name: "Emerging", standardMinutes: 600, standardDays: 60 });
  const [a, m] = [await admin(), await mentor("Test Guide")];
  await grant({ userId: a.id, programId: p.id });
  const pair = await pairing({ mentorId: m.id, programId: p.id });
  const s = await student({ programId: p.id, levelId: l.id, name: "Test Learner" });
  await prisma.studentProfile.update({ where: { id: s.id }, data: { telegramUsername: "learner" } });
  await allocation({ studentId: s.id, programId: p.id, mentorId: m.id, minutes: 300, amountPaid: 987654 });
  return { p, l, a, m, s, pair };
}

describe("get_admin_home", () => {
  it("shows staff their programs and nobody else's, and an institute's levels", async () => {
    const { p, l, a } = await world();
    const other = await program("Elsewhere");
    await student({ programId: other.id, name: "Unseen Person" });

    const home = await answer(a, "get_admin_home");
    expect(home).toMatchObject({
      students: 1,
      programs: [{ program_id: p.id, students: 1, minutes_left: 300 }],
      levels: [{ level_id: l.id, name: "Emerging", standard_grant_minutes: 600, standard_grant_days: 60, students: 1, minutes_left: 300 }],
    });
    expect(JSON.stringify(home)).not.toMatch(/Elsewhere|Unseen|987654/);

    const all = await answer(await platformAdmin(), "get_admin_home");
    expect(all.programs).toHaveLength(2);
    expect(all).not.toHaveProperty("levels");
  });

  it("is not a mentor's or a student's", async () => {
    const { m, s } = await world();
    expect(await offered(m, "get_admin_home")).toBe(false);
    expect(await offered(await userOf(s), "get_admin_home")).toBe(false);
  });
});

describe("get_mentor_home", () => {
  it("shows one's own students, and refuses a program that isn't among them", async () => {
    const { p, m, s } = await world();
    const elsewhere = await program("Elsewhere");
    const home = await answer(m, "get_mentor_home", { program_id: undefined, sort: "deadline", direction: "desc" });
    expect(home).toMatchObject({ minutes_left: 300, students_total: 1, students: [{ student_id: s.id, program: { id: p.id }, minutes_left: 300 }] });
    expect(JSON.stringify(home)).not.toContain("987654");
    const none = wordsOf(await callTool(m, "get_mentor_home", { program_id: "none" }));
    expect(wordsOf(await callTool(m, "get_mentor_home", { program_id: elsewhere.id }))).toBe(none);
    expect((await answer(await mentor(), "get_mentor_home")).students).toEqual([]);
  });

  it("asks for a name first, as the website does", async () => {
    const m = await prisma.user.create({ data: { email: "nameless@test.invalid", role: "MENTOR" } });
    expect(wordsOf(await callTool(m, "get_mentor_home"))).toContain("complete_onboarding");
  });
});

describe("get_student_home", () => {
  it("shows one's own time and meetings, and neither what was paid nor the mentor's note", async () => {
    const { p, m, s, pair } = await world();
    await prisma.mentorAssignment.update({ where: { id: pair.id }, data: { calendlyUrl: "https://calendly.com/test-guide" } });
    const held = await session({ studentId: s.id, mentorId: m.id, programId: p.id, minutes: 60 });
    await prisma.session.update({ where: { id: held.id }, data: { note: "mentor's private words" } });

    const home = await answer(await userOf(s), "get_student_home");
    expect(home).toMatchObject({
      minutes: { given: 300, left: 240 },
      time: [{ held_by: "mentor", mentor: { id: m.id }, minutes_left: 240, booking_url: "https://calendly.com/test-guide" }],
      meetings_held: 1,
      latest_meetings: [{ kind: "session", session_id: held.id, minutes: 60 }],
    });
    expect(JSON.stringify(home)).not.toMatch(/987654|private words/);
  });

  it("offers no address of a mentor who has left", async () => {
    const { m, s } = await world();
    const user = await userOf(s);
    expect((await answer(user, "get_student_home")).time).toMatchObject([{ mentor_email: m.email }]);
    await prisma.user.update({ where: { id: m.id }, data: { status: "ARCHIVED" } });
    const [row] = (await answer(user, "get_student_home")).time as Row[];
    expect(row).toMatchObject({ mentor_email: null, mentor_has_left: expect.stringContaining("another mentor") });
  });

  it("finds a finished task again, so a slip can be taken back, and reads on past a page", async () => {
    const { p, m, s } = await world();
    const user = await userOf(s);
    const tasks = [];
    for (let n = 0; n < 3; n++) tasks.push(await studentTask({ studentId: s.id, mentorId: m.id, programId: p.id }));
    const item = await assignment({ studentId: s.id, mentorId: m.id, programId: p.id, purpose: "Old essay" });
    await prisma.assignment.update({ where: { id: item.id }, data: { progress: "DONE", note: "STAFF-NOTE" } });
    const first = await answer(user, "get_student_home", { limit: 2 });
    const rest = await answer(user, "get_student_home", { limit: 2, offset: first.next_offset });
    expect([...(first.open_tasks as Row[]), ...(rest.open_tasks as Row[])].map((t) => t.task_id).sort()).toEqual(tasks.map((t) => t.id).sort());
    expect(rest.next_offset).toBeNull();

    await answer(user, "set_task_progress", { task_id: tasks[0].id, progress: "done" });
    const finished = await answer(user, "get_student_home", { finished: true });
    expect(finished).toMatchObject({
      finished_tasks: [{ task_id: tasks[0].id, completed_at: expect.any(String) }],
      finished_agenda: [{ plan_item_id: item.id, purpose: "Old essay", mentor: m.name }],
      open_tasks_total: 2,
    });
    expect(JSON.stringify(finished)).not.toContain("STAFF-NOTE");
    await answer(user, "set_task_progress", { task_id: (finished.finished_tasks as Row[])[0].task_id, progress: "not_done" });
    expect(await answer(user, "get_student_home")).toMatchObject({ open_tasks_total: 3, tasks_done: 0 });
  });

  it("asks a student who hasn't finished signing up to do that", async () => {
    const s = await student();
    expect(wordsOf(await callTool(await userOf(s), "get_student_home"))).toContain("complete_onboarding");
  });
});

describe("calls to confirm, and hiding a row", () => {
  const configure = () => {
    vi.stubEnv("GOOGLE_CONNECT_CLIENT_ID", "client");
    vi.stubEnv("GOOGLE_CONNECT_CLIENT_SECRET", "secret");
    vi.stubEnv("GOOGLE_TOKEN_KEY", randomBytes(32).toString("base64"));
  };

  it("lists one's own calls with what log_session needs, and hides and shows one", async () => {
    const { p, m, s } = await world();
    expect(await offered(m, "list_calls_to_confirm")).toBe(false);
    configure();
    const draft = await prisma.meetDraft.create({
      data: { mentorId: m.id, studentId: s.id, programId: p.id, eventId: "event", startsAt: inDays(-1), date: inDays(-1), minutes: 45 },
    });
    const calls = async () => (await answer(m, "list_calls_to_confirm")).calls as Row[];
    expect(await calls()).toMatchObject([{ call_id: draft.id, student: "Test Learner", student_id: s.id, program: { id: p.id }, minutes: 45 }]);
    expect((await answer(await mentor(), "list_calls_to_confirm")).calls).toEqual([]);

    const row = { type: "MEETING_TO_LOG", subject_id: draft.id };
    await answer(m, "set_to_do_hidden", { ...row, hidden: true });
    expect(await calls()).toEqual([]);
    await answer(m, "set_to_do_hidden", { ...row, hidden: false });
    expect(await calls()).toHaveLength(1);
    expect((await callTool(m, "set_to_do_hidden", { ...row, hidden: false })).isError).toBe(true);
  });

  it("hides nothing that isn't on the person's list, nor a row that stands for several", async () => {
    const { p, a, m } = await world();
    for (const args of [{ type: "MADE_UP" }, { type: "MEETING_TO_LOG", subject_id: "none" }]) {
      expect((await callTool(m, "set_to_do_hidden", { ...args, hidden: true })).isError).toBe(true);
    }
    for (let n = 0; n < 12; n++) await student({ programId: p.id, name: `Waiting Person ${n}`, status: "PENDING" });
    const several = ((await answer(a, "get_admin_home")).to_do as ToDo[]).find((row) => row.count && !row.subject)!;
    expect(several).toBeDefined();
    expect(wordsOf(await callTool(a, "set_to_do_hidden", { type: several.type, hidden: true }))).toContain("stands for several");
    expect(await prisma.statusDismissal.count()).toBe(0);
  });

  it("is not a student's", async () => {
    const { s } = await world();
    expect(await offered(await userOf(s), "set_to_do_hidden")).toBe(false);
  });
});

describe("search_people", () => {
  it("finds within one's reach, with the ids the other tools take", async () => {
    const { a, m, s } = await world();
    const other = await program("Elsewhere");
    await student({ programId: other.id, name: "Test Learner Elsewhere" });
    expect(await answer(a, "search_people", { query: "test" })).toMatchObject({
      students: [{ student_id: s.id, user_id: s.userId, name: "Test Learner" }],
      mentors: [{ mentor_id: m.id }],
    });
    expect(await answer(m, "search_people", { query: "learner" })).toMatchObject({ students: [{ student_id: s.id }], mentors: [] });
    expect(await offered(await userOf(s), "search_people")).toBe(false);
  });

  it.each(["ADMIN", "LEADER", "SALES"])("finds people for a staff sign-up given %s access, whose status stays UNASSIGNED", async (role) => {
    const { p, s } = await world();
    const other = await program("Elsewhere");
    await student({ programId: other.id, name: "Test Learner Elsewhere" });
    const joined = await mentor("Test Joiner");
    await prisma.user.update({ where: { id: joined.id }, data: { status: "UNASSIGNED" } });
    await grant({ userId: joined.id, programId: p.id, role });
    const found = await answer(await prisma.user.findUniqueOrThrow({ where: { id: joined.id } }), "search_people", { query: "learner" });
    expect(found.students).toMatchObject([{ student_id: s.id }]);
  });

  it("finds nobody for a mentor in no program", async () => {
    const { m } = await world();
    const waiting = await prisma.user.update({ where: { id: m.id }, data: { status: "UNASSIGNED" } });
    expect((await answer(waiting, "search_people", { query: "learner" })).students).toEqual([]);
  });
});

describe("what's new", () => {
  it("comes a page of days at a time, and is read only when marked", async () => {
    const m = await mentor();
    const first = await answer(m, "get_changelog", { limit: 2 });
    expect(first.days).toHaveLength(2);
    expect(first.next_offset).toBe(2);
    expect(first.past_seven_days).toHaveProperty("fixed");
    expect((await answer(await userOf(await student()), "get_changelog")).past_seven_days).not.toHaveProperty("fixed");

    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.id } })).changelogSeenAt).toEqual(m.changelogSeenAt);
    await answer(m, "mark_changelog_seen");
    expect((await answer(m, "get_my_account")).unread_whats_new).toBe(false);
  });
});
