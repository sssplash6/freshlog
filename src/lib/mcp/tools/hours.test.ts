import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { TOOLS } from "@/lib/mcp/tools";
import { prisma } from "@/lib/prisma";
import { admin, allocation, assignment, enroll, grant, inDays, mentor, pairing, platformAdmin, program, session, student } from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";
import { toDateInputValue } from "@/lib/format";
import type { User } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const NOTHING = "nothing with that id";
const day = (days: number) => toDateInputValue(inDays(days));

/** A program with an admin and two mentors, a student in it, and another program whose admin reads this one without changing it. */
async function school(settings: { tracksPayment?: boolean; hourBank?: boolean } = {}) {
  const mine = await prisma.program.create({ data: { name: "Mine", ...settings } });
  const other = await program("Other");
  const boss = await admin("Boss");
  await grant({ userId: boss.id, programId: mine.id });
  const reader = await admin("Reader");
  await grant({ userId: reader.id, programId: mine.id, role: "LEADER" });
  await grant({ userId: reader.id, programId: other.id });
  const stranger = await admin("Stranger");
  await grant({ userId: stranger.id, programId: other.id });
  const [ann, bob] = [await mentor("Ann"), await mentor("Bob")];
  for (const m of [ann, bob]) await pairing({ mentorId: m.id, programId: mine.id });
  const kid = await student({ programId: mine.id, name: "Test Kid" });
  return { mine, other, boss, reader, stranger, ann, bob, kid };
}

const held = async (studentId: string) =>
  Object.fromEntries(
    (await prisma.hourAllocation.findMany({ where: { studentId }, include: { mentor: true } })).map((a) => [
      a.isBank ? "bank" : (a.mentor?.name ?? "unassigned"),
      a.minutes,
    ])
  );

const told = async (userId: string) => prisma.notification.count({ where: { userId } });

/** Every change of hours refuses the same people in the same words, and moves nothing. */
async function onlyForItsAdmin(tool: string, s: Awaited<ReturnType<typeof school>>, args: Record<string, unknown>) {
  const before = await held(s.kid.id);
  const none = wordsOf(await callTool(s.stranger, tool, { ...args, student_id: "no-such-student" }));
  expect(none).toContain(NOTHING);
  expect(wordsOf(await callTool(s.stranger, tool, { ...args, student_id: s.kid.id }))).toBe(none);
  forgetHits();
  expect(wordsOf(await callTool(s.reader, tool, { ...args, student_id: s.kid.id }))).toContain("doesn't let you change");
  for (const person of [s.ann, await prisma.user.findUniqueOrThrow({ where: { id: s.kid.userId } })]) {
    expect((await callTool(person, tool, { ...args, student_id: s.kid.id })).isError).toBe(true);
  }
  // A program the student isn't in, though the person runs it.
  await grant({ userId: s.boss.id, programId: s.other.id });
  const wrong = await callTool(s.boss, tool, { ...args, student_id: s.kid.id, program_id: s.other.id });
  expect(wordsOf(wrong)).toMatch(/^program_id: /);
  expect(wordsOf(await callTool(s.boss, tool, { ...args, student_id: s.kid.id, program_id: "none" }))).toBe(wordsOf(wrong));
  expect(await held(s.kid.id)).toEqual(before);
  forgetHits();
}

