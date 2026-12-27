import { beforeEach, describe, expect, it, vi } from "vitest";

import { toDateInputValue } from "@/lib/format";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import {
  admin,
  allocation,
  assignment,
  cohort,
  enroll,
  grant,
  level,
  mentor,
  pairing,
  platformAdmin,
  program,
  session,
  student,
  studentTask,
} from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";
import type { User } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
// Welcome emails are queued with `after()`, which needs a request.
const welcomed = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock("@/lib/email/welcome", async (original) => ({
  ...(await original<typeof import("@/lib/email/welcome")>()),
  sendWelcomeEmails: (mails: { to: string }[]) => {
    welcomed.to.push(...mails.map((m) => m.to));
  },
}));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
  welcomed.to = [];
});

const NOTHING = "nothing with that id";
const NO_ONE = "no-such-student";

/** A program with its admin, a Leader who only reads it, a mentor who works in it, and a student. Beside it, another program with its own admin. */
async function school() {
  const [mine, other] = [await program("Mine"), await program("Other")];
  const [boss, leader, stranger] = [await admin("Boss"), await mentor("Leader"), await admin("Stranger")];
  await grant({ userId: boss.id, programId: mine.id });
  await grant({ userId: leader.id, programId: mine.id, role: "LEADER" });
  await grant({ userId: stranger.id, programId: other.id });
  const teacher = await mentor("Teacher");
  await pairing({ mentorId: teacher.id, programId: mine.id });
  const outsider = await mentor("Outsider");
  await pairing({ mentorId: outsider.id, programId: other.id });
  const kid = await student({ programId: mine.id, name: "Test Kid" });
  return { mine, other, boss, leader, stranger, teacher, outsider, kid };
}

const asUser = (profile: { userId: string }) => prisma.user.findUniqueOrThrow({ where: { id: profile.userId } });

/** The answer for a student who isn't there, and the same one for each of `people` about one who is. */
async function sameWords(tool: string, people: User[], arg: string, real: string, rest: object = {}) {
  for (const person of people) {
    const theirs = await callTool(person, tool, { [arg]: real, ...rest });
    const none = await callTool(person, tool, { [arg]: NO_ONE, ...rest });
    expect(theirs.isError, `${tool} for ${person.name}`).toBe(true);
    expect(wordsOf(theirs)).toBe(wordsOf(none));
    expect(wordsOf(theirs)).toContain(NOTHING);
  }
}

