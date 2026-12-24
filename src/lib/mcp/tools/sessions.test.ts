import { beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_STATUS } from "@/lib/constants";
import { NOT_FOUND } from "@/lib/mcp/define";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import {
  allocation,
  assignment,
  enroll,
  grant,
  mentor,
  pairing,
  program,
  session,
  student,
  admin,
} from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const userOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const rowOf = (id: string) => prisma.session.findUniqueOrThrow({ where: { id } });
const NO_ID = "no-such-id";

/** One program with its admin, its mentor, and a student who has 10 hours with them. */
let scenes = 0;
async function scene(minutes = 600) {
  const p = await program(`Test Program ${++scenes}`);
  const lead = await admin("Test Lead");
  await grant({ userId: lead.id, programId: p.id });
  const m = await mentor("Test Mentor A");
  await pairing({ mentorId: m.id, programId: p.id });
  const s = await student({ programId: p.id, name: "Test Student A" });
  await allocation({ studentId: s.id, mentorId: m.id, minutes });
  return { p, lead, m, s, pupil: await userOf(s.userId) };
}

/** The nearest people who have nothing to do with it: another program's admin, mentor and student. */
async function strangers() {
  const other = await scene();
  return [other.lead, other.m, other.pupil];
}

describe("list_sessions", () => {
  it("gives each side its own list and never another's", async () => {
    const a = await scene();
    const b = await scene();
    const mine = await session({ studentId: a.s.id, mentorId: a.m.id, minutes: 60 });
    const missed = await session({ studentId: a.s.id, mentorId: a.m.id, minutes: 30, attended: false });
    const theirs = await session({ studentId: b.s.id, mentorId: b.m.id, minutes: 45 });

    for (const [who, list] of [[a.pupil, "mine"], [a.m, "logged_by_me"], [a.lead, "my_programs"]] as const) {
      const answer = (await callTool(who, "list_sessions")).structuredContent!;
      expect(answer.list).toBe(list);
      expect((answer.sessions as { session_id: string }[]).map((x) => x.session_id).sort()).toEqual([mine.id, missed.id].sort());
      expect(answer.totals).toMatchObject({ sessions: 2, completed_minutes: 60, missed_minutes: 30 });
      expect(JSON.stringify(answer)).not.toContain(theirs.id);
    }
  });

  it("answers for another program's student as for nobody", async () => {
    const a = await scene();
    const b = await scene();
    const theirs = wordsOf(await callTool(a.lead, "list_sessions", { student_id: b.s.id }));
    expect(theirs).toBe(wordsOf(await callTool(a.lead, "list_sessions", { student_id: NO_ID })));
    expect(theirs).toContain(NOT_FOUND);
    expect((await callTool(a.pupil, "list_sessions", { list: "my_programs" })).isError).toBe(true);
    expect((await callTool(a.m, "list_sessions", { list: "my_programs" })).isError).toBe(true);
    expect((await callTool(a.m, "list_sessions", { list: "mine" })).isError).toBe(true);
  });

  it("lists one student's to a colleague who reaches them, and to nobody else", async () => {
    const a = await scene();
    const colleague = await mentor("Test Colleague");
    await pairing({ mentorId: colleague.id, programId: a.p.id });
    const row = await session({ studentId: a.s.id, mentorId: a.m.id, minutes: 60 });
    const args = { list: "one_student", student_id: a.s.id };
    for (const who of [a.m, a.lead, colleague]) {
      expect((await callTool(who, "list_sessions", args)).structuredContent!.sessions).toMatchObject([{ session_id: row.id }]);
    }
    for (const who of await strangers()) expect((await callTool(who, "list_sessions", args)).isError).toBe(true);
  });

  it("refuses a filter the list would ignore", async () => {
    const { pupil, m } = await scene();
    expect(wordsOf(await callTool(pupil, "list_sessions", { search: "essay" }))).toMatch(/^search: /);
    expect(wordsOf(await callTool(m, "list_sessions", { mentor_id: m.id }))).toMatch(/^mentor_id: /);
  });

  it("pages with the cursor and narrows by day and outcome", async () => {
    const { m, s } = await scene();
    for (const minutes of [10, 20, 30]) await session({ studentId: s.id, mentorId: m.id, minutes });
    const first = (await callTool(m, "list_sessions", { limit: 2 })).structuredContent!;
    const second = (await callTool(m, "list_sessions", { limit: 2, cursor: first.next_cursor })).structuredContent!;
    expect(first.sessions).toHaveLength(2);
    expect(second.sessions).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    const none = (await callTool(m, "list_sessions", { attendance: "absent" })).structuredContent!;
    expect(none.sessions).toHaveLength(0);
    const today = (await callTool(m, "list_sessions", { from: "2020-01-01", to: "2020-01-02" })).structuredContent!;
    expect(today.sessions).toHaveLength(0);
  });
});