describe("grant_hours", () => {
  it("adds to what is held, and names the student, the mentor and both figures", async () => {
    const s = await school();
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 60, deadlineInDays: 90 });
    const args = { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 120, use_by: day(30) };
    const answer = await callTool(s.boss, "grant_hours", args);
    expect(wordsOf(answer)).toContain("Test Kid, Mine, Ann: 1h before, 3h now");
    expect(answer.structuredContent).toMatchObject({
      student: { id: s.kid.id, name: "Test Kid" },
      // The later date stays: hours already given are not shortened by a top-up.
      hours: [{ mentor: { id: s.ann.id, name: "Ann" }, minutes_before: 60, minutes_after: 180, use_by_after: day(90) }],
    });
    expect(JSON.stringify(answer.structuredContent)).not.toContain("amount_paid");
    expect([await told(s.ann.id), await told(s.kid.userId)]).toEqual([1, 1]);
    // A call sent twice gives the hours once.
    expect(wordsOf(await callTool(s.boss, "grant_hours", args))).toContain("not done twice");
    expect(await held(s.kid.id)).toEqual({ Ann: 180 });
  });

  it("is for an admin of the program they are in", async () => {
    const s = await school();
    await onlyForItsAdmin("grant_hours", s, { program_id: s.mine.id, mentor_id: s.ann.id, minutes: 60, use_by: day(30) });
  });

  it("makes a plan item, or tops one up", async () => {
    const s = await school();
    const give = (extra: object) =>
      callTool(s.boss, "grant_hours", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 60, use_by: day(30), ...extra });
    await give({ purpose: "Essay", note: "Start with the draft" });
    const item = await prisma.assignment.findFirstOrThrow();
    expect(item).toMatchObject({ purpose: "Essay", minuteLimit: 60, note: "Start with the draft", mentorId: s.ann.id });
    await give({ plan_item_id: item.id });
    expect(await prisma.assignment.findMany()).toMatchObject([{ id: item.id, minuteLimit: 120 }]);
    expect(wordsOf(await give({ plan_item_id: "none" }))).toMatch(/^plan_item_id: /);
    expect((await give({ plan_item_id: item.id, purpose: "Essay" })).isError).toBe(true);
    expect(await held(s.kid.id)).toEqual({ Ann: 120 });
  });

  it("asks what was paid where that is recorded, to the cent, and takes no amount elsewhere", async () => {
    const s = await school({ tracksPayment: true });
    const args = { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 60, use_by: day(30) };
    expect(wordsOf(await callTool(s.boss, "grant_hours", args))).toMatch(/^amount_paid_usd: Mine records/);
    const paid = await callTool(s.boss, "grant_hours", { ...args, amount_paid_usd: 19.99 });
    expect(paid.structuredContent).toMatchObject({ hours: [{ amount_paid_usd_before: null, amount_paid_usd_after: 19.99 }] });
    await prisma.program.update({ where: { id: s.mine.id }, data: { tracksPayment: false } });
    expect(wordsOf(await callTool(s.boss, "grant_hours", { ...args, minutes: 61, amount_paid_usd: 5 }))).toContain("doesn't record");
    expect(await held(s.kid.id)).toEqual({ Ann: 60 });
  });

  it("refuses a day that is over, a mentor of another program, and an archived student", async () => {
    const s = await school();
    const outsider = await mentor("Outsider");
    await pairing({ mentorId: outsider.id, programId: s.other.id });
    const give = (extra: object) =>
      callTool(s.boss, "grant_hours", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 60, use_by: day(30), ...extra });
    expect(wordsOf(await give({ use_by: day(-2) }))).toMatch(/^use_by: /);
    const theirs = wordsOf(await give({ mentor_id: outsider.id }));
    expect(theirs).toMatch(/^mentor_id: /);
    expect(wordsOf(await give({ mentor_id: "none" }))).toBe(theirs);
    await prisma.user.update({ where: { id: s.kid.userId }, data: { status: "ARCHIVED" } });
    expect(wordsOf(await give({}))).toContain("archived");
    expect(await held(s.kid.id)).toEqual({});
  });
});

