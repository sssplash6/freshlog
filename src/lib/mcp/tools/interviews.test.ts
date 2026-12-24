import { beforeEach, describe, expect, it, vi } from "vitest";

import type { User } from "@/generated/prisma/client";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { programWallClock } from "@/lib/when";
import { admin, allocation, grant, mentor, platformAdmin, program, student } from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const HOUR = 60 * 60 * 1000;

/** `hours` from now on the program's clock, which is how a time is stored; on the hour. */
const wall = (hours: number) => {
  const at = programWallClock(new Date());
  at.setUTCMinutes(0, 0, 0);
  return new Date(at.getTime() + hours * HOUR);
};
const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const timeOf = (at: Date) => at.toISOString().slice(11, 16);

const userOf = (profile: { userId: string }) => prisma.user.findUniqueOrThrow({ where: { id: profile.userId } });

/** Two students of one program, a mentor who works with the first, and a student neither has met. */
async function scene() {
  const p = await program("Test Program A");
  const profile = await student({ programId: p.id, name: "First Student" });
  const [first, second, third] = [
    await userOf(profile),
    await userOf(await student({ programId: p.id, name: "Second Student" })),
    await userOf(await student({ name: "Third Student" })),
  ];
  const teacher = await mentor("Test Mentor");
  await allocation({ studentId: profile.id, mentorId: teacher.id, minutes: 300 });
  return { p, first, second, third, teacher };
}

const slot = (user: User, startsAt: Date, more: { minutes?: number; asMentor?: boolean } = {}) =>
  prisma.interviewSlot.create({
    data: { userId: user.id, startsAt, minutes: more.minutes ?? 45, asMentor: more.asMentor ?? false, meetingUrl: "https://meet.example.com/x" },
  });

/** An interview that started `hoursAgo`, booked by `guest`. */
async function held(host: User, guest: User, { hoursAgo = 0, mentorId = null as string | null } = {}) {
  const s = await slot(host, wall(-hoursAgo), { asMentor: mentorId === host.id });
  return prisma.peerInterview.create({
    data: { slotId: s.id, hostId: host.id, guestId: guest.id, mentorId, template: "scholarship" },
  });
}

const said = async (user: User, tool: string, args: object) => wordsOf(await callTool(user, tool, args));