describe("get_session", () => {
  it("keeps the mentor's note from the student and the rating from the mentor", async () => {
    const { m, s, pupil, lead } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    await prisma.session.update({
      where: { id: row.id },
      data: { note: "PRIVATE-NOTE", studentAnswer: "CONFIRMED", studentRating: 2, studentNote: "ONLY-STAFF" },
    });
    const student = wordsOf(await callTool(pupil, "get_session", { session_id: row.id }));
    expect(student).not.toContain("PRIVATE-NOTE");
    expect(student).toContain("ONLY-STAFF");
    const theMentor = wordsOf(await callTool(m, "get_session", { session_id: row.id }));
    expect(theMentor).toContain("PRIVATE-NOTE");
    expect(theMentor).not.toContain("ONLY-STAFF");
    expect(theMentor).not.toContain("student_rating");
    const staff = (await callTool(lead, "get_session", { session_id: row.id })).structuredContent!;
    expect(staff).toMatchObject({ mentor_note: "PRIVATE-NOTE", student_rating: 2, student_note: "ONLY-STAFF" });
  });

  it("offers plan items only to somebody who may move the session to one", async () => {
    const { m, s, pupil } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    const item = await assignment({ studentId: s.id, mentorId: m.id, purpose: "Interview practice" });
    const forMentor = (await callTool(m, "get_session", { session_id: row.id })).structuredContent!;
    expect(JSON.stringify(forMentor.plan_item_choices)).toContain(item.id);
    const forStudent = (await callTool(pupil, "get_session", { session_id: row.id })).structuredContent!;
    expect(forStudent).not.toHaveProperty("plan_item_choices");
  });

  it("says the same about one that isn't theirs and one that isn't there", async () => {
    const { m, s } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    for (const who of await strangers()) {
      const theirs = wordsOf(await callTool(who, "get_session", { session_id: row.id }));
      expect(theirs).toBe(wordsOf(await callTool(who, "get_session", { session_id: NO_ID })));
      expect(theirs).toBe(`session_id: ${NOT_FOUND}`);
    }
  });
});