describe("the hour bank", () => {
  const open = (s: { boss: User; kid: { id: string }; mine: { id: string } }, extra: object = {}) =>
    callTool(s.boss, "add_to_hour_bank", { student_id: s.kid.id, program_id: s.mine.id, minutes: 600, use_by: day(60), ...extra });

  it("is opened and added to, by an admin of a program that has one", async () => {
    const s = await school({ hourBank: true });
    await onlyForItsAdmin("add_to_hour_bank", s, { program_id: s.mine.id, minutes: 600, use_by: day(60) });
    expect((await open(s)).structuredContent).toMatchObject({ hours: [{ held_by: "hour_bank", mentor: null, minutes_before: 0, minutes_after: 600 }] });
    expect(wordsOf(await open(s, { minutes: 60 }))).toContain("Test Kid, Mine, the hour bank: 10h before, 11h now");
  });

  it("is not opened where the program has none", async () => {
    const s = await school();
    expect(wordsOf(await open(s))).toContain("Use grant_hours");
    expect(await held(s.kid.id)).toEqual({});
  });

  it("asks about past hours, never answers for the person, and says what folded in", async () => {
    const s = await school({ hourBank: true });
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    await session({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 30 });
    const asked = wordsOf(await open(s));
    expect(asked).toMatch(/^keep_past_hours: Ask the person.*2h were granted and 30 min logged/);
    expect(await held(s.kid.id)).toEqual({ Ann: 120 });
    const args = { student_id: s.kid.id, program_id: s.mine.id, minutes: 600, use_by: day(60) };
    await onlyForItsAdmin("open_hour_bank_with_past_hours", s, { program_id: s.mine.id, minutes: 600, use_by: day(60) });
    // It empties what mentors hold, so an app must put the question to the person every time.
    expect(TOOLS.find((tool) => tool.name === "open_hour_bank_with_past_hours")?.kind).toBe("destructive");
    const answer = await callTool(s.boss, "open_hour_bank_with_past_hours", args);
    expect(wordsOf(await callTool(s.boss, "open_hour_bank_with_past_hours", { ...args, minutes: 60 }))).toContain("has an hour bank in Mine already");
    expect(answer.structuredContent!.hours).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ held_by: "hour_bank", minutes_before: 0, minutes_after: 600, minutes_left: 570 }),
        expect.objectContaining({ mentor: { id: s.ann.id, name: "Ann" }, minutes_before: 120, minutes_after: 0 }),
      ])
    );
  });

  it("is opened beside past hours when the person says they stay, and takes nothing from the mentor", async () => {
    const s = await school({ hourBank: true });
    const fold = { student_id: s.kid.id, program_id: s.mine.id, minutes: 600, use_by: day(60) };
    expect(wordsOf(await callTool(s.boss, "open_hour_bank_with_past_hours", fold))).toContain("no past hours");
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    expect((await open(s, { keep_past_hours: true })).isError).toBeUndefined();
    expect(await held(s.kid.id)).toEqual({ bank: 600, Ann: 120 });
  });

  it("gives a mentor a part, which leaves the bank, and is never taken from by grant_hours", async () => {
    const s = await school({ hourBank: true });
    await open(s);
    const give = { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 120 };
    const refusal = await callTool(s.boss, "grant_hours", { ...give, use_by: day(30) });
    expect(wordsOf(refusal)).toContain("share_hours_from_bank");
    expect(await held(s.kid.id)).toEqual({ bank: 600 });

    await onlyForItsAdmin("share_hours_from_bank", s, { program_id: s.mine.id, mentor_id: s.ann.id, minutes: 120 });
    const answer = await callTool(s.boss, "share_hours_from_bank", give);
    expect(wordsOf(answer)).toContain("Test Kid, Mine, the hour bank: 10h before, 8h now");
    // No date given: the bank's own.
    expect(wordsOf(answer)).toContain(`Test Kid, Mine, Ann: 0 min before, 2h now, use by ${day(60)}`);
    expect((await callTool(s.boss, "share_hours_from_bank", { ...give, minutes: 481 })).isError).toBe(true);
    expect(await held(s.kid.id)).toEqual({ bank: 480, Ann: 120 });

    // Cut, the part goes back.
    await callTool(s.boss, "correct_hours", { ...give, minutes: 60 });
    expect(await held(s.kid.id)).toEqual({ bank: 540, Ann: 60 });
    await callTool(s.boss, "remove_hours", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id });
    expect(await held(s.kid.id)).toEqual({ bank: 600 });
  });

  it("has nothing to share where there is none", async () => {
    const s = await school({ hourBank: true });
    const answer = await callTool(s.boss, "share_hours_from_bank", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 60 });
    expect(wordsOf(answer)).toContain("has no hour bank in Mine");
  });
});

