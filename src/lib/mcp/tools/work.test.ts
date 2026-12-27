import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mail } from "@/lib/email/send";
import { NOT_FOUND } from "@/lib/mcp/define";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import {
  admin,
  allocation,
  assignment,
  enroll,
  grant,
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
const outbox = vi.hoisted(() => ({ mails: [] as Mail[] }));
vi.mock("@/lib/email/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/send")>()),
  queueEmails: (_tag: string, mails: Mail[]) => {
    outbox.mails.push(...mails);
  },
}));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
  outbox.mails.length = 0;
});

const NO_ID = "no-such-id";
const LATER = "2090-05-01";
const userOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const noticesTo = (userId: string) => prisma.notification.count({ where: { userId } });

/** One program with its admin, a read-only member of staff, two mentors and a student who has 10 hours with the first. */
let scenes = 0;
async function scene() {
  const p = await program(`Test Program ${++scenes}`);
  const lead = await admin("Test Lead");
  await grant({ userId: lead.id, programId: p.id });
  const reader = await admin("Test Reader");
  await grant({ userId: reader.id, programId: p.id, role: "SALES" });
  const [m, colleague] = [await mentor("Test Mentor A"), await mentor("Test Mentor B")];
  for (const x of [m, colleague]) await pairing({ mentorId: x.id, programId: p.id });
  const s = await student({ programId: p.id, name: "Test Student A" });
  await allocation({ studentId: s.id, mentorId: m.id, minutes: 600 });
  return { p, lead, reader, m, colleague, s, pupil: await userOf(s.userId) };
}

/** Refused, and in the words for an id nobody has. */
async function hiddenFrom(people: readonly User[], tool: string, field: string, value: string, rest: object = {}) {
  for (const who of people) {
    forgetHits();
    const theirs = await callTool(who, tool, { ...rest, [field]: value });
    expect(theirs.isError).toBe(true);
    expect(wordsOf(theirs)).toBe(wordsOf(await callTool(who, tool, { ...rest, [field]: NO_ID })));
  }
}

/**
 * Staff of one of a student's two programs, who also mentors them in the other.
 * Their page of the student shows the program they are staff of, and no other.
 */
describe("a row in a program that isn't the reader's, of a student who is", () => {
  it.each(["ADMIN", "LEADER", "SALES"] as const)("is as if it were not there, for %s", async (role) => {
    const { p, m, lead, s, colleague } = await scene();
    const other = await program(`Test Program ${++scenes}`);
    await enroll({ studentId: s.id, programId: other.id });
    const both = await prisma.user.update({ where: { id: (await admin("Test Both")).id }, data: { isMentor: true } });
    await grant({ userId: both.id, programId: other.id, role });
    await pairing({ mentorId: both.id, programId: p.id });
    const [item, task] = [await assignment({ studentId: s.id, mentorId: m.id, programId: p.id }), await studentTask({ studentId: s.id, mentorId: m.id, programId: p.id })];
    for (const [tool, rest] of [
      ["get_plan_item", {}],
      ["update_plan_item", { name: "Taken over" }],
      ["set_plan_item_progress", { progress: "done" }],
      ["delete_plan_item", {}],
    ] as const) await hiddenFrom([both], tool, "plan_item_id", item.id, rest);
    for (const [tool, rest] of [
      ["get_task", {}],
      ["update_student_task", { title: "Taken over" }],
      ["set_task_progress", { progress: "done" }],
      ["delete_student_task", {}],
    ] as const) await hiddenFrom([both], tool, "task_id", task.id, rest);
    // Their own row there is theirs, and a mentor who is nobody's staff reads all of it.
    const own = await studentTask({ studentId: s.id, mentorId: both.id, programId: p.id });
    expect((await callTool(both, "get_task", { task_id: own.id })).isError).toBeFalsy();
    for (const who of [colleague, lead]) {
      expect((await callTool(who, "get_task", { task_id: task.id })).isError).toBeFalsy();
      expect((await callTool(who, "get_plan_item", { plan_item_id: item.id })).isError).toBeFalsy();
    }
  });
});