describe("logging", () => {
  const today = programToday();

  it("offers a mentor their own students, with what time they have left", async () => {
    const { m, s, p } = await scene(90);
    const b = await scene();
    const answer = (await callTool(m, "get_log_options")).structuredContent!;
    expect(answer.students).toMatchObject([
      { student_id: s.id, programs: [{ program_id: p.id, time: "ready", minutes_left: 90 }] },
    ]);
    expect(JSON.stringify(answer)).not.toContain(b.s.id);
  });

  it("logs a mentor's own session and charges it", async () => {
    const { m, s, p } = await scene();
    const result = await callTool(m, "log_session", { student_id: s.id, day: today, minutes: 45, note: "Drafts", new_plan_item: "Essay review" });
    expect(result.isError).toBeFalsy();
    const row = await rowOf(result.structuredContent!.session_id as string);
    expect(row).toMatchObject({ studentId: s.id, programId: p.id, mentorId: m.id, minutes: 45, attended: true, withinPlan: true, note: "Drafts" });
    expect(await prisma.assignment.count({ where: { studentId: s.id, purpose: "Essay review" } })).toBe(1);
  });

  it("logs the same meeting once when a call is repeated", async () => {
    const { m, s } = await scene();
    const args = { student_id: s.id, day: today, minutes: 45 };
    await callTool(m, "log_session", args);
    await callTool(m, "log_session", args);
    expect(await prisma.session.count({ where: { studentId: s.id } })).toBe(1);
  });

  it("asks before charging time that is spent or expired, and not when nothing is charged", async () => {
    const { m, s } = await scene(30);
    await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    const args = { student_id: s.id, day: today, minutes: 20 };
    const asked = await callTool(m, "log_session", args);
    expect(asked.isError).toBe(true);
    expect(wordsOf(asked)).toContain("overdrawn");
    expect(await prisma.session.count({ where: { studentId: s.id } })).toBe(1);

    expect((await callTool(m, "log_session", { ...args, kind: "extra" })).isError).toBeFalsy();
    expect((await callTool(m, "log_session", { ...args, minutes: 21, attendance: "rescheduled" })).isError).toBeFalsy();
    expect((await callTool(m, "log_session", { ...args, minutes: 22, charge_spent_time: true })).isError).toBeFalsy();
    expect(await prisma.session.count({ where: { studentId: s.id } })).toBe(4);
  });

  it("asks before charging time whose use-by date is over", async () => {
    const { m, s } = await scene();
    await prisma.hourAllocation.updateMany({ where: { studentId: s.id }, data: { deadline: new Date("2020-01-01T00:00:00.000Z") } });
    const args = { student_id: s.id, day: today, minutes: 30 };
    expect(wordsOf(await callTool(m, "log_session", args))).toMatch(/^charge_spent_time: Nothing was logged\./);
    expect(await prisma.session.count({ where: { studentId: s.id } })).toBe(0);
    expect((await callTool(m, "log_session", { ...args, charge_spent_time: true })).isError).toBeFalsy();
  });

  it("logs one meeting once, though the app sent it twice at once", async () => {
    const { m, s } = await scene();
    const args = { student_id: s.id, day: today, minutes: 30, new_plan_item: "Essay" };
    await Promise.all([callTool(m, "log_session", args), callTool(m, "log_session", args)]);
    expect(await prisma.session.count({ where: { studentId: s.id } })).toBe(1);
    expect(await prisma.assignment.count({ where: { studentId: s.id } })).toBe(1);
  });

  it("makes an admin name the mentor, and logs it as theirs", async () => {
    const { lead, m, s } = await scene();
    const args = { student_id: s.id, day: today, minutes: 45 };
    expect(wordsOf(await callTool(lead, "log_session", args))).toMatch(/^mentor_id: Say which mentor/);
    const named = await callTool(lead, "log_session", { ...args, mentor_id: m.id });
    expect((await rowOf(named.structuredContent!.session_id as string)).mentorId).toBe(m.id);
    expect(JSON.stringify((await callTool(lead, "list_log_mentors")).structuredContent)).toContain(m.id);
  });

  it("names no student, mentor or program that isn't theirs, in the words for one that isn't there", async () => {
    const a = await scene();
    const b = await scene();
    const args = { student_id: a.s.id, day: today, minutes: 45 };
    const same = async (who: typeof a.m, tool: string, field: string, value: string, rest: object) => {
      const theirs = wordsOf(await callTool(who, tool, { ...rest, [field]: value }));
      expect(theirs).toBe(`${field}: ${NOT_FOUND}`);
      expect(wordsOf(await callTool(who, tool, { ...rest, [field]: NO_ID }))).toBe(theirs);
    };
    await same(a.m, "log_session", "student_id", b.s.id, args);
    await same(a.m, "log_session", "program_id", b.p.id, args);
    await same(a.m, "log_session", "mentor_id", b.m.id, args);
    await same(a.lead, "log_session", "mentor_id", b.m.id, args);
    await same(a.lead, "log_session", "student_id", b.s.id, { ...args, mentor_id: a.m.id });
    await same(a.lead, "get_log_options", "mentor_id", b.m.id, {});
    expect(JSON.stringify((await callTool(a.lead, "list_log_mentors")).structuredContent)).not.toContain(b.m.id);
    expect((await callTool(a.pupil, "log_session", args)).isError).toBe(true);
    expect(await prisma.session.count({ where: { studentId: { in: [a.s.id, b.s.id] } } })).toBe(0);
  });

  it("asks which program when there are two", async () => {
    const { m, s } = await scene();
    const second = await program("Test Program B");
    await enroll({ studentId: s.id, programId: second.id });
    await pairing({ mentorId: m.id, programId: second.id });
    await allocation({ studentId: s.id, programId: second.id, mentorId: m.id, minutes: 60 });
    const args = { student_id: s.id, day: today, minutes: 45 };
    const asked = wordsOf(await callTool(m, "log_session", args));
    expect(asked).toMatch(/^program_id: /);
    expect(asked).toContain(second.id);
    const result = await callTool(m, "log_session", { ...args, program_id: second.id });
    expect((await rowOf(result.structuredContent!.session_id as string)).programId).toBe(second.id);
  });

  it("refuses a day still to come by the argument's own name", async () => {
    const { m, s } = await scene();
    expect(wordsOf(await callTool(m, "log_session", { student_id: s.id, day: "2099-01-01", minutes: 45 }))).toMatch(/^day: /);
  });

  it("marks the mentor's booked class held, and nobody else's", async () => {
    const { m, s, p } = await scene();
    const booked = (mentorId: string) =>
      prisma.scheduledClass.create({
        data: { studentId: s.id, programId: p.id, mentorId, startsAt: new Date(Date.now() - 60 * 60 * 1000), minutes: 45 },
      });
    const [mine, theirs] = [await booked(m.id), await booked((await mentor()).id)];
    const args = { student_id: s.id, day: today, minutes: 45 };
    expect(wordsOf(await callTool(m, "log_session", { ...args, class_id: theirs.id }))).toBe(`class_id: ${NOT_FOUND}`);
    const result = await callTool(m, "log_session", { ...args, class_id: mine.id });
    expect(wordsOf(result)).toContain("marked held");
    expect(await prisma.scheduledClass.findUniqueOrThrow({ where: { id: mine.id } })).toMatchObject({
      status: "HELD",
      sessionId: result.structuredContent!.session_id,
    });
  });
});