describe("correct_hours", () => {
  it("keeps what was left out: minutes, date and amount", async () => {
    const s = await school({ tracksPayment: true });
    const row = await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120, deadlineInDays: 30, amountPaid: 250.5 });
    const now = async () => {
      const { minutes, deadline, amountPaid } = await prisma.hourAllocation.findUniqueOrThrow({ where: { id: row.id } });
      return [minutes, toDateInputValue(deadline), amountPaid];
    };
    const correct = (args: object) => callTool(s.boss, "correct_hours", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, ...args });
    const answer = await correct({ minutes: 90 });
    expect(wordsOf(answer)).toContain("Test Kid, Mine, Ann: 2h before, 1h 30m now");
    expect(await now()).toEqual([90, day(30), 250.5]);
    await correct({ use_by: day(45) });
    expect(await now()).toEqual([90, day(45), 250.5]);
    await correct({ amount_paid_usd: 0 });
    expect(await now()).toEqual([90, day(45), 0]);
    expect((await correct({})).isError).toBe(true);
  });

  it("names what added minutes are for, and refuses a purpose where none are added", async () => {
    const s = await school();
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    const correct = (args: object) => callTool(s.boss, "correct_hours", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, ...args });
    expect(wordsOf(await correct({ minutes: 120, purpose: "Essay" }))).toMatch(/^purpose: /);
    expect((await correct({ minutes: 180, purpose: "Essay", note: "Two drafts" })).isError).toBeFalsy();
    expect(await prisma.assignment.findFirstOrThrow({ where: { studentId: s.kid.id } })).toMatchObject({ purpose: "Essay", note: "Two drafts", minuteLimit: 60 });
  });

  it("does not call a correction made, undone and sent again made", async () => {
    const s = await school();
    const at = { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id };
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    await callTool(s.boss, "correct_hours", { ...at, minutes: 60 });
    await callTool(s.boss, "correct_hours", { ...at, minutes: 120 });
    const again = await callTool(s.boss, "correct_hours", { ...at, minutes: 60 });
    expect([again.isError, wordsOf(again)]).toEqual([true, expect.stringContaining("allow_repeat")]);
    expect(await held(s.kid.id)).toEqual({ Ann: 120 });
    expect((await callTool(s.boss, "correct_hours", { ...at, minutes: 60, allow_repeat: true })).isError).toBeFalsy();
    expect(await held(s.kid.id)).toEqual({ Ann: 60 });
  });

  it("gives and corrects once each when sent at once, and keeps both", async () => {
    const s = await school();
    const at = { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id };
    await Promise.all([
      callTool(s.boss, "grant_hours", { ...at, minutes: 60, use_by: day(30) }),
      callTool(s.boss, "grant_hours", { ...at, minutes: 30, use_by: day(30) }),
      callTool(s.boss, "grant_hours", { ...at, minutes: 30, use_by: day(30) }),
    ]);
    // The third is the second sent again.
    expect(await held(s.kid.id)).toEqual({ Ann: 90 });
    await Promise.all([callTool(s.boss, "correct_hours", { ...at, minutes: 200 }), callTool(s.boss, "correct_hours", { ...at, use_by: day(60) })]);
    expect(await prisma.hourAllocation.findFirstOrThrow({ where: { studentId: s.kid.id } })).toMatchObject({ minutes: 200, deadline: new Date(`${day(60)}T00:00:00.000Z`) });
  });

  it("asks for an amount nobody recorded rather than writing a zero", async () => {
    const s = await school({ tracksPayment: true });
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    const answer = await callTool(s.boss, "correct_hours", { student_id: s.kid.id, program_id: s.mine.id, mentor_id: s.ann.id, minutes: 60 });
    expect(wordsOf(answer)).toMatch(/^amount_paid_usd: Nothing is recorded/);
    expect(await held(s.kid.id)).toEqual({ Ann: 120 });
  });

  it("changes only hours that exist, and only for their admin", async () => {
    const s = await school();
    const args = { program_id: s.mine.id, mentor_id: s.ann.id, minutes: 30 };
    expect(wordsOf(await callTool(s.boss, "correct_hours", { ...args, student_id: s.kid.id }))).toContain("holds no such hours");
    expect(await held(s.kid.id)).toEqual({});
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    await allocation({ studentId: s.kid.id, minutes: 45 });
    await onlyForItsAdmin("correct_hours", s, args);
    await callTool(s.boss, "correct_hours", { ...args, student_id: s.kid.id, mentor_id: null });
    expect(await held(s.kid.id)).toEqual({ Ann: 120, unassigned: 30 });
  });
});