describe("plan items", () => {
  async function planned() {
    const a = await scene();
    const item = await assignment({ studentId: a.s.id, mentorId: a.m.id, purpose: "Essay writing", minuteLimit: 120 });
    await prisma.assignment.update({ where: { id: item.id }, data: { note: "STAFF-NOTE", dueNote: "In May" } });
    return { ...a, item };
  }
  const stored = (id: string) => prisma.assignment.findUniqueOrThrow({ where: { id } });

  it("reads one, with the staff's note for staff alone and choices for an admin alone", async () => {
    const { item, m, lead, pupil, colleague } = await planned();
    const args = { plan_item_id: item.id };
    const forLead = (await callTool(lead, "get_plan_item", args)).structuredContent!;
    expect(forLead).toMatchObject({ name: "Essay writing", planned_minutes: 120, staff_note: "STAFF-NOTE" });
    expect(JSON.stringify(forLead.mentor_choices)).toContain(colleague.id);
    expect((await callTool(m, "get_plan_item", args)).structuredContent).not.toHaveProperty("mentor_choices");
    const forStudent = (await callTool(pupil, "get_plan_item", args)).structuredContent!;
    expect(forStudent).not.toHaveProperty("staff_note");
    const b = await scene();
    await hiddenFrom([b.lead, b.m, b.pupil], "get_plan_item", "plan_item_id", item.id);
  });

  it("changes what is named and keeps the rest, the pinned progress too", async () => {
    const { item, m } = await planned();
    await callTool(m, "set_plan_item_progress", { plan_item_id: item.id, progress: "in_progress" });
    expect(wordsOf(await callTool(m, "update_plan_item", { plan_item_id: item.id, planned_minutes: 90 }))).toContain("Planned minutes: 120 before, 90 now.");
    expect(await stored(item.id)).toMatchObject({
      purpose: "Essay writing", minuteLimit: 90, note: "STAFF-NOTE", dueNote: "In May", mentorId: m.id, progress: "IN_PROGRESS", progressManual: true,
    });
    await callTool(m, "update_plan_item", { plan_item_id: item.id, due_note: null });
    expect(await stored(item.id)).toMatchObject({ dueNote: null, note: "STAFF-NOTE" });
    expect(wordsOf(await callTool(m, "set_plan_item_progress", { plan_item_id: item.id, progress: "auto" }))).toContain("Before: in progress, set by hand.");
    expect((await stored(item.id)).progressManual).toBe(false);
  });

  it("keeps every change when one person's app sends several at once", async () => {
    const { item, lead, colleague } = await planned();
    const args = { plan_item_id: item.id };
    await Promise.all([
      callTool(lead, "set_plan_item_progress", { ...args, progress: "in_progress" }),
      callTool(lead, "update_plan_item", { ...args, mentor_id: colleague.id }),
      callTool(lead, "update_plan_item", { ...args, planned_minutes: 45 }),
      callTool(lead, "update_plan_item", { ...args, due: LATER }),
    ]);
    expect(await stored(item.id)).toMatchObject({
      progress: "IN_PROGRESS", progressManual: true, mentorId: colleague.id, minuteLimit: 45, dueOn: new Date(`${LATER}T00:00:00.000Z`), note: "STAFF-NOTE",
    });
  });

  it("lets only an admin hand one over, and only to a mentor the website offers", async () => {
    const { item, m, lead, colleague } = await planned();
    const elsewhere = await scene();
    const hand = (who: User, mentor_id: string | null) => callTool(who, "update_plan_item", { plan_item_id: item.id, mentor_id });
    expect((await hand(m, colleague.id)).isError).toBe(true);
    expect((await hand(m, null)).isError).toBe(true);
    expect(wordsOf(await hand(lead, elsewhere.m.id))).toBe(`mentor_id: ${NOT_FOUND}`);
    expect((await stored(item.id)).mentorId).toBe(m.id);
    expect((await hand(lead, colleague.id)).isError).toBeFalsy();
    expect(await stored(item.id)).toMatchObject({ mentorId: colleague.id, note: "STAFF-NOTE", minuteLimit: 120 });
  });

  it("deletes one for an admin, and keeps its sessions", async () => {
    const { item, m, lead, s } = await planned();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60, assignmentId: item.id });
    expect((await callTool(lead, "delete_plan_item", { plan_item_id: item.id })).isError).toBeFalsy();
    expect(await prisma.assignment.count({ where: { id: item.id } })).toBe(0);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: row.id } })).assignmentId).toBeNull();
  });

  it("is refused to everybody else", async () => {
    const { item, reader, colleague, pupil, m } = await planned();
    const b = await scene();
    const writes = [
      ["update_plan_item", { name: "Taken over" }],
      ["set_plan_item_progress", { progress: "done" }],
      ["delete_plan_item", {}],
    ] as const;
    for (const [tool, args] of writes) {
      for (const who of [reader, colleague, pupil]) {
        expect((await callTool(who, tool, { plan_item_id: item.id, ...args })).isError).toBe(true);
      }
      await hiddenFrom([b.lead, b.m], tool, "plan_item_id", item.id, args);
    }
    expect((await callTool(m, "delete_plan_item", { plan_item_id: item.id })).isError).toBe(true);
    expect(await stored(item.id)).toMatchObject({ purpose: "Essay writing", progress: "NOT_STARTED" });
  });
});