describe("list_students", () => {
  it("shows staff their programs' students and hours, and nothing of the others", async () => {
    const { mine, other, boss, kid, teacher } = await school();
    await student({ programId: other.id, name: "Not Yours" });
    await enroll({ studentId: kid.id, programId: other.id });
    await allocation({ studentId: kid.id, programId: mine.id, mentorId: teacher.id, minutes: 120, amountPaid: 777 });
    await allocation({ studentId: kid.id, programId: other.id, mentorId: teacher.id, minutes: 600 });

    const answer = await callTool(boss, "list_students");
    expect(answer.structuredContent).toMatchObject({
      total: 1,
      next_page: null,
      students: [{ student_id: kid.id, name: "Test Kid", minutes_remaining: 120, programs: [{ name: "Mine" }] }],
      programs: [{ id: mine.id, name: "Mine" }],
    });
    expect(wordsOf(answer)).not.toMatch(/Not Yours|Other|777/);
  });

  it("shows a mentor everyone in their programs, and nobody who was archived", async () => {
    const { mine, teacher, kid } = await school();
    const gone = await student({ programId: mine.id, name: "Gone Kid", status: "ARCHIVED" });
    const listed = async (args = {}) => (await callTool(teacher, "list_students", args)).structuredContent!.students as { student_id: string }[];
    expect((await listed()).map((s) => s.student_id)).toEqual([kid.id]);
    expect(await listed({ status: "archived" })).toEqual([]);
    const archived = (await callTool(await platformAdmin(), "list_students", { status: "archived" })).structuredContent!;
    expect((archived.students as { student_id: string }[]).map((s) => s.student_id)).toEqual([gone.id]);
  });

  it("pages, sorts by a figure over every page, and refuses a program that isn't theirs", async () => {
    const { mine, other, boss, kid } = await school();
    for (let i = 0; i < 25; i++) await student({ programId: mine.id, name: `Kid ${String(i).padStart(2, "0")}` });
    await allocation({ studentId: kid.id, programId: mine.id, minutes: 500 });
    const first = (await callTool(boss, "list_students")).structuredContent!;
    expect(first).toMatchObject({ total: 26, next_page: 2 });
    // By name "Test Kid" is on the second page; most hours first puts them on the first.
    const most = (await callTool(boss, "list_students", { sort: "remaining", direction: "desc" })).structuredContent!;
    expect((most.students as { student_id: string }[])[0].student_id).toBe(kid.id);
    const refusal = wordsOf(await callTool(boss, "list_students", { program_id: other.id }));
    expect(refusal).toContain(NOTHING);
    expect(wordsOf(await callTool(boss, "list_students", { program_id: "none" }))).toBe(refusal);
  });

  it("narrows only by what staff can see of a student who is in two programs", async () => {
    const { mine, other, boss, leader, kid, teacher, outsider } = await school();
    const [here, there] = [await level({ programId: mine.id, name: "Here" }), await level({ programId: other.id, name: "There" })];
    const [now, later] = [await cohort({ programId: mine.id, levelId: here.id }), await cohort({ programId: other.id, levelId: there.id })];
    await prisma.studentEnrollment.updateMany({ where: { studentId: kid.id }, data: { levelId: here.id, cohortId: now.id } });
    await enroll({ studentId: kid.id, programId: other.id, levelId: there.id, cohortId: later.id });
    await allocation({ studentId: kid.id, programId: mine.id, mentorId: teacher.id, minutes: 60 });
    await allocation({ studentId: kid.id, programId: other.id, mentorId: outsider.id, minutes: 60 });
    await session({ studentId: kid.id, programId: other.id, mentorId: outsider.id, minutes: 30 });
    await assignment({ studentId: kid.id, programId: other.id, mentorId: outsider.id });

    for (const person of [boss, leader]) {
      const ask = (args: object) => callTool(person, "list_students", args);
      for (const args of [{ mentor_id: teacher.id }, { level_id: here.id }, { cohort_id: now.id }]) {
        expect((await ask(args)).structuredContent, JSON.stringify(args)).toMatchObject({ total: 1, students: [{ student_id: kid.id }] });
      }
      // The other program's answer as an id nobody has does.
      expect((await ask({ mentor_id: outsider.id })).structuredContent).toEqual((await ask({ mentor_id: NO_ONE })).structuredContent);
      expect(wordsOf(await ask({ level_id: there.id }))).toBe(wordsOf(await ask({ level_id: NO_ONE })));
      expect(wordsOf(await ask({ cohort_id: later.id }))).toBe(wordsOf(await ask({ cohort_id: NO_ONE })));
    }
    const all = await platformAdmin();
    for (const args of [{ mentor_id: outsider.id }, { level_id: there.id }, { cohort_id: later.id }]) {
      expect((await callTool(all, "list_students", args)).structuredContent, JSON.stringify(args)).toMatchObject({ total: 1 });
    }
    // Somebody who runs one program and mentors in the other still finds their own students.
    await grant({ userId: outsider.id, programId: mine.id });
    expect((await callTool(outsider, "list_students", { mentor_id: "me" })).structuredContent).toMatchObject({ total: 1 });
  });

  it("says which students a mentor only shares time with", async () => {
    const { mine, boss, kid, teacher } = await school();
    const banked = await student({ programId: mine.id, name: "Bank Kid" });
    await allocation({ studentId: kid.id, programId: mine.id, mentorId: teacher.id, minutes: 60 });
    await prisma.hourAllocation.create({
      data: { studentId: banked.id, programId: mine.id, minutes: 600, isBank: true, deadline: new Date(Date.now() + 30 * 86_400_000) },
    });
    // A mentor's own list never had the shared ones in it.
    for (const [who, mentor_id, answer] of [
      [boss, teacher.id, { [kid.id]: false, [banked.id]: true }],
      [teacher, "me", { [kid.id]: false }],
    ] as const) {
      const { students } = (await callTool(who, "list_students", { mentor_id })).structuredContent as { students: { student_id: string; only_shared_time: boolean }[] };
      expect(Object.fromEntries(students.map((s) => [s.student_id, s.only_shared_time]))).toEqual(answer);
    }
    const { students } = (await callTool(boss, "list_students")).structuredContent as { students: object[] };
    expect(students[0]).not.toHaveProperty("only_shared_time");
  });

  it("keeps a mentor with limited access to the students linked to them, in every tool that names one", async () => {
    const { mine, kid, teacher } = await school();
    const linked = await student({ programId: mine.id, name: "Linked Kid" });
    await allocation({ studentId: linked.id, programId: mine.id, mentorId: teacher.id, minutes: 60 });
    const seen = async (tool: string, args: object = {}) => JSON.stringify((await callTool(teacher, tool, args)).structuredContent ?? {});
    const lists: [string, object][] = [["list_students", {}], ["search_people", { query: "Kid" }], ["get_log_options", {}]];
    // With general access everybody in the program is theirs to open.
    for (const [tool, args] of lists) expect(await seen(tool, args), tool).toContain(kid.id);

    await prisma.user.update({ where: { id: teacher.id }, data: { mentorAccess: "LIMITED" } });
    for (const [tool, args] of lists) {
      const words = await seen(tool, args);
      expect(words, tool).toContain(linked.id);
      expect(words, tool).not.toContain(kid.id);
    }
    const calls: [string, object][] = [
      ["get_student", {}],
      ["get_student_work", {}],
      ["get_student_application", {}],
      ["set_student_task", { program_id: mine.id, title: "Essay", due: "2099-01-10" }],
      ["log_session", { program_id: mine.id, day: toDateInputValue(new Date()), minutes: 30 }],
    ];
    for (const [tool, args] of calls) {
      const theirs = await callTool(teacher, tool, { student_id: kid.id, ...args });
      expect(theirs.isError, tool).toBe(true);
      expect(wordsOf(theirs), tool).not.toContain("Test Kid");
      // In the words for a student who isn't there, so it was the student that was refused and not the arguments.
      expect(wordsOf(theirs), tool).toBe(wordsOf(await callTool(teacher, tool, { student_id: NO_ONE, ...args })));
    }
    expect(await prisma.session.count({ where: { studentId: kid.id } })).toBe(0);
    expect(await prisma.studentTask.count({ where: { studentId: kid.id } })).toBe(0);
    expect(JSON.parse(await seen("get_student_work", { student_id: linked.id })).may_set_tasks_in).toEqual([{ id: mine.id, name: mine.name }]);
    expect((await callTool(teacher, "log_session", { ...calls[4][1], student_id: linked.id })).isError).toBeUndefined();
  });

  it("is not a student's", async () => {
    const { kid } = await school();
    expect((await callTool(await asUser(kid), "list_students")).isError).toBe(true);
  });
});