describe("correcting", () => {
  async function logged() {
    const a = await scene();
    const item = await assignment({ studentId: a.s.id, mentorId: a.m.id });
    const row = await session({ studentId: a.s.id, mentorId: a.m.id, minutes: 60, assignmentId: item.id });
    await prisma.session.update({ where: { id: row.id }, data: { note: "Keep me", late: true } });
    return { ...a, item, row };
  }

  it("changes what is named and keeps the rest", async () => {
    const { m, item, row } = await logged();
    const said = wordsOf(await callTool(m, "edit_session", { session_id: row.id, minutes: 40 }));
    expect(said).toContain("Minutes: 60 before, 40 now.");
    expect(said).toMatch(/time with .*: 9h left before, 9h 20m left now\./);
    expect(said).not.toContain("Note:");
    expect(await rowOf(row.id)).toMatchObject({ minutes: 40, note: "Keep me", late: true, withinPlan: true, assignmentId: item.id });
    const cleared = wordsOf(await callTool(m, "edit_session", { session_id: row.id, note: null }));
    expect(cleared).toContain("No time moved.\nNote: Keep me before, nothing now.");
    expect(wordsOf(await callTool(m, "edit_session", { session_id: row.id, minutes: 660 }))).toContain("9h 20m left before, 1h over now.");
    await callTool(m, "edit_session", { session_id: row.id, minutes: 40, allow_repeat: true });
    expect(await rowOf(row.id)).toMatchObject({ minutes: 40, note: null, assignmentId: item.id });
  });

  it("tells nobody about an edit that changes nothing", async () => {
    const { m, row, pupil } = await logged();
    const result = await callTool(m, "edit_session", { session_id: row.id, minutes: 60, attendance: "late" });
    expect(wordsOf(result)).toContain("Nothing changed");
    expect(await prisma.notification.count({ where: { userId: pupil.id } })).toBe(0);
  });

  it("takes only a plan item the website's menu offers", async () => {
    const { m, row } = await logged();
    const b = await logged();
    const result = wordsOf(await callTool(m, "edit_session", { session_id: row.id, plan_item_id: b.item.id }));
    expect(result).toMatch(/^plan_item_id: /);
    expect(result).toBe(wordsOf(await callTool(m, "edit_session", { session_id: row.id, plan_item_id: NO_ID })));
  });

  it("is not half done when one person's app corrects and voids at once", async () => {
    const { m, row } = await logged();
    const [edited, voided] = await Promise.all([
      callTool(m, "edit_session", { session_id: row.id, minutes: 30 }),
      callTool(m, "void_session", { session_id: row.id }),
    ]);
    expect([edited.isError, voided.isError]).toEqual([undefined, undefined]);
    expect(await rowOf(row.id)).toMatchObject({ minutes: 30, status: SESSION_STATUS.VOIDED });
  });

  it("voids, restores and deletes", async () => {
    const { m, lead, row } = await logged();
    expect(wordsOf(await callTool(m, "void_session", { session_id: row.id }))).toContain("9h left before, 10h left now.");
    expect((await rowOf(row.id)).status).toBe(SESSION_STATUS.VOIDED);
    expect(wordsOf(await callTool(m, "restore_session", { session_id: row.id }))).toContain("10h left before, 9h left now.");
    expect((await rowOf(row.id)).status).toBe(SESSION_STATUS.ACTIVE);
    // Deleting is an admin's, not the mentor's.
    expect((await callTool(m, "delete_session", { session_id: row.id })).isError).toBe(true);
    expect((await callTool(lead, "delete_session", { session_id: row.id })).isError).toBeFalsy();
    expect(await prisma.session.count({ where: { id: row.id } })).toBe(0);
  });

  it("restores none once the student has left its program", async () => {
    const { m, s, row } = await logged();
    await callTool(m, "void_session", { session_id: row.id });
    const elsewhere = await program("Test Program Elsewhere");
    await prisma.studentEnrollment.updateMany({ where: { studentId: s.id }, data: { programId: elsewhere.id } });
    expect((await callTool(m, "restore_session", { session_id: row.id })).isError).toBe(true);
    expect((await rowOf(row.id)).status).toBe(SESSION_STATUS.VOIDED);
  });

  it("is refused to everybody else, and leaves the row alone", async () => {
    const { p, row, pupil } = await logged();
    const colleague = await mentor("Test Colleague");
    await pairing({ mentorId: colleague.id, programId: p.id });
    const sales = await admin("Test Sales");
    await grant({ userId: sales.id, programId: p.id, role: "SALES" });
    for (const who of [...(await strangers()), pupil, colleague, sales]) {
      forgetHits();
      for (const [tool, args] of [
        ["edit_session", { minutes: 5 }],
        ["void_session", {}],
        ["restore_session", {}],
        ["delete_session", {}],
      ] as const) {
        expect((await callTool(who, tool, { session_id: row.id, ...args })).isError).toBe(true);
      }
    }
    expect(await rowOf(row.id)).toMatchObject({ minutes: 60, status: SESSION_STATUS.ACTIVE, note: "Keep me" });
  });
});