describe("student tasks", () => {
  const work = { title: "Rewrite the draft", due: LATER };

  it("sets one in the setter's name and emails the student and their mentors", async () => {
    const { m, s, p, pupil } = await scene();
    const result = await callTool(m, "set_student_task", { student_id: s.id, ...work, note: "Two pages" });
    expect(result.isError).toBeFalsy();
    expect(await prisma.studentTask.findFirstOrThrow({ where: { studentId: s.id } })).toMatchObject({
      programId: p.id, mentorId: m.id, title: work.title, note: "Two pages",
    });
    expect(outbox.mails.map((mail) => mail.to).sort()).toEqual([pupil.email, m.email].sort());
  });

  it("sets none for a student or in a program that isn't theirs, nor before approval", async () => {
    const { m, lead, reader, pupil, s, p } = await scene();
    const b = await scene();
    await hiddenFrom([b.lead, b.m], "set_student_task", "student_id", s.id, work);
    await hiddenFrom([m, lead], "set_student_task", "program_id", b.p.id, { student_id: s.id, ...work });
    for (const who of [reader, pupil]) expect((await callTool(who, "set_student_task", { student_id: s.id, ...work })).isError).toBe(true);
    const waiting = await student({ programId: p.id, status: "PENDING" });
    expect(wordsOf(await callTool(lead, "set_student_task", { student_id: waiting.id, ...work }))).toContain("isn't approved yet");
    expect((await callTool(m, "set_student_task", { student_id: s.id, ...work, due: "2020-01-01" })).isError).toBe(true);
    expect(await prisma.studentTask.count({ where: { studentId: { in: [s.id, waiting.id] } } })).toBe(0);
    expect(outbox.mails).toHaveLength(0);
  });

  it("asks which program when there are two", async () => {
    const { m, s } = await scene();
    const second = await program(`Test Program ${++scenes}`);
    await enroll({ studentId: s.id, programId: second.id });
    await pairing({ mentorId: m.id, programId: second.id });
    expect(wordsOf(await callTool(m, "set_student_task", { student_id: s.id, ...work }))).toContain(second.id);
    expect((await callTool(m, "set_student_task", { student_id: s.id, program_id: second.id, ...work })).isError).toBeFalsy();
  });

  it("changes what is named, keeps the rest and tells the student once", async () => {
    const { m, s, pupil } = await scene();
    const task = await studentTask({ studentId: s.id, mentorId: m.id, percent: 50 });
    await prisma.studentTask.update({ where: { id: task.id }, data: { note: "Keep me" } });
    const args = { task_id: task.id, title: "Rewrite it all" };
    expect(wordsOf(await callTool(m, "update_student_task", args))).toContain(`Title: ${task.title} before, Rewrite it all now.`);
    await callTool(m, "update_student_task", args);
    expect(await prisma.studentTask.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      title: "Rewrite it all", note: "Keep me", dueOn: new Date(task.dueOn.toISOString().slice(0, 10)), percent: 50,
    });
    expect(await noticesTo(pupil.id)).toBe(1);
  });

  it("lets the student move their own along, and nothing else", async () => {
    const { m, s, pupil } = await scene();
    const task = await studentTask({ studentId: s.id, mentorId: m.id });
    const now = () => prisma.studentTask.findUniqueOrThrow({ where: { id: task.id } });
    const set = (progress: string) => callTool(pupil, "set_task_progress", { task_id: task.id, progress });
    await set("50");
    expect(await now()).toMatchObject({ percent: 50, completedAt: null });
    expect(await noticesTo(m.id)).toBe(0);
    expect(wordsOf(await set("done"))).toContain("Before: 50%.");
    expect((await now()).completedAt).not.toBeNull();
    await set("not_done");
    expect(await now()).toMatchObject({ percent: 75, completedAt: null });
    expect(await noticesTo(m.id)).toBe(2);
    expect((await callTool(pupil, "get_task", { task_id: task.id })).structuredContent).toMatchObject({ percent: 75, you_can: ["progress"] });
    for (const tool of ["update_student_task", "delete_student_task"]) {
      expect((await callTool(pupil, tool, { task_id: task.id })).isError).toBe(true);
    }
  });

  it("is hidden from another program and refused to a colleague", async () => {
    const { m, s, colleague, reader, lead } = await scene();
    const b = await scene();
    const task = await studentTask({ studentId: s.id, mentorId: m.id });
    await hiddenFrom([b.lead, b.m, b.pupil], "get_task", "task_id", task.id);
    await hiddenFrom([b.lead, b.m, b.pupil], "set_task_progress", "task_id", task.id, { progress: "done" });
    await hiddenFrom([b.lead, b.m], "update_student_task", "task_id", task.id, { title: "Taken over" });
    await hiddenFrom([b.lead, b.m], "delete_student_task", "task_id", task.id);
    for (const who of [colleague, reader]) {
      expect((await callTool(who, "delete_student_task", { task_id: task.id })).isError).toBe(true);
      expect((await callTool(who, "update_student_task", { task_id: task.id, title: "Taken over" })).isError).toBe(true);
      expect((await callTool(who, "set_task_progress", { task_id: task.id, progress: "done" })).isError).toBe(true);
    }
    expect(await prisma.studentTask.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ title: task.title, completedAt: null });
    expect((await callTool(lead, "delete_student_task", { task_id: task.id })).isError).toBeFalsy();
    expect(await prisma.studentTask.count({ where: { id: task.id } })).toBe(0);
  });
});