describe("get_student", () => {
  it("gives staff their half, with what may be done, and a mentor the record without money", async () => {
    const { mine, other, boss, leader, teacher, kid } = await school();
    await prisma.program.update({ where: { id: mine.id }, data: { tracksPayment: true } });
    await enroll({ studentId: kid.id, programId: other.id });
    await allocation({ studentId: kid.id, programId: mine.id, mentorId: teacher.id, minutes: 120, amountPaid: 777 });
    const enrollment = await prisma.studentEnrollment.findFirstOrThrow({ where: { studentId: kid.id, programId: mine.id } });

    const staff = await callTool(boss, "get_student", { student_id: kid.id });
    expect(staff.structuredContent).toMatchObject({
      name: "Test Kid",
      archived: false,
      programs: [{ id: mine.id, enrollment_id: enrollment.id }],
      hours: { minutes_granted: 120, amount_paid_usd: 777 },
      hours_by_mentor: [{ held_by: "mentor", mentor: { id: teacher.id }, minutes_granted: 120, amount_paid_usd: 777, can: { correct: true } }],
      can: { grant_hours: true, change_details_and_programs: true },
    });
    expect(wordsOf(staff)).not.toContain(`"name":"Other","level"`);

    const read = (await callTool(leader, "get_student", { student_id: kid.id })).structuredContent!;
    expect(read.can).toMatchObject({ grant_hours: false, change_details_and_programs: false, approve_or_reject: false });

    const taught = await callTool(teacher, "get_student", { student_id: kid.id });
    expect(taught.structuredContent).toMatchObject({ seen_as: "mentor", hours: { minutes_granted: 120 } });
    expect(wordsOf(taught)).not.toMatch(/777|amount_paid|enrollment_id/);
  });

  it("says the same of somebody else's student as of none, and says nothing to a student", async () => {
    const { stranger, outsider, kid } = await school();
    await sameWords("get_student", [stranger, outsider], "student_id", kid.id);
    const self = await callTool(await asUser(kid), "get_student", { student_id: kid.id });
    expect(self.isError).toBe(true);
  });

  it("says when they are archived, and offers no hours", async () => {
    const { mine, boss } = await school();
    const gone = await student({ programId: mine.id, status: "ARCHIVED" });
    expect((await callTool(boss, "get_student", { student_id: gone.id })).structuredContent).toMatchObject({
      archived: true,
      can: { grant_hours: false, log_a_session: false },
    });
  });
});