describe("finding and booking a time", () => {
  it("goes from offering to booked, tells the host once, and shows a link only to the two of them", async () => {
    const { first, second, third } = await scene();
    const at = wall(48);
    const offered = await callTool(first, "offer_interview_slot", {
      day: dayOf(at),
      time: timeOf(at),
      minutes: 45,
      meeting_url: "https://meet.example.com/abc",
    });
    const { slot_id } = offered.structuredContent as { slot_id: string };
    expect((await prisma.interviewSlot.findUniqueOrThrow({ where: { id: slot_id } })).startsAt).toEqual(at);
    expect(await said(first, "offer_interview_slot", { day: dayOf(at), time: timeOf(at), minutes: 30 })).toBe("You already have something at that time.");

    const people = (await callTool(second, "list_practice_partners", { with_open_times_only: true })).structuredContent!;
    expect(people.people).toMatchObject([{ user_id: first.id, name: "First Student", open_times: 1, my_mentor: false }]);
    const person = await callTool(second, "get_practice_person", { user_id: first.id });
    expect(person.structuredContent).toMatchObject({ times: [{ slot_id, day: dayOf(at), time_tashkent: timeOf(at), minutes: 45 }] });
    for (const hidden of [first.email, "meet.example.com"]) expect(wordsOf(person)).not.toContain(hidden);

    const booked = await callTool(second, "book_interview", { slot_id, template_id: "scholarship" });
    expect(wordsOf(booked)).toContain("Booked with First Student");
    const { interview_id, url } = booked.structuredContent as { interview_id: string; url: string };
    expect(url).toMatch(new RegExp(`/student/interviews/${interview_id}$`));
    expect(await prisma.peerInterview.count()).toBe(1);
    expect(await said(second, "book_interview", { slot_id, template_id: "scholarship" })).toContain("not done twice");
    expect(await prisma.notification.count({ where: { userId: first.id } })).toBe(1);
    // Taken, and no such time, are one sentence.
    const gone = await said(third, "book_interview", { slot_id, template_id: "scholarship" });
    expect(await said(third, "book_interview", { slot_id: "no-such-slot", template_id: "scholarship" })).toBe(gone);

    const home = (await callTool(first, "get_practice_home")).structuredContent!;
    expect(home).toMatchObject({
      coming_up: [{ interview_id, partner: { name: "Second Student" }, they_booked_my_time: true, phase: "booked" }],
      my_times: [{ slot_id, booked_by: { name: "Second Student", interview_id } }],
      past_total: 0,
    });
    expect(await said(first, "remove_interview_slot", { slot_id })).toContain("Cancel the interview instead");
  });

  it("offers one time once, and books it once, when an app sends each twice at once", async () => {
    const { first, second } = await scene();
    const at = wall(48);
    const offer = { day: dayOf(at), time: timeOf(at), minutes: 45, meeting_url: "https://meet.example.com/abc" };
    await Promise.all([callTool(first, "offer_interview_slot", offer), callTool(first, "offer_interview_slot", { ...offer, minutes: 30 })]);
    const [only, ...more] = await prisma.interviewSlot.findMany();
    expect(more).toEqual([]);
    const book = { slot_id: only.id, template_id: "scholarship" };
    await Promise.all([callTool(second, "book_interview", book), callTool(second, "book_interview", book)]);
    expect(await prisma.peerInterview.count()).toBe(1);
    expect(await prisma.notification.count({ where: { userId: first.id } })).toBe(1);
  });

  it("withdraws one's own open time and nobody else's", async () => {
    const { first, second } = await scene();
    const mine = await slot(first, wall(30));
    const notTheirs = await said(second, "remove_interview_slot", { slot_id: mine.id });
    expect(await said(second, "remove_interview_slot", { slot_id: "no-such-slot" })).toBe(notTheirs);
    expect(await prisma.interviewSlot.count()).toBe(1);
    expect(await said(first, "remove_interview_slot", { slot_id: mine.id })).toBe("Time removed.");
    expect(await prisma.interviewSlot.count()).toBe(0);
  });

  it("lets a mentor and the students they have worked with reach each other, and no others", async () => {
    const { first, second, teacher } = await scene();
    const at = wall(50);
    // A mentor need not say which side they are on: they have only the one.
    const { slot_id } = (await callTool(teacher, "offer_interview_slot", { day: dayOf(at), time: timeOf(at), minutes: 60 })).structuredContent as { slot_id: string };
    expect((await prisma.interviewSlot.findUniqueOrThrow({ where: { id: slot_id } })).asMentor).toBe(true);
    expect((await callTool(teacher, "list_practice_partners")).structuredContent).toMatchObject({ total: 1, people: [{ user_id: first.id }] });
    expect((await callTool(first, "list_practice_partners", { search: "mentor" })).structuredContent).toMatchObject({ people: [{ user_id: teacher.id, my_mentor: true }] });

    const unknown = await said(second, "get_practice_person", { user_id: "nobody" });
    expect(await said(second, "get_practice_person", { user_id: teacher.id })).toBe(unknown);
    expect(await said(teacher, "get_practice_person", { user_id: second.id })).toBe(unknown);
    expect((await callTool(second, "book_interview", { slot_id, template_id: "visa" })).isError).toBe(true);
    expect((await callTool(teacher, "get_practice_home", { as: "student" })).isError).toBe(true);

    const booked = await callTool(first, "book_interview", { slot_id, template_id: "visa" });
    const { interview_id } = booked.structuredContent as { interview_id: string };
    expect((await callTool(teacher, "get_interview", { interview_id })).structuredContent).toMatchObject({ my_part: "interviewer" });
  });

  it("acts as the mentor for a student who mentors, when they say so", async () => {
    const { first, second } = await scene();
    await prisma.user.update({ where: { id: second.id }, data: { isMentor: true } });
    const both = await prisma.user.findUniqueOrThrow({ where: { id: second.id } });
    const [a, b] = [wall(30), wall(40)];
    await callTool(both, "offer_interview_slot", { day: dayOf(a), time: timeOf(a), minutes: 30 });
    await callTool(both, "offer_interview_slot", { day: dayOf(b), time: timeOf(b), minutes: 30, as: "mentor" });
    expect((await prisma.interviewSlot.findMany({ orderBy: { startsAt: "asc" } })).map((s) => s.asMentor)).toEqual([false, true]);
    // The first student has never worked with them as a mentor: one time, not two.
    expect((await callTool(first, "get_practice_person", { user_id: both.id })).structuredContent!.times).toHaveLength(1);
  });

  it("is not for a pending student, or for staff who neither study nor mentor", async () => {
    const pending = await userOf(await student({ status: "PENDING" }));
    for (const user of [pending, await admin(), await platformAdmin()]) {
      for (const [tool, args] of [["get_practice_home", {}], ["list_practice_partners", {}], ["get_interview", { interview_id: "x" }]] as const) {
        expect((await callTool(user, tool, args)).isError, tool).toBe(true);
      }
    }
  });
});