describe("transfer_hours", () => {
  it("moves what is unused, tells all three, and names both mentors' figures", async () => {
    const s = await school();
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    await session({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 30 });
    await assignment({ studentId: s.kid.id, mentorId: s.ann.id, purpose: "Essay" });
    const args = { program_id: s.mine.id, from_mentor_id: s.ann.id, to_mentor_id: s.bob.id, minutes: 90, move_open_plan_items: false };
    await onlyForItsAdmin("transfer_hours", s, args);
    expect((await callTool(s.boss, "transfer_hours", { ...args, student_id: s.kid.id, minutes: 91 })).isError).toBe(true);

    const answer = wordsOf(await callTool(s.boss, "transfer_hours", { ...args, student_id: s.kid.id }));
    expect(answer).toContain("Test Kid, Mine, Ann: 2h before, 30 min now");
    expect(answer).toContain("Test Kid, Mine, Bob: 0 min before, 1h 30m now");
    expect([await told(s.ann.id), await told(s.bob.id), await told(s.kid.userId)]).toEqual([1, 1, 1]);
    expect(await prisma.assignment.findFirstOrThrow()).toMatchObject({ mentorId: s.ann.id });
  });

  it("takes the open plan items when told to, and no mentor the person can't see", async () => {
    const s = await school();
    await allocation({ studentId: s.kid.id, minutes: 60 });
    await assignment({ studentId: s.kid.id, purpose: "Essay" });
    const move = (to_mentor_id: string) =>
      callTool(s.boss, "transfer_hours", {
        student_id: s.kid.id, program_id: s.mine.id, from_mentor_id: null, to_mentor_id, minutes: 60, move_open_plan_items: true,
      });
    const outsider = await mentor("Outsider");
    await pairing({ mentorId: outsider.id, programId: s.other.id });
    expect(wordsOf(await move(outsider.id))).toBe(wordsOf(await move("none")));
    expect((await move(s.bob.id)).isError).toBeFalsy();
    expect(await prisma.assignment.findFirstOrThrow()).toMatchObject({ mentorId: s.bob.id });
  });
});

describe("remove_hours", () => {
  it("removes one grant with its plan items, and says how many went", async () => {
    const s = await school();
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    await allocation({ studentId: s.kid.id, mentorId: s.bob.id, minutes: 60 });
    await assignment({ studentId: s.kid.id, mentorId: s.ann.id });
    await assignment({ studentId: s.kid.id, mentorId: s.bob.id });
    const args = { program_id: s.mine.id, mentor_id: s.ann.id };
    await onlyForItsAdmin("remove_hours", s, args);
    const answer = await callTool(s.boss, "remove_hours", { ...args, student_id: s.kid.id });
    expect(wordsOf(answer)).toContain("Test Kid, Mine, Ann: 2h before, removed");
    expect(answer.structuredContent).toMatchObject({ plan_items_deleted: 1 });
    expect(await held(s.kid.id)).toEqual({ Bob: 60 });
    expect(await prisma.assignment.findMany()).toMatchObject([{ mentorId: s.bob.id }]);
  });

  it("keeps hours a session was logged on, and doesn't take a bank for unassigned time", async () => {
    const s = await school({ hourBank: true });
    await allocation({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 120 });
    await session({ studentId: s.kid.id, mentorId: s.ann.id, minutes: 30 });
    await prisma.hourAllocation.create({ data: { studentId: s.kid.id, programId: s.mine.id, isBank: true, minutes: 600, deadline: inDays(30) } });
    const drop = (args: object) => callTool(s.boss, "remove_hours", { student_id: s.kid.id, program_id: s.mine.id, ...args });
    expect(wordsOf(await drop({ mentor_id: s.ann.id }))).toContain("logged sessions");
    expect(wordsOf(await drop({ mentor_id: null }))).toContain("holds no such hours");
    expect((await drop({ mentor_id: s.ann.id, hour_bank: true })).isError).toBe(true);
    expect(await held(s.kid.id)).toEqual({ Ann: 120, bank: 600 });
    expect((await drop({ mentor_id: null, hour_bank: true })).isError).toBeFalsy();
    expect(await held(s.kid.id)).toEqual({ Ann: 120 });
  });
});