describe("get_student_work", () => {
  it("lists tasks and plan items, or one of the two, for whoever may open the student", async () => {
    const { mine, boss, teacher, stranger, outsider, kid } = await school();
    const task = await studentTask({ studentId: kid.id, mentorId: teacher.id, programId: mine.id, title: "Read a book" });
    const item = await assignment({ studentId: kid.id, mentorId: teacher.id, programId: mine.id, purpose: "Essay", minuteLimit: 90 });
    const all = (await callTool(boss, "get_student_work", { student_id: kid.id })).structuredContent!;
    expect(all).toMatchObject({
      tasks: { total: 1, items: [{ id: task.id, title: "Read a book" }] },
      plan_items: { total: 1, items: [{ id: item.id, purpose: "Essay", minutes_planned: 90, minutes_logged: 0 }] },
    });
    const only = (await callTool(teacher, "get_student_work", { student_id: kid.id, only: "tasks" })).structuredContent!;
    expect(only.plan_items).toBeUndefined();
    await sameWords("get_student_work", [stranger, outsider], "student_id", kid.id);
  });
});

describe("get_student_change_log", () => {
  it("tells staff what changed in their own programs, and mentors nothing", async () => {
    const { mine, other, boss, stranger, teacher, kid } = await school();
    await enroll({ studentId: kid.id, programId: other.id });
    const change = (programId: string, newMinutes: number) =>
      prisma.hourAllotmentChange.create({ data: { studentId: kid.id, programId, mentorId: teacher.id, changedById: boss.id, oldMinutes: 0, newMinutes } });
    await change(mine.id, 60);
    await change(other.id, 999);
    await callTool(boss, "set_student_name", { student_id: kid.id, name: "Newer Kid" });

    const log = (await callTool(boss, "get_student_change_log", { student_id: kid.id })).structuredContent!;
    expect(log.total).toBe(2);
    expect(log.changes).toEqual([
      expect.objectContaining({ what: "NAME", by: "Boss", before: "Test Kid", after: "Newer Kid" }),
      expect.objectContaining({ what: "HOURS", program: "Mine", held_by: "Teacher", before: "0", after: "60" }),
    ]);
    expect((await callTool(boss, "get_student_change_log", { student_id: kid.id, about: "time" })).structuredContent!.total).toBe(1);
    expect((await callTool(teacher, "get_student_change_log", { student_id: kid.id })).isError).toBe(true);
    const third = await admin("Third");
    await grant({ userId: third.id, programId: (await program("Third")).id });
    await sameWords("get_student_change_log", [third], "student_id", kid.id);
    expect((await callTool(stranger, "get_student_change_log", { student_id: kid.id })).structuredContent!.total).toBe(2);
  });
});