describe("a task for a whole program", () => {
  const work = { title: "Fill in the form", due: LATER };

  it("reaches the approved students the count said, and only on that number", async () => {
    const { lead, p, s, pupil } = await scene();
    const second = await student({ programId: p.id });
    await student({ programId: p.id, status: "PENDING" });
    expect((await callTool(lead, "count_program_task_recipients", { program_id: p.id })).structuredContent).toMatchObject({ students: 2 });

    const wrong = await callTool(lead, "set_program_task", { program_id: p.id, expected_students: 1, ...work });
    expect(wordsOf(wrong)).toMatch(/^expected_students: Nothing was set\. It would reach 2 students/);
    expect(outbox.mails).toHaveLength(0);

    expect((await callTool(lead, "set_program_task", { program_id: p.id, expected_students: 2, ...work })).isError).toBeFalsy();
    const tasks = await prisma.studentTask.findMany({ where: { programId: p.id }, select: { studentId: true } });
    expect(tasks.map((t) => t.studentId).sort()).toEqual([s.id, second.id].sort());
    expect(outbox.mails).toHaveLength(2);
    expect(outbox.mails.map((mail) => mail.to)).toContain(pupil.email);
  });

  it("is for its admins alone", async () => {
    const { p, reader, m, pupil } = await scene();
    const b = await scene();
    const args = { expected_students: 1, ...work };
    // A platform admin's reach covers every id, an invented one included.
    expect(wordsOf(await callTool(await platformAdmin(), "count_program_task_recipients", { program_id: NO_ID }))).toBe(`program_id: ${NOT_FOUND}`);
    await hiddenFrom([b.lead], "count_program_task_recipients", "program_id", p.id);
    await hiddenFrom([b.lead], "set_program_task", "program_id", p.id, args);
    for (const who of [reader, m, pupil]) {
      expect((await callTool(who, "set_program_task", { program_id: p.id, ...args })).isError).toBe(true);
    }
    expect(await prisma.studentTask.count({ where: { programId: p.id } })).toBe(0);
    expect(outbox.mails).toHaveLength(0);
  });
});