describe("answer_session", () => {
  it("keeps the student's answer, rating and note, once", async () => {
    const { m, s, pupil } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    const args = { session_id: row.id, answer: "confirmed", rating: 5, note: "Useful" };
    expect((await callTool(pupil, "answer_session", args)).isError).toBeFalsy();
    expect(await rowOf(row.id)).toMatchObject({ studentAnswer: "CONFIRMED", studentRating: 5, studentNote: "Useful" });
    // The page's form is gone after an answer, and a second one would erase the first's rating.
    expect((await callTool(pupil, "answer_session", { session_id: row.id, answer: "confirmed" })).isError).toBe(true);
    expect(await rowOf(row.id)).toMatchObject({ studentRating: 5, studentNote: "Useful" });
  });

  it("takes the first of two answers sent at once, and tells the mentor once", async () => {
    const { m, s, pupil } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    await Promise.all([
      callTool(pupil, "answer_session", { session_id: row.id, answer: "confirmed", rating: 5 }),
      callTool(pupil, "answer_session", { session_id: row.id, answer: "disputed", note: "It was shorter" }),
    ]);
    expect(await rowOf(row.id)).toMatchObject({ studentAnswer: "CONFIRMED", studentRating: 5, studentNote: null });
    expect(await prisma.notification.count({ where: { userId: m.id } })).toBe(1);
  });

  it("needs words with a dispute, and takes no rating", async () => {
    const { m, s, pupil } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    const args = { session_id: row.id, answer: "disputed" };
    expect((await callTool(pupil, "answer_session", args)).isError).toBe(true);
    expect((await callTool(pupil, "answer_session", { ...args, note: "Shorter", rating: 1 })).isError).toBe(true);
    expect((await rowOf(row.id)).studentAnswer).toBeNull();
    expect((await callTool(pupil, "answer_session", { ...args, note: "It ran 30 minutes" })).isError).toBeFalsy();
    expect(await rowOf(row.id)).toMatchObject({ studentAnswer: "DISPUTED", studentNote: "It ran 30 minutes" });
  });

  it("is the student's own and nobody's else", async () => {
    const { m, s, lead } = await scene();
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    for (const who of [m, lead, ...(await strangers())]) {
      expect((await callTool(who, "answer_session", { session_id: row.id, answer: "confirmed" })).isError).toBe(true);
    }
    expect((await rowOf(row.id)).studentAnswer).toBeNull();
  });
});