describe("list_student_interviews", () => {
  it("is for a mentor who has worked with them, not for one who shares a program or an admin", async () => {
    const { mine, boss, teacher, kid } = await school();
    const partner = await student({ programId: mine.id, name: "Partner Kid" });
    const slot = await prisma.interviewSlot.create({ data: { userId: kid.userId, startsAt: new Date(Date.now() - 86_400_000), minutes: 30 } });
    const interview = await prisma.peerInterview.create({
      data: { slotId: slot.id, hostId: kid.userId, guestId: partner.userId, template: "general", hostNotes: "My own notes", guestNotes: "Partner private notes" },
    });
    await prisma.interviewFeedback.create({ data: { interviewId: interview.id, fromId: partner.userId, summary: "Unsent draft" } });

    await sameWords("list_student_interviews", [teacher], "student_id", kid.id);
    expect((await callTool(boss, "list_student_interviews", { student_id: kid.id })).isError).toBe(true);

    await session({ studentId: kid.id, mentorId: teacher.id, programId: mine.id, minutes: 30 });
    const list = await callTool(teacher, "list_student_interviews", { student_id: kid.id });
    expect(list.structuredContent).toMatchObject({ total: 1, interviews: [{ id: interview.id, partner: "Partner Kid" }] });
    expect(wordsOf(list)).not.toContain("My own notes");
    const full = await callTool(teacher, "list_student_interviews", { student_id: kid.id, interview_id: interview.id });
    expect(full.structuredContent).toMatchObject({ interview: { student_notes: "My own notes", feedback_received: null } });
    expect(wordsOf(full)).not.toMatch(/Partner private notes|Unsent draft/);
  });
});

describe("get_grant_options", () => {
  it("offers what this person may grant, and refuses one who only reads", async () => {
    const { mine, other, boss, leader, stranger, teacher, outsider, kid } = await school();
    await enroll({ studentId: kid.id, programId: other.id });
    const options = await callTool(boss, "get_grant_options", { student_id: kid.id });
    expect(options.structuredContent).toMatchObject({
      programs: [{ id: mine.id, asks_what_was_paid: false, hour_bank: null }],
      mentors: [{ id: teacher.id, program_ids: [mine.id] }],
    });
    expect(wordsOf(options)).not.toContain(outsider.id);
    // Somebody who may see the student is told why, not that there is no such student.
    await grant({ userId: leader.id, programId: other.id, role: "LEADER" });
    expect((await callTool(leader, "get_grant_options", { student_id: kid.id })).isError).toBe(true);
    const third = await student({ programId: mine.id });
    await sameWords("get_grant_options", [stranger], "student_id", third.id);
  });
});

describe("parse_student_list", () => {
  it("reads a pasted list and saves nothing", async () => {
    const { boss, teacher } = await school();
    const text = "Email\tFirst name\tLast name\na@test.invalid\tAnn\tBell\nb@test.invalid\tBob\t";
    const users = await prisma.user.count();
    expect((await callTool(boss, "parse_student_list", { text })).structuredContent).toMatchObject({
      total: 2,
      people: [
        { email: "a@test.invalid", first_name: "Ann", last_name: "Bell", folder_url: "" },
        { email: "b@test.invalid", first_name: "Bob", last_name: "" },
      ],
    });
    expect(await prisma.user.count()).toBe(users);
    expect((await callTool(teacher, "parse_student_list", { text })).isError).toBe(true);
  });
});

describe("add_students", () => {
  const people = [
    { email: "new.one@test.invalid", first_name: "New", last_name: "One" },
    { email: "not an address", first_name: "Bad", last_name: "Row" },
    { email: "new.two@test.invalid", first_name: "New", last_name: "Two", folder_url: "https://example.com/two" },
  ];

  it("adds the good rows, names the others, keeps each folder with its student, and emails", async () => {
    const { mine, boss } = await school();
    const answer = await callTool(boss, "add_students", { program_id: mine.id, people });
    expect(answer.isError).toBeFalsy();
    expect(wordsOf(answer)).toContain("not an address");
    expect(welcomed.to.sort()).toEqual(["new.one@test.invalid", "new.two@test.invalid"]);
    const two = await prisma.user.findUniqueOrThrow({ where: { email: "new.two@test.invalid" }, include: { studentProfile: true } });
    expect(two).toMatchObject({ name: "New Two", studentProfile: { folderUrl: "https://example.com/two" } });
    const one = await prisma.user.findUniqueOrThrow({ where: { email: "new.one@test.invalid" }, include: { studentProfile: true } });
    expect(one.studentProfile!.folderUrl).toBeNull();
  });

  it("asks for a level by its argument, and refuses a program that isn't theirs like one that isn't there", async () => {
    const { mine, other, boss, leader } = await school();
    await level({ programId: mine.id, name: "Beginner" });
    expect(wordsOf(await callTool(boss, "add_students", { program_id: mine.id, people }))).toMatch(/^level_id: /);
    await sameWords("add_students", [boss], "program_id", other.id, { people });
    await sameWords("add_students", [await platformAdmin()], "program_id", "neither", { people });
    expect((await callTool(leader, "add_students", { program_id: mine.id, people })).isError).toBe(true);
    expect(welcomed.to).toEqual([]);
  });
});