describe("mentor tasks", () => {
  it("goes from the admin to the mentor and back", async () => {
    const { lead, m, colleague, p, s } = await scene();
    const made = await callTool(lead, "create_mentor_task", {
      program_id: p.id, title: "Send your reports", due: LATER, mentor_ids: [m.id, colleague.id], student_ids: [s.id],
    });
    expect(made.isError).toBeFalsy();
    expect(await noticesTo(m.id)).toBe(1);

    const mine = (await callTool(m, "list_my_mentor_tasks")).structuredContent!;
    const [share] = mine.tasks as { share_id: string }[];
    expect(mine.tasks).toMatchObject([{ title: "Send your reports", done: false, about_students: [{ student_id: s.id }] }]);

    // Another mentor's share is nobody else's to finish.
    await hiddenFrom([colleague], "set_mentor_task_done", "share_id", share!.share_id, { done: true });
    await callTool(m, "set_mentor_task_done", { share_id: share!.share_id, done: true });
    await callTool(m, "set_mentor_task_done", { share_id: share!.share_id, done: true });
    expect(await noticesTo(lead.id)).toBe(1);

    const list = (await callTool(lead, "list_program_mentor_tasks", { program_id: p.id, people: true })).structuredContent!;
    const [task] = list.tasks as { mentor_task_id: string; done: boolean; mentors: { mentor_id: string; done: boolean }[] }[];
    expect(task).toMatchObject({ done: false });
    expect(Object.fromEntries(task!.mentors.map((x) => [x.mentor_id, x.done]))).toEqual({ [m.id]: true, [colleague.id]: false });
    expect(list.mentors).toHaveLength(2);
    expect(list.students).toMatchObject([{ student_id: s.id }]);

    await callTool(m, "set_mentor_task_done", { share_id: share!.share_id, done: false });
    expect((await callTool(lead, "delete_mentor_task", { mentor_task_id: task!.mentor_task_id })).isError).toBeFalsy();
    expect((await callTool(m, "list_my_mentor_tasks")).structuredContent).toMatchObject({ tasks: [] });
  });

  it("names only the program's own people, and no day gone by", async () => {
    const { lead, m, p } = await scene();
    const b = await scene();
    const args = { program_id: p.id, title: "Send your reports", due: LATER, mentor_ids: [m.id] };
    await hiddenFrom([lead], "create_mentor_task", "program_id", b.p.id, { ...args });
    const outsider = wordsOf(await callTool(lead, "create_mentor_task", { ...args, mentor_ids: [b.m.id] }));
    expect(outsider).toBe(wordsOf(await callTool(lead, "create_mentor_task", { ...args, mentor_ids: [NO_ID] })));
    expect(wordsOf(await callTool(lead, "create_mentor_task", { ...args, student_ids: [b.s.id] }))).toMatch(/^student_ids: /);
    expect(wordsOf(await callTool(lead, "create_mentor_task", { ...args, due: "2020-01-01" }))).toMatch(/^due: /);
    expect(await prisma.mentorTask.count({ where: { programId: p.id } })).toBe(0);
  });

  it("lets a read-only level read and nobody else in", async () => {
    const { lead, m, reader, pupil, p } = await scene();
    const b = await scene();
    const args = { program_id: p.id, title: "Send your reports", due: LATER, mentor_ids: [m.id] };
    await callTool(lead, "create_mentor_task", args);
    const task = await prisma.mentorTask.findFirstOrThrow({ where: { programId: p.id } });
    expect((await callTool(reader, "list_program_mentor_tasks", { program_id: p.id })).structuredContent).toMatchObject({ can_change: false, total: 1 });
    await hiddenFrom([b.lead], "list_program_mentor_tasks", "program_id", p.id);
    await hiddenFrom([b.lead], "delete_mentor_task", "mentor_task_id", task.id);
    for (const who of [reader, m, pupil]) {
      expect((await callTool(who, "create_mentor_task", args)).isError).toBe(true);
      expect((await callTool(who, "delete_mentor_task", { mentor_task_id: task.id })).isError).toBe(true);
    }
    for (const who of [m, pupil]) expect((await callTool(who, "list_program_mentor_tasks", { program_id: p.id })).isError).toBe(true);
    expect(await prisma.mentorTask.count({ where: { programId: p.id } })).toBe(1);
  });
});