describe("one interview", () => {
  it("is its two people's: to anybody else it does not exist, whatever they try", async () => {
    const { first, second, third, teacher } = await scene();
    const i = await held(first, second);
    const calls: [string, object][] = [
      ["get_interview", {}],
      ["cancel_interview", {}],
      ["mark_interview_done", {}],
      ["mark_partner_absent", {}],
      ["save_interview_notes", { notes: "x" }],
      ["save_interview_answer", { question_index: 0, answer: "x" }],
      ["save_interview_feedback_draft", { summary: "x" }],
      ["submit_interview_feedback", { summary: "x", went_well: "x", to_improve: "x" }],
      ["edit_interview_feedback", { summary: "x" }],
    ];
    // A mentor of one of the two included: they read it on the student's page, not here.
    for (const user of [third, teacher]) {
      forgetHits();
      for (const [tool, args] of calls) {
        const theirs = await callTool(user, tool, { interview_id: i.id, ...args });
        expect(theirs.isError, tool).toBe(true);
        expect(wordsOf(theirs), tool).toBe(await said(user, tool, { interview_id: "no-such-interview", ...args }));
      }
    }
    expect(await prisma.peerInterview.findUniqueOrThrow({ where: { id: i.id } })).toMatchObject({ completedAt: null, absentId: null });
    expect(await prisma.interviewFeedback.count()).toBe(0);
  });

  it("never shows one what the other answered, noted or has only drafted", async () => {
    const { first, second } = await scene();
    const i = await held(first, second);
    const at = { interview_id: i.id };
    await callTool(first, "save_interview_answer", { ...at, question_index: 1, answer: "Secret answer" });
    await callTool(first, "save_interview_feedback_draft", { ...at, summary: "Secret draft" });

    const mine = (await callTool(first, "get_interview", at)).structuredContent!;
    expect(mine).toMatchObject({
      my_answers: [{ question_index: 1, answer: "Secret answer" }],
      my_feedback: { summary: "Secret draft", sent: false },
      can: { write_answers: true, write_feedback: true, mark_done: true, write_notes: false },
    });
    expect(mine.guide).not.toBeNull();
    expect(await said(second, "get_interview", at)).not.toContain("Secret");

    await callTool(first, "mark_interview_done", at);
    await callTool(first, "save_interview_notes", { ...at, notes: "Secret notes" });
    expect((await callTool(first, "get_interview", at)).structuredContent).toMatchObject({ my_notes: "Secret notes", phase: "completed" });
    expect(await said(second, "get_interview", at)).not.toContain("Secret");
  });

  it("keeps the boxes left out, in the draft, when sending and when correcting", async () => {
    const { first, second } = await scene();
    const i = await held(first, second);
    const at = { interview_id: i.id };
    const boxes = async () => {
      const f = await prisma.interviewFeedback.findFirstOrThrow({ where: { fromId: first.id } });
      return [f.summary, f.wentWell, f.toImprove, f.submittedAt !== null];
    };
    await callTool(first, "save_interview_feedback_draft", { ...at, summary: "S", went_well: "W" });
    await callTool(first, "save_interview_feedback_draft", { ...at, went_well: "W2" });
    expect(await boxes()).toEqual(["S", "W2", null, false]);
    expect(await said(first, "submit_interview_feedback", at)).toContain("Fill in all three boxes");
    await callTool(first, "save_interview_feedback_draft", { ...at, summary: null });
    expect(await boxes()).toEqual([null, "W2", null, false]);
    expect((await callTool(first, "save_interview_feedback_draft", at)).isError).toBe(true);

    expect(await said(first, "submit_interview_feedback", { ...at, summary: "S3", to_improve: "I" })).toBe("Feedback sent.");
    expect(await boxes()).toEqual(["S3", "W2", "I", true]);
    expect((await prisma.peerInterview.findUniqueOrThrow({ where: { id: i.id } })).completedAt).not.toBeNull();
    expect((await callTool(second, "get_interview", at)).structuredContent).toMatchObject({ partner_feedback: { summary: "S3", went_well: "W2", to_improve: "I" } });

    expect(await said(first, "edit_interview_feedback", { ...at, to_improve: "I2" })).toBe("Feedback updated.");
    expect(await boxes()).toEqual(["S3", "W2", "I2", true]);
    expect((await callTool(first, "save_interview_feedback_draft", { ...at, summary: "Late" })).isError).toBe(true);
    expect(await boxes()).toEqual(["S3", "W2", "I2", true]);
  });

  it("closes the correction half an hour after the end, and stops showing the sent text, as the page does", async () => {
    const { first, second } = await scene();
    const i = await held(first, second, { hoursAgo: 3 });
    const at = { interview_id: i.id };
    await callTool(first, "submit_interview_feedback", { ...at, summary: "S", went_well: "W", to_improve: "I" });
    expect(await said(first, "edit_interview_feedback", { ...at, summary: "Later" })).toContain("until 30 minutes after");
    expect((await callTool(first, "get_interview", at)).structuredContent).toMatchObject({ my_feedback: null, my_feedback_sent: true, can: { edit_sent_feedback: false } });
  });

  it("gives the mentor the feedback and the student the answers", async () => {
    const { first, teacher } = await scene();
    const i = await held(teacher, first, { mentorId: teacher.id });
    const at = { interview_id: i.id };
    expect((await callTool(teacher, "save_interview_answer", { ...at, question_index: 0, answer: "x" })).isError).toBe(true);
    expect((await callTool(first, "save_interview_feedback_draft", { ...at, summary: "x" })).isError).toBe(true);
    const theirs = (await callTool(teacher, "get_interview", at)).structuredContent!;
    expect(theirs).toMatchObject({ my_part: "interviewer", can: { write_answers: false, write_feedback: true } });
    expect(theirs.url).toMatch(/\/mentor\/interviews\//);
    expect((await callTool(first, "get_interview", at)).structuredContent).toMatchObject({ my_part: "interviewee", can: { write_answers: true, write_feedback: false } });
  });

  it("is cancelled for both, with the time open again, and not once it is over", async () => {
    const { first, second, teacher } = await scene();
    const s = await slot(first, wall(20));
    const i = await prisma.peerInterview.create({ data: { slotId: s.id, hostId: first.id, guestId: second.id, template: "visa" } });
    const cancelled = await callTool(second, "cancel_interview", { interview_id: i.id });
    expect([cancelled.isError, wordsOf(cancelled)]).toEqual([undefined, expect.stringContaining("Cancelled, and your partner has been told")]);
    expect(await prisma.interviewSlot.findUniqueOrThrow({ where: { id: s.id }, include: { interview: true } })).toMatchObject({ interview: null });
    expect(await prisma.notification.count({ where: { userId: first.id } })).toBe(1);

    // From the mentor's side the redirect goes to another address, and is success all the same.
    const withMentor = await prisma.interviewSlot.create({ data: { userId: teacher.id, startsAt: wall(25), minutes: 30, asMentor: true } });
    const j = await prisma.peerInterview.create({ data: { slotId: withMentor.id, hostId: teacher.id, guestId: first.id, mentorId: teacher.id, template: "visa" } });
    expect((await callTool(teacher, "cancel_interview", { interview_id: j.id })).isError).toBeUndefined();

    const over = await held(first, second);
    await callTool(first, "mark_interview_done", { interview_id: over.id });
    expect(await said(second, "cancel_interview", { interview_id: over.id })).toBe("This interview is already marked done.");
    expect(await said(second, "mark_partner_absent", { interview_id: over.id })).toBe("This interview is already marked done.");
  });

  it("closes when the partner is marked absent, and tells them", async () => {
    const { first, second } = await scene();
    const i = await held(first, second);
    expect(await said(first, "mark_partner_absent", { interview_id: i.id })).toBe("Marked Second Student absent.");
    expect(await prisma.peerInterview.findUniqueOrThrow({ where: { id: i.id } })).toMatchObject({ absentId: second.id, completedAt: null });
    expect(await prisma.notification.count({ where: { userId: second.id } })).toBe(1);
    expect((await callTool(second, "get_interview", { interview_id: i.id })).structuredContent).toMatchObject({ phase: "absent", marked_absent: "me" });
  });

  it("sends long answers in parts, none of them lost", async () => {
    const { first, second } = await scene();
    const i = await held(first, second);
    for (let n = 0; n < 9; n++) {
      await prisma.interviewAnswer.create({
        data: { interviewId: i.id, userId: first.id, questionIndex: n, question: `Q${n}`, text: "a".repeat(5000) },
      });
    }
    const seen: number[] = [];
    for (let from: number | null = 0; from !== null; ) {
      const part = await callTool(first, "get_interview", { interview_id: i.id, answers_from: from });
      expect(part.isError).toBeUndefined();
      const { my_answers, next_answers_from } = part.structuredContent as { my_answers: { question_index: number }[]; next_answers_from: number | null };
      seen.push(...my_answers.map((a) => a.question_index));
      from = next_answers_from;
    }
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe("get_interview_prep_overview", () => {
  it("is who and when for staff of the student's program, and never what was written", async () => {
    const { p, first, second, third } = await scene();
    const [mine, elsewhere] = [await admin(), await admin()];
    await grant({ userId: mine.id, programId: p.id, role: "SALES" });
    await grant({ userId: elsewhere.id, programId: (await program("Other")).id });
    const i = await held(first, third, { hoursAgo: 2 });
    await prisma.peerInterview.update({ where: { id: i.id }, data: { completedAt: new Date(), hostNotes: "Secret notes" } });
    await prisma.interviewAnswer.create({ data: { interviewId: i.id, userId: first.id, questionIndex: 0, question: "Q", text: "Secret answer" } });
    await prisma.peerInterview.create({ data: { slotId: (await slot(first, wall(20))).id, hostId: first.id, guestId: second.id, template: "visa" } });

    const ask = (user: User, list?: string) => callTool(user, "get_interview_prep_overview", list ? { list } : {});
    const byStudent = (await ask(mine)).structuredContent!;
    expect(byStudent).toMatchObject({ held_in_all: 1, minutes_practised_in_all: 45, total: 2 });
    // The partner from another program is named, and has no row of their own.
    expect((byStudent.by_student as { name: string }[]).map((s) => s.name)).toEqual(["First Student", "Second Student"]);
    const history = await ask(mine, "history");
    expect(history.structuredContent).toMatchObject({ total: 1, history: [{ phase: "completed", people: [{ name: "First Student" }, { name: "Third Student", student_id: null }] }] });
    expect(wordsOf(history)).not.toContain("Secret");
    expect((await ask(mine, "coming_up")).structuredContent).toMatchObject({ total: 1, coming_up: [{ phase: "booked" }] });
    expect((await ask(elsewhere)).structuredContent).toMatchObject({ held_in_all: 0, total: 0 });
    for (const user of [first, await mentor(), await admin()]) expect((await ask(user)).isError).toBe(true);
    // A page past the end is empty, and not the last one again.
    expect((await callTool(mine, "get_interview_prep_overview", { list: "history", page: 5 })).structuredContent).toMatchObject({ history: [], next_page: null });
  });
});

describe("interview templates", () => {
  it("are read by staff and changed by platform admins", async () => {
    const lead = await admin();
    await grant({ userId: lead.id, programId: (await program()).id, role: "LEADER" });
    const list = (await callTool(lead, "list_interview_templates")).structuredContent!;
    expect(list).toMatchObject({ total: 5, you_can_change_them: false });
    expect((await callTool(await mentor(), "list_interview_templates")).isError).toBe(true);
    for (const [tool, args] of [
      ["create_interview_template", { name: "Mine", questions: ["Why?"] }],
      ["update_interview_template", { template_id: "visa", name: "Mine" }],
      ["set_interview_template_retired", { template_id: "visa", retired: true }],
    ] as const) {
      expect((await callTool(lead, tool, args)).isError, tool).toBe(true);
    }
    expect(await prisma.interviewTemplate.findUniqueOrThrow({ where: { id: "visa" } })).toMatchObject({ retiredAt: null });
  });

  it("keep what is left out, and hold one question to a line", async () => {
    const top = await platformAdmin();
    const made = await callTool(top, "create_interview_template", { name: "Test  template", summary: "For tests", questions: ["One\nline?", "Two?"] });
    const { template_id } = made.structuredContent as { template_id: string };
    const now = async () => {
      const t = await prisma.interviewTemplate.findUniqueOrThrow({ where: { id: template_id } });
      return [t.name, t.summary, JSON.parse(t.questions), t.retiredAt !== null];
    };
    expect(await now()).toEqual(["Test template", "For tests", ["One line?", "Two?"], false]);
    const change = (args: object) => callTool(top, "update_interview_template", { template_id, ...args });
    await change({ name: "Renamed" });
    expect(await now()).toEqual(["Renamed", "For tests", ["One line?", "Two?"], false]);
    await change({ summary: null, questions: ["Three?"] });
    expect(await now()).toEqual(["Renamed", "", ["Three?"], false]);
    expect((await change({})).isError).toBe(true);
    expect(wordsOf(await callTool(top, "update_interview_template", { template_id: "none", name: "Any name" }))).toContain("nothing with that id");

    await callTool(top, "set_interview_template_retired", { template_id, retired: true });
    expect((await now())[3]).toBe(true);
    await callTool(top, "set_interview_template_retired", { template_id, retired: false });
    expect((await now())[3]).toBe(false);
  });
});