describe("add_class_groups", () => {
  it("adds groups to a program with class hours, and only there", async () => {
    const { mine, boss } = await school();
    const groups = [{ name: "Group A" }, { name: "Group B", folder_url: "https://example.com/b" }];
    expect(wordsOf(await callTool(boss, "add_class_groups", { program_id: mine.id, groups }))).toContain("Use add_students");
    await prisma.program.update({ where: { id: mine.id }, data: { classHours: true } });
    expect(wordsOf(await callTool(boss, "add_class_groups", { program_id: mine.id, groups }))).toContain("2 groups added");
    const b = await prisma.studentProfile.findFirstOrThrow({ where: { user: { name: "Group B" } } });
    expect(b.folderUrl).toBe("https://example.com/b");
    expect(welcomed.to).toEqual([]);
    const people = [{ email: "x@test.invalid", first_name: "A", last_name: "B" }];
    expect(wordsOf(await callTool(boss, "add_students", { program_id: mine.id, people }))).toContain("Use add_class_groups");
  });
});

describe("approving and rejecting", () => {
  it("lets a sign-up in with the usual hours, named before and after", async () => {
    const { mine, boss, leader, stranger } = await school();
    await prisma.program.update({ where: { id: mine.id }, data: { standardMinutes: 600, standardDays: 90 } });
    const waiting = await student({ programId: mine.id, name: "Waiting Kid", status: "PENDING" });
    await sameWords("approve_student", [stranger], "student_id", waiting.id);
    expect((await callTool(leader, "approve_student", { student_id: waiting.id })).isError).toBe(true);
    const [answer, twin] = await Promise.all([1, 2].map(() => callTool(boss, "approve_student", { student_id: waiting.id })));
    // Sent twice at once it is still one approval, and one welcome.
    expect(wordsOf(twin)).toContain("approved already. Nothing was changed.");
    const left = await student({ programId: mine.id, name: "Gone Kid", status: "ARCHIVED" });
    const gone = await callTool(boss, "approve_student", { student_id: left.id });
    expect([gone.isError, wordsOf(gone)]).toEqual([true, expect.stringContaining("Gone Kid is archived")]);
    expect(answer.structuredContent).toMatchObject({ hours: [{ held_by: "unassigned", minutes_before: 0, minutes_after: 600 }] });
    expect((await asUser(waiting)).status).toBe("ACTIVE");
    expect(welcomed.to).toHaveLength(1);
  });

  it("rejects only somebody who is waiting", async () => {
    const { mine, boss, stranger, kid } = await school();
    const waiting = await student({ programId: mine.id, status: "PENDING" });
    await sameWords("reject_student", [stranger], "student_id", waiting.id);
    expect((await callTool(boss, "reject_student", { student_id: kid.id })).isError).toBe(true);
    expect((await callTool(boss, "reject_student", { student_id: waiting.id })).isError).toBeFalsy();
    expect(await prisma.user.count({ where: { id: waiting.userId } })).toBe(0);
    expect(await prisma.user.count({ where: { id: kid.userId } })).toBe(1);
  });
});