describe("classes", () => {
  async function timetable() {
    const a = await scene();
    await prisma.program.update({ where: { id: a.p.id }, data: { schedulesClasses: true } });
    return a;
  }
  type Scene = Awaited<ReturnType<typeof timetable>>;
  const book = ({ s, p, m }: Scene, startsAt: Date) =>
    prisma.scheduledClass.create({ data: { studentId: s.id, programId: p.id, mentorId: m.id, startsAt, minutes: 60 } });
  const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000);

  it("books, lists and cancels", async () => {
    const a = await timetable();
    const day = tomorrow().toISOString().slice(0, 10);
    const booking = { student_id: a.s.id, program_id: a.p.id, day, time: "10:00", minutes: 90, topic: "Reading" };
    expect((await callTool(a.m, "schedule_class", booking)).isError).toBeFalsy();
    // Not twice at the same hour.
    expect(wordsOf(await callTool(a.m, "schedule_class", { ...booking, topic: "Writing" }))).toMatch(/^time: /);

    for (const who of [a.m, a.lead]) {
      const list = (await callTool(who, "list_classes", { month: day.slice(0, 7) })).structuredContent!;
      expect(list.classes).toMatchObject([
        { day, time: "10:00", minutes: 90, topic: "Reading", status: "booked", mentor: { mentor_id: a.m.id }, you_can: ["cancel"] },
      ]);
      expect(list.students).toMatchObject([{ student_id: a.s.id, booked_minutes: 90, held_minutes: 0 }]);
    }
    const [row] = await prisma.scheduledClass.findMany({ where: { programId: a.p.id } });
    expect((await callTool(a.lead, "cancel_class", { class_id: row!.id })).isError).toBeFalsy();
    expect((await prisma.scheduledClass.findUniqueOrThrow({ where: { id: row!.id } })).status).toBe("CANCELLED");
  });

  it("books only for a student who has time with this mentor, in a program of theirs", async () => {
    const [a, b] = [await timetable(), await timetable()];
    const booking = { student_id: a.s.id, program_id: a.p.id, day: programToday(tomorrow()), time: "10:00", minutes: 60 };
    await hiddenFrom([a.m], "schedule_class", "program_id", b.p.id, booking);
    await hiddenFrom([a.m], "schedule_class", "student_id", b.s.id, booking);
    for (const who of [a.colleague, a.lead, a.pupil, b.m]) {
      expect((await callTool(who, "schedule_class", booking)).isError).toBe(true);
    }
    expect(await prisma.scheduledClass.count({ where: { programId: { in: [a.p.id, b.p.id] } } })).toBe(0);
  });

  it("marks one held against the session logged that day", async () => {
    const a = await timetable();
    const row = await session({ studentId: a.s.id, mentorId: a.m.id, minutes: 60 });
    // A session's day is that day's midnight, as the log form keeps it.
    await prisma.session.update({ where: { id: row.id }, data: { date: new Date(row.date.toISOString().slice(0, 10)) } });
    const held = await book(a, row.date);
    expect((await callTool(a.lead, "mark_class_held", { class_id: held.id })).isError).toBe(true);
    expect((await callTool(a.m, "mark_class_held", { class_id: held.id })).isError).toBeFalsy();
    expect(await prisma.scheduledClass.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({ status: "HELD", sessionId: row.id });
  });

  it("is hidden from another program, and a colleague's is refused", async () => {
    const [a, b] = [await timetable(), await timetable()];
    const theirs = await book(a, tomorrow());
    await hiddenFrom([b.lead, b.m, a.colleague], "cancel_class", "class_id", theirs.id);
    await hiddenFrom([b.m, a.colleague], "mark_class_held", "class_id", theirs.id);
    for (const who of [a.reader, a.pupil]) expect((await callTool(who, "cancel_class", { class_id: theirs.id })).isError).toBe(true);
    for (const who of [b.lead, b.m, a.colleague]) {
      expect(JSON.stringify((await callTool(who, "list_classes", { month: theirs.startsAt.toISOString().slice(0, 7) })).structuredContent)).not.toContain(theirs.id);
    }
    expect((await callTool((await scene()).m, "list_classes")).isError).toBe(true);
    expect((await prisma.scheduledClass.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe("SCHEDULED");
  });
});