describe("list_my_meetings", () => {
  it("is one history of the student's own meetings, without the mentor's note", async () => {
    const { m, s, pupil } = await scene();
    const other = await scene();
    await prisma.studentProfile.update({ where: { id: s.id }, data: { telegramUsername: "test_student" } });
    const row = await session({ studentId: s.id, mentorId: m.id, minutes: 60 });
    await prisma.session.update({ where: { id: row.id }, data: { note: "PRIVATE-NOTE" } });
    const theirs = await session({ studentId: other.s.id, mentorId: other.m.id, minutes: 60 });
    const answer = (await callTool(pupil, "list_my_meetings")).structuredContent!;
    expect(answer.past).toMatchObject([
      { type: "session", session_id: row.id, minutes: 60, attendance: "attended", kind: "plan", needs_answer: true },
    ]);
    expect(answer.coming_up).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain("PRIVATE-NOTE");
    expect(JSON.stringify(answer)).not.toContain(theirs.id);
    expect((await callTool(m, "list_my_meetings")).isError).toBe(true);
  });

  it("has the practice interviews coming up apart from those that were", async () => {
    const { p, s, pupil } = await scene();
    await prisma.studentProfile.update({ where: { id: s.id }, data: { telegramUsername: "test_student" } });
    const partner = await userOf((await student({ programId: p.id, name: "Test Partner" })).userId);
    const booked = async (startsAt: Date, done: Date | null) => {
      const slot = await prisma.interviewSlot.create({ data: { userId: partner.id, startsAt, minutes: 45, asMentor: false, meetingUrl: "https://meet.example.com/x" } });
      return prisma.peerInterview.create({ data: { slotId: slot.id, hostId: partner.id, guestId: pupil.id, template: "scholarship", completedAt: done } });
    };
    const DAY = 24 * 60 * 60 * 1000;
    const [ahead, past] = [await booked(new Date(Date.now() + 3 * DAY), null), await booked(new Date(Date.now() - 3 * DAY), new Date())];
    const answer = (await callTool(pupil, "list_my_meetings")).structuredContent!;
    expect(answer.coming_up).toMatchObject([{ interview_id: ahead.id, with: "Test Partner", minutes: 45 }]);
    expect(answer.past).toMatchObject([{ type: "practice_interview", interview_id: past.id, with: "Test Partner" }]);
  });

  it("sends an unfinished account to the page that finishes it", async () => {
    const { pupil } = await scene();
    const result = await callTool(pupil, "list_my_meetings");
    expect(result.isError).toBe(true);
    expect(wordsOf(result)).toContain("/onboarding");
  });
});