describe("deleting and archiving", () => {
  it("deletes one added by mistake, and says so though the action redirects", async () => {
    const { boss, stranger, leader, kid } = await school();
    await sameWords("delete_student", [stranger], "student_id", kid.id);
    expect((await callTool(leader, "delete_student", { student_id: kid.id })).isError).toBe(true);
    const answer = await callTool(boss, "delete_student", { student_id: kid.id });
    expect(answer.isError).toBeFalsy();
    expect(wordsOf(answer)).toContain("Test Kid");
    expect(await prisma.studentProfile.count({ where: { id: kid.id } })).toBe(0);
  });

  it("keeps a student with a session, or with a program the person doesn't run", async () => {
    const { mine, other, boss, teacher, kid } = await school();
    await session({ studentId: kid.id, mentorId: teacher.id, programId: mine.id, minutes: 30 });
    const both = await student({ programId: mine.id });
    await enroll({ studentId: both.id, programId: other.id });
    for (const one of [kid, both]) {
      expect((await callTool(boss, "delete_student", { student_id: one.id })).isError).toBe(true);
      expect(await prisma.studentProfile.count({ where: { id: one.id } })).toBe(1);
    }
    expect((await callTool(boss, "set_student_archived", { student_id: both.id, archived: true })).isError).toBe(true);
    expect((await asUser(both)).status).toBe("ACTIVE");
  });

  it("archives and brings back", async () => {
    const { boss, stranger, teacher, kid } = await school();
    await sameWords("set_student_archived", [stranger], "student_id", kid.id, { archived: true });
    expect((await callTool(teacher, "set_student_archived", { student_id: kid.id, archived: true })).isError).toBe(true);
    await callTool(boss, "set_student_archived", { student_id: kid.id, archived: true });
    expect((await asUser(kid)).status).toBe("ARCHIVED");
    await callTool(boss, "set_student_archived", { student_id: kid.id, archived: false });
    expect((await asUser(kid)).status).toBe("ACTIVE");
  });
});

describe("details", () => {
  it("lets a mentor who works with them correct the name, and nothing else", async () => {
    const { teacher, outsider, leader, kid } = await school();
    const renamed = await callTool(teacher, "set_student_name", { student_id: kid.id, name: "Right Name" });
    expect(wordsOf(renamed)).toMatch(/Right Name[\s\S]*Before: Test Kid/);
    await sameWords("set_student_name", [outsider], "student_id", kid.id, { name: "Wrong Name" });
    expect(wordsOf(await callTool(leader, "set_student_name", { student_id: kid.id, name: "Wrong Name" }))).toContain("doesn't let you change");
    expect((await callTool(teacher, "update_student_contact", { student_id: kid.id, telegram: "someone_new" })).isError).toBe(true);
    expect((await callTool(teacher, "set_student_email", { student_id: kid.id, email: "x@test.invalid" })).isError).toBe(true);
    expect((await asUser(kid)).name).toBe("Right Name");
  });

  it("changes the sign-in address, which ends the AI connections made with the old one", async () => {
    const { boss, stranger, kid } = await school();
    await callTool(await asUser(kid), "get_me");
    await sameWords("set_student_email", [stranger], "student_id", kid.id, { email: "next@test.invalid" });
    expect(await prisma.mcpGrant.count({ where: { userId: kid.userId, revokedAt: null } })).toBe(1);
    const { email: old } = await asUser(kid);
    expect(wordsOf(await callTool(boss, "set_student_email", { student_id: kid.id, email: "Next@test.invalid" }))).toContain(`Before: ${old}.`);
    expect((await asUser(kid)).email).toBe("next@test.invalid");
    expect(await prisma.mcpGrant.count({ where: { userId: kid.userId, revokedAt: null } })).toBe(0);
  });

  it("keeps the contact detail that was not mentioned, and clears only what is null", async () => {
    const { boss, kid } = await school();
    const now = async () => {
      const { telegramUsername, folderUrl } = await prisma.studentProfile.findUniqueOrThrow({ where: { id: kid.id } });
      return [telegramUsername, folderUrl];
    };
    const ask = (args: object) => callTool(boss, "update_student_contact", { student_id: kid.id, ...args });
    await ask({ telegram: "@test_kid", folder_url: "https://example.com/kid" });
    expect(await now()).toEqual(["test_kid", "https://example.com/kid"]);
    expect(wordsOf(await ask({ telegram: "other_kid" }))).toContain("Telegram: test_kid before, other_kid now.");
    expect(await now()).toEqual(["other_kid", "https://example.com/kid"]);
    // Saved in part, and said so.
    const half = await ask({ telegram: "third_kid", folder_url: "not a link" });
    expect(half.isError).toBeUndefined();
    expect(wordsOf(half)).toMatch(/Telegram saved.*folder link was not saved/);
    expect(await now()).toEqual(["third_kid", "https://example.com/kid"]);
    await ask({ folder_url: null });
    expect(await now()).toEqual(["third_kid", null]);
    expect((await ask({})).isError).toBe(true);
  });
});