describe("exchanges", () => {
  /** `ann` works in Mine and lends its student to Other. */
  async function lent() {
    const s = await school();
    const args = { student_id: s.kid.id, from_program_id: s.mine.id, to_program_id: s.other.id, minutes: 120, use_by: day(30), note: "Needs help" };
    const send = (user: User, extra: object = {}) => callTool(user, "send_student_on_exchange", { ...args, ...extra });
    return { ...s, send };
  }

  it("is sent by a mentor who works in the program, once", async () => {
    const s = await lent();
    const outsider = await mentor("Outsider");
    await pairing({ mentorId: outsider.id, programId: s.other.id });
    const none = wordsOf(await s.send(outsider, { student_id: "no-such-student" }));
    expect(none).toContain(NOTHING);
    expect(wordsOf(await s.send(outsider))).toBe(none);
    // A Leader opens the student's page and is offered nothing to send.
    expect(wordsOf(await s.send(s.reader))).toContain("could send them");
    expect(wordsOf(await s.send(s.ann, { use_by: day(-2) }))).toMatch(/^use_by: /);

    const answer = await s.send(s.ann);
    expect(answer.structuredContent).toMatchObject({ student: { name: "Test Kid" }, minutes_before: 0, minutes_after: 120, mentor: null });
    // They are there now, so their page no longer offers it.
    expect(wordsOf(await s.send(s.ann, { minutes: 60 }))).toMatch(/^to_program_id: /);
    expect(await prisma.programExchange.findMany()).toMatchObject([{ minutes: 120, sentById: s.ann.id }]);
  });

  it("is listed for both programs' staff and for whoever sent it, while nobody holds the time", async () => {
    const s = await lent();
    await s.send(s.ann);
    const { id } = await prisma.programExchange.findFirstOrThrow();
    const list = async (user: User, args = {}) => callTool(user, "list_exchanges", args);
    for (const [user, args] of [[s.stranger, {}], [s.ann, {}], [s.boss, { program_id: s.mine.id }], [s.stranger, { program_id: s.other.id }]] as const) {
      expect((await list(user, args)).structuredContent).toMatchObject({ total: 1, exchanges: [{ id, student: { name: "Test Kid" }, minutes_unallocated: 120 }] });
    }
    expect((await list(s.bob)).structuredContent).toMatchObject({ total: 0 });
    const theirs = wordsOf(await list(s.stranger, { program_id: s.mine.id }));
    expect(theirs).toContain(NOTHING);
    expect(wordsOf(await list(await platformAdmin(), { program_id: "none" }))).toBe(theirs);
    expect(wordsOf(await list(s.ann, { program_id: s.mine.id }))).toBe(theirs);

    // Given to a mentor there, it waits for nobody and leaves the list.
    const host = await mentor("Host");
    await pairing({ mentorId: host.id, programId: s.other.id });
    const over = { student_id: s.kid.id, program_id: s.other.id, mentor_id: host.id, minutes: 121, use_by: day(20) };
    expect(wordsOf(await callTool(s.stranger, "grant_hours", over))).toContain("on exchange for 2h");
    await callTool(s.stranger, "grant_hours", { ...over, minutes: 120 });
    expect((await list(s.stranger)).structuredContent).toMatchObject({ total: 0 });
  });

  it("is called off by those party to it, and says what the host loses", async () => {
    const s = await lent();
    await s.send(s.ann);
    const { id } = await prisma.programExchange.findFirstOrThrow();
    const host = await mentor("Host");
    await pairing({ mentorId: host.id, programId: s.other.id });
    await callTool(s.stranger, "grant_hours", { student_id: s.kid.id, program_id: s.other.id, mentor_id: host.id, minutes: 60, use_by: day(20), purpose: "Essay" });
    const off = (user: User, exchange_id = id) => callTool(user, "return_student_from_exchange", { exchange_id });
    const third = await admin("Third");
    await grant({ userId: third.id, programId: (await program("Third")).id });
    expect(wordsOf(await off(third))).toBe(wordsOf(await off(third, "none")));
    expect(wordsOf(await off(third))).toContain(NOTHING);
    // Works in the sending program, so sees it, and did not send them.
    expect(wordsOf(await off(s.bob))).toContain("only whoever sent them");
    expect(await prisma.programExchange.count({ where: { status: "OPEN" } })).toBe(1);

    const answer = await off(s.stranger);
    expect(wordsOf(answer)).toContain("Test Kid, Other, Host: 1h before, removed");
    expect(answer.structuredContent).toMatchObject({ minutes_promised_before: 120, minutes_promised_after: 0, plan_items_deleted: 1 });
    expect(await held(s.kid.id)).toEqual({});
  });

  it("tells the program that sent them the total and on whom it was, as its page does, and not who held how much", async () => {
    const s = await lent();
    await s.send(s.ann);
    const { id } = await prisma.programExchange.findFirstOrThrow();
    for (const [name, minutes] of [["Host One", 45], ["Host Two", 32]] as const) {
      const host = await mentor(name);
      await pairing({ mentorId: host.id, programId: s.other.id });
      await callTool(s.stranger, "grant_hours", { student_id: s.kid.id, program_id: s.other.id, mentor_id: host.id, minutes, use_by: day(20) });
    }
    const answer = await callTool(s.boss, "return_student_from_exchange", { exchange_id: id });
    expect(answer.isError).toBeUndefined();
    expect(answer.structuredContent).toMatchObject({ minutes_promised_before: 120, minutes_allocated_before: 77, held_by: ["Host One", "Host Two"] });
    expect(answer.structuredContent).not.toHaveProperty("hours");
    expect(wordsOf(answer)).toContain("1h 17m of it was on Host One, Host Two");
    expect(wordsOf(answer)).not.toMatch(/45|32/);
  });

  it("leaves whoever sent them only the reminder once the student is no longer theirs to open", async () => {
    const s = await lent();
    await s.send(s.ann);
    const { id } = await prisma.programExchange.findFirstOrThrow();
    const host = await mentor("Host");
    await pairing({ mentorId: host.id, programId: s.other.id });
    await callTool(s.stranger, "grant_hours", { student_id: s.kid.id, program_id: s.other.id, mentor_id: host.id, minutes: 50, use_by: day(20) });
    const list = async () => (await callTool(s.ann, "list_exchanges")).structuredContent!;
    expect(await list()).toMatchObject({ exchanges: [{ held_by: ["Host"], note: "Needs help", can_call_off: true }] });

    await prisma.mentorAssignment.deleteMany({ where: { mentorId: s.ann.id } });
    expect((await callTool(s.ann, "get_student", { student_id: s.kid.id })).isError).toBe(true);
    const { exchanges } = await list();
    expect(exchanges).toEqual([
      { id, student: { id: s.kid.id, name: "Test Kid" }, to: { id: s.other.id, name: "Other" }, open: true, use_by: day(30), minutes_unallocated: 70, can_call_off: false },
    ]);
    const off = (exchange_id: string) => callTool(s.ann, "return_student_from_exchange", { exchange_id });
    expect(wordsOf(await off(id))).toBe(wordsOf(await off("none")));
    expect(await prisma.programExchange.count({ where: { status: "OPEN" } })).toBe(1);
  });

  it("stays once a session was logged under it", async () => {
    const s = await lent();
    await s.send(s.ann);
    const { id } = await prisma.programExchange.findFirstOrThrow();
    const host = await mentor("Host");
    const logged = await session({ studentId: s.kid.id, mentorId: host.id, programId: s.other.id, minutes: 30 });
    await prisma.session.update({ where: { id: logged.id }, data: { exchangeId: id } });
    const answer = await callTool(s.ann, "return_student_from_exchange", { exchange_id: id });
    expect(answer.isError).toBe(true);
    expect(await prisma.programExchange.count({ where: { status: "OPEN" } })).toBe(1);
  });

  it("never lends a student the person can only see in another program", async () => {
    const s = await lent();
    await enroll({ studentId: s.kid.id, programId: s.other.id });
    const next = await program("Next");
    expect(wordsOf(await s.send(s.boss, { from_program_id: s.other.id, to_program_id: next.id }))).toMatch(/^from_program_id: /);
  });
});