describe("programs", () => {
  const enrollmentIn = (studentId: string, programId: string) => prisma.studentEnrollment.findFirstOrThrow({ where: { studentId, programId } });

  it("adds a program the person runs to a student they can open", async () => {
    const { mine, other, boss, stranger, kid } = await school();
    const next = await prisma.program.create({ data: { name: "Next", standardMinutes: 300, standardDays: 30 } });
    await grant({ userId: boss.id, programId: next.id });
    await sameWords("enroll_student", [stranger], "student_id", kid.id, { program_id: other.id });
    await sameWords("enroll_student", [boss], "program_id", other.id, { student_id: kid.id });
    const answer = await callTool(boss, "enroll_student", { student_id: kid.id, program_id: next.id });
    expect(answer.structuredContent).toMatchObject({ hours: [{ program: { name: "Next" }, minutes_before: 0, minutes_after: 300 }] });
    expect(await prisma.studentEnrollment.count({ where: { studentId: kid.id, programId: { in: [mine.id, next.id] } } })).toBe(2);
  });

  it("moves unused hours with the student, and names them on both sides", async () => {
    const { mine, other, boss, stranger, teacher, kid } = await school();
    const next = await program("Next");
    await allocation({ studentId: kid.id, programId: mine.id, mentorId: teacher.id, minutes: 120 });
    const { id } = await enrollmentIn(kid.id, mine.id);
    await sameWords("move_student", [stranger], "enrollment_id", id, { program_id: other.id });
    // The target is asked too: one program can't push a student into another's.
    await sameWords("move_student", [boss], "program_id", next.id, { enrollment_id: id });
    await grant({ userId: boss.id, programId: next.id });
    const answer = await callTool(boss, "move_student", { enrollment_id: id, program_id: next.id });
    expect(answer.structuredContent!.hours).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ program: { id: mine.id, name: "Mine" }, minutes_before: 120, minutes_after: 0 }),
        expect.objectContaining({ program: { id: next.id, name: "Next" }, minutes_before: 0, minutes_after: 120 }),
      ])
    );
  });

  it("keeps the level when only the cohort inside it changes", async () => {
    const { mine, boss } = await school();
    const top = await level({ programId: mine.id, name: "Top" });
    const [a, b] = [await cohort({ programId: mine.id, levelId: top.id, name: "A" }), await cohort({ programId: mine.id, levelId: top.id, name: "B" })];
    const pupil = await student({ programId: mine.id, levelId: top.id, cohortId: a.id });
    const { id } = await enrollmentIn(pupil.id, mine.id);
    expect((await callTool(boss, "move_student", { enrollment_id: id, cohort_id: b.id })).isError).toBeFalsy();
    expect(await enrollmentIn(pupil.id, mine.id)).toMatchObject({ id, levelId: top.id, cohortId: b.id });
  });

  it("takes them off an untouched program, beside another the person can see", async () => {
    const { mine, other, boss, stranger, leader, kid } = await school();
    const next = await program("Next");
    await grant({ userId: boss.id, programId: next.id });
    await enroll({ studentId: kid.id, programId: other.id });
    const { id } = await enrollmentIn(kid.id, mine.id);
    // The other program is not the admin's to see, and the refusal does not name it.
    const alone = await callTool(boss, "unenroll_student", { enrollment_id: id });
    expect(alone.isError).toBe(true);
    expect(wordsOf(alone)).not.toContain("Other");
    await sameWords("unenroll_student", [stranger], "enrollment_id", id);
    expect((await callTool(leader, "unenroll_student", { enrollment_id: id })).isError).toBe(true);

    await enroll({ studentId: kid.id, programId: next.id });
    expect((await callTool(boss, "unenroll_student", { enrollment_id: id, allow_repeat: true })).isError).toBeFalsy();
    expect(await prisma.studentEnrollment.count({ where: { id } })).toBe(0);
  });
});
