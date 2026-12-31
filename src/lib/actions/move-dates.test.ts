import { beforeEach, describe, expect, it, vi } from "vitest";

import { programStudents } from "@/app/programs/reads";
import { programTotals } from "@/lib/hours";
import { prisma } from "@/lib/prisma";
import { studentsWithHours } from "@/lib/queries";
import {
  byDay,
  byReason,
  byStudent,
  dayHeading,
  findByName,
  inView,
  studentCount,
  whoStays,
} from "@/lib/grant-dates";
import { dateRows, datesDue, dueFacts, listedDates, usualDates } from "@/lib/screens/program-dates";
import { programToday } from "@/lib/when";
import {
  DAY,
  admin,
  allocation,
  enroll,
  grant,
  mentor,
  pairing,
  platformAdmin,
  program,
  session,
  student,
} from "@/test/db";

/**
 * Moving many use-by dates at once keeps the rules of moving one
 * (`setMentorAllocation`), names whatever it leaves alone, and can be undone.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { moveDates, undoMoveDates } = await import("@/lib/actions/move-dates");
const { setMentorAllocation } = await import("@/lib/actions/students");

const today = () => new Date(`${programToday()}T00:00:00.000Z`);
const at = (days: number) => new Date(today().getTime() + days * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** A grant dated as the app dates them: a whole day, at UTC midnight. */
async function dated(
  opts: Parameters<typeof allocation>[0],
  days: number,
  extra: { isBank?: boolean; fromBankShare?: boolean; exchangeId?: string; deadlineStage?: string } = {}
) {
  const row = await allocation(opts);
  return prisma.hourAllocation.update({
    where: { id: row.id },
    data: { deadline: at(days), ...extra },
  });
}

type Grant = { id: string; deadline: Date };
function form(programId: string, to: Date, grants: Grant[]) {
  const data = new FormData();
  data.append("programId", programId);
  data.append("date", iso(to));
  for (const g of grants) data.append("grant", `${g.id}|${iso(g.deadline)}`);
  return data;
}
const move = (programId: string, days: number, grants: Grant[]) =>
  moveDates(null, form(programId, at(days), grants));
async function moved(programId: string, days: number, grants: Grant[]) {
  const result = await move(programId, days, grants);
  if (!result?.ok) throw new Error(result?.error ?? "no answer");
  return result;
}
async function undo(programId: string, raw: string | null) {
  const data = new FormData();
  data.append("programId", programId);
  data.append("undo", raw ?? "");
  return undoMoveDates(null, data);
}
const read = (id: string) => prisma.hourAllocation.findUniqueOrThrow({ where: { id } });
const dayOf = async (id: string) => iso((await read(id)).deadline);
const notices = (userId: string) =>
  prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

let prog: Awaited<ReturnType<typeof program>>;
let lead: Awaited<ReturnType<typeof admin>>;
let akmal: Awaited<ReturnType<typeof mentor>>;
beforeEach(async () => {
  prog = await program("Imkon");
  lead = await admin("Lead");
  await grant({ userId: lead.id, programId: prog.id });
  akmal = await mentor("Akmal");
  actor.value = lead;
});

describe("who may move dates", () => {
  async function refusedFor(user: { id: string } | null) {
    const s = await student({ programId: prog.id });
    const g = await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 0);
    const done = await moved(prog.id, 31, [g]);
    const again = await read(g.id);
    actor.value = user;
    expect(await move(prog.id, 60, [again])).toMatchObject({ ok: false });
    expect(await undo(prog.id, done.undo)).toMatchObject({ ok: false });
    expect(await dayOf(g.id)).toBe(iso(at(31)));
  }

  it.each(["LEADER", "SALES"])("not a %s grant, which only reads", async (role) => {
    const reader = await admin("Reader");
    await grant({ userId: reader.id, programId: prog.id, role });
    await refusedFor(reader);
  });
  it("not an admin of another program", async () => {
    const other = await admin("Other");
    await grant({ userId: other.id, programId: (await program("Other")).id });
    await refusedFor(other);
  });
  it("not a mentor of the program", async () => {
    await pairing({ mentorId: akmal.id, programId: prog.id });
    await refusedFor(akmal);
  });
  it("not a student, and not somebody signed out", async () => {
    const s = await student({ programId: prog.id });
    await refusedFor({ id: s.userId });
    actor.value = lead;
    await refusedFor(null);
  });
  it("a platform admin may, without a grant", async () => {
    const s = await student({ programId: prog.id });
    const g = await dated({ studentId: s.id, minutes: 60 }, 0);
    actor.value = await platformAdmin();
    expect((await moved(prog.id, 31, [g])).done).toHaveLength(1);
  });

  it("leaves a grant of another program alone and does not name it", async () => {
    const other = await program("Other");
    const s = await student({ programId: prog.id, name: "Secret Name" });
    await enroll({ studentId: s.id, programId: other.id });
    const mine = await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 0);
    const theirs = await dated(
      { studentId: s.id, programId: other.id, mentorId: akmal.id, minutes: 60 },
      0
    );
    const result = await moved(prog.id, 31, [mine, theirs]);
    expect(result.done.map((d) => d.id)).toEqual([mine.id]);
    expect(await dayOf(theirs.id)).toBe(iso(at(0)));

    const alone = await moved(prog.id, 31, [theirs]);
    expect(alone.done).toEqual([]);
    expect(JSON.stringify(alone.left)).not.toContain("Secret Name");
    // Nor can its date be put "back" through this program.
    const forged = JSON.stringify([{ id: theirs.id, from: iso(at(-9)), to: iso(at(0)), stage: null }]);
    expect(await undo(prog.id, forged)).toMatchObject({ ok: false });
    expect(await dayOf(theirs.id)).toBe(iso(at(0)));
  });
});

describe("what a move writes", () => {
  it("the date, a fresh reminder stage and a line in Changes, and nothing else", async () => {
    const s = await student({ programId: prog.id });
    const g = await dated(
      { studentId: s.id, mentorId: akmal.id, minutes: 240, amountPaid: 50 },
      -3,
      { deadlineStage: "PASSED_SENT" }
    );
    await moved(prog.id, 31, [g]);
    expect(await read(g.id)).toMatchObject({
      deadline: at(31),
      deadlineStage: null,
      minutes: 240,
      amountPaid: 50,
      fromBankShare: false,
    });
    const changes = await prisma.studentChange.findMany();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      studentId: s.id,
      kind: "DEADLINE",
      programId: prog.id,
      mentorId: akmal.id,
      changedById: lead.id,
      oldValue: iso(at(-3)),
      newValue: iso(at(31)),
    });
    expect(await prisma.hourAllotmentChange.count()).toBe(0);
    expect(await prisma.assignment.count()).toBe(0);
  });

  it("one notice for each student, naming every mentor, with the program when they have two", async () => {
    const bek = await mentor("Bek");
    const two = await student({ programId: prog.id });
    await enroll({ studentId: two.id, programId: (await program("Other")).id });
    const one = await student({ programId: prog.id });
    await moved(prog.id, 31, [
      await dated({ studentId: two.id, programId: prog.id, mentorId: akmal.id, minutes: 60 }, 0),
      await dated({ studentId: two.id, programId: prog.id, mentorId: bek.id, minutes: 60 }, 0),
      await dated({ studentId: one.id, minutes: 60 }, 0),
    ]);
    const [forTwo, forOne] = [await notices(two.userId), await notices(one.userId)];
    expect(forTwo).toHaveLength(1);
    expect(forTwo[0].message).toMatch(/your time in Imkon with (Akmal and Bek|Bek and Akmal) was updated to/);
    expect(forOne.map((n) => n.message)).toEqual([
      expect.stringMatching(/^The deadline for your time was updated to /),
    ]);
  });

  it("the same row, line and notice as the student's own form writes", async () => {
    const [a, b] = [await student({ programId: prog.id }), await student({ programId: prog.id })];
    const viaForm = await dated({ studentId: a.id, mentorId: akmal.id, minutes: 60 }, 0);
    const viaList = await dated({ studentId: b.id, mentorId: akmal.id, minutes: 60 }, 0);
    const data = new FormData();
    for (const [k, v] of Object.entries({
      studentProfileId: a.id,
      programId: prog.id,
      mentorId: akmal.id,
      minutes: "60",
      deadline: iso(at(31)),
    })) data.append(k, v);
    expect(await setMentorAllocation(null, data)).toMatchObject({ ok: true });
    await moved(prog.id, 31, [viaList]);

    const bare = (o: object) =>
      Object.fromEntries(
        Object.entries(o).filter(([k]) => !["id", "studentId", "userId", "createdAt", "updatedAt"].includes(k))
      );
    expect(bare(await read(viaForm.id))).toEqual(bare(await read(viaList.id)));
    const [x, y] = await prisma.studentChange.findMany();
    expect(bare(x)).toEqual(bare(y));
    expect(bare((await notices(a.userId))[0])).toEqual(bare((await notices(b.userId))[0]));
  });
});

describe("what stays as it is", () => {
  async function visitor(name: string, until: number) {
    const home = await program("Home");
    const s = await student({ programId: home.id, name });
    const x = await prisma.programExchange.create({
      data: {
        studentId: s.id,
        fromProgramId: home.id,
        toProgramId: prog.id,
        minutes: 420,
        deadline: at(until),
        sentById: lead.id,
      },
    });
    const e = await enroll({ studentId: s.id, programId: prog.id });
    await prisma.studentEnrollment.update({ where: { id: e.id }, data: { exchangeId: x.id } });
    return dated(
      { studentId: s.id, programId: prog.id, mentorId: akmal.id, minutes: 420 },
      0,
      { exchangeId: x.id }
    );
  }

  it("time on an exchange past the exchange's own end, by name; the others go", async () => {
    const lent = await visitor("Visitor", 15);
    const own = await dated({ studentId: (await student({ programId: prog.id })).id, minutes: 60 }, 0);
    const result = await moved(prog.id, 31, [lent, own]);
    expect(result.done.map((d) => d.id)).toEqual([own.id]);
    expect(result.left).toEqual([
      expect.objectContaining({ student: "Visitor", why: expect.stringContaining("The exchange runs out on") }),
    ]);
    expect(await dayOf(lent.id)).toBe(iso(at(0)));
    // Up to its last day it moves.
    expect((await moved(prog.id, 15, [lent])).done).toHaveLength(1);
  });

  it("time given out of a bank past the bank's end, unless the bank moves with it", async () => {
    const s = await student({ programId: prog.id });
    const share = await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 0, { fromBankShare: true });
    const bank = await dated({ studentId: s.id, minutes: 300 }, 0, { isBank: true });
    const alone = await moved(prog.id, 31, [share]);
    expect(alone.left[0].why).toContain("Their hour bank runs out on");
    const both = await moved(prog.id, 31, [share, bank]);
    expect(both.done).toHaveLength(2);
    expect(both.students).toBe(1);
  });

  it("one mentor's hours of a student whose others move, with one notice", async () => {
    const s = await student({ programId: prog.id, name: "Three Mentors" });
    const left = await mentor("Left");
    const grants = [
      await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 0),
      await dated({ studentId: s.id, mentorId: (await mentor("Bek")).id, minutes: 60 }, 0),
      await dated({ studentId: s.id, mentorId: left.id, minutes: 60 }, 0),
    ];
    await prisma.user.update({ where: { id: left.id }, data: { status: "ARCHIVED" } });
    const result = await moved(prog.id, 31, grants);
    expect(result.students).toBe(1);
    expect(result.done.map((d) => d.whose).sort()).toEqual(["Akmal", "Bek"]);
    expect(result.left).toMatchObject([
      { studentId: s.id, student: "Three Mentors", whose: "Left", why: expect.stringContaining("Left is archived") },
    ]);
    expect(whoStays(result.done, result.left)).toBe("Part of the hours keeps its date");
    expect(await dayOf(grants[2].id)).toBe(iso(at(0)));
    expect(await notices(s.userId)).toHaveLength(1);
  });

  it("an archived student's, and an archived mentor's", async () => {
    const s = await student({ programId: prog.id, name: "Gone" });
    const g = await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 0);
    await prisma.user.update({ where: { id: s.userId }, data: { status: "ARCHIVED" } });
    const other = await dated(
      { studentId: (await student({ programId: prog.id })).id, mentorId: (await mentor("Left")).id, minutes: 60 },
      0
    );
    await prisma.user.updateMany({ where: { name: "Left" }, data: { status: "ARCHIVED" } });
    const result = await moved(prog.id, 31, [g, other]);
    expect(result.done).toEqual([]);
    expect(result.undo).toBeNull();
    expect(result.left.map((l) => l.why).sort()).toEqual([
      "Left is archived. Move this time to another mentor instead.",
      "This student is archived. Restore them before changing their time.",
    ]);
    expect(await notices(s.userId)).toEqual([]);
  });

  it("a date that is already the chosen one or later: never backwards", async () => {
    const s = await student({ programId: prog.id });
    const later = await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 12);
    const same = await dated({ studentId: s.id, minutes: 60 }, 5);
    const result = await moved(prog.id, 5, [later, same]);
    expect(result.done).toEqual([]);
    expect(result.left.map((l) => l.why.slice(0, 13)).sort()).toEqual(["Already ends l", "Already ends o"].map((w) => w.slice(0, 13)));
    expect(await dayOf(later.id)).toBe(iso(at(12)));
  });

  it("a grant somebody else moved, or used up, since the page was read", async () => {
    const s = await student({ programId: prog.id, name: "Busy" });
    const g = await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 0);
    await prisma.hourAllocation.update({ where: { id: g.id }, data: { deadline: at(90) } });
    const spent = await dated({ studentId: s.id, mentorId: (await mentor("Bek")).id, minutes: 60 }, 0);
    await session({ studentId: s.id, mentorId: spent.mentorId!, minutes: 60 });
    const result = await moved(prog.id, 120, [g, spent]);
    expect(result.done).toEqual([]);
    expect(result.left.map((l) => l.student)).toEqual(["Busy", "Busy"]);
    expect(result.left.map((l) => l.why).join()).toContain("Somebody else changed this date to");
    expect(await dayOf(g.id)).toBe(iso(at(90)));
  });

  it("everything, for a day that has gone, no day or no rows", async () => {
    const g = await dated({ studentId: (await student({ programId: prog.id })).id, minutes: 60 }, -5);
    expect(await move(prog.id, -1, [g])).toMatchObject({ ok: false });
    expect(await move(prog.id, 31, [])).toMatchObject({ ok: false });
    const none = form(prog.id, at(1), [g]);
    none.set("date", "");
    expect(await moveDates(null, none)).toMatchObject({ ok: false });
    expect(await dayOf(g.id)).toBe(iso(at(-5)));
  });
});

describe("undo", () => {
  it("puts back each own date and reminder stage, writes it down and corrects the notice", async () => {
    const [a, b] = [await student({ programId: prog.id }), await student({ programId: prog.id })];
    const x = await dated({ studentId: a.id, mentorId: akmal.id, minutes: 60 }, 0, { deadlineStage: "UPCOMING_SENT" });
    const y = await dated({ studentId: a.id, minutes: 60 }, -8, { deadlineStage: "PASSED_SENT" });
    const z = await dated({ studentId: b.id, mentorId: akmal.id, minutes: 60 }, 4);
    const { undo: way } = await moved(prog.id, 31, [x, y, z]);
    const result = await undo(prog.id, way);
    expect(result).toMatchObject({ ok: true, did: "undone", students: 2, left: [], undo: null });
    for (const g of [x, y, z]) {
      expect(await read(g.id)).toMatchObject({ deadline: g.deadline, deadlineStage: g.deadlineStage });
    }
    expect(await prisma.studentChange.count()).toBe(6);
    expect(await prisma.studentChange.count({ where: { oldValue: iso(at(31)) } })).toBe(3);
    const said = await notices(a.userId);
    expect(said).toHaveLength(2);
    expect(said[1].message).toMatch(/was taken back\. It is again .+ for your time and .+ for your time with Akmal\.$/);
    // Once.
    expect(await undo(prog.id, way)).toMatchObject({ ok: true, done: [] });
    expect(await notices(a.userId)).toHaveLength(2);
  });

  it("leaves a date somebody moved again", async () => {
    const g = await dated({ studentId: (await student({ programId: prog.id })).id, minutes: 60 }, 0);
    const { undo: way } = await moved(prog.id, 31, [g]);
    await prisma.hourAllocation.update({ where: { id: g.id }, data: { deadline: at(60) } });
    expect(await undo(prog.id, way)).toMatchObject({ ok: true, done: [], left: [{ id: g.id }] });
    expect(await dayOf(g.id)).toBe(iso(at(60)));
  });

  it("takes back only a move this person made here, within the day", async () => {
    const g = await dated({ studentId: (await student({ programId: prog.id })).id, minutes: 60 }, 0);
    const forged = JSON.stringify([{ id: g.id, from: iso(at(-40)), to: iso(at(0)), stage: null }]);
    expect(await undo(prog.id, forged)).toMatchObject({ ok: true, done: [] });
    const { undo: way } = await moved(prog.id, 31, [g]);
    const second = await admin("Second");
    await grant({ userId: second.id, programId: prog.id });
    actor.value = second;
    expect(await undo(prog.id, way)).toMatchObject({ ok: true, done: [] });
    actor.value = lead;
    await prisma.studentChange.updateMany({ data: { createdAt: new Date(Date.now() - 2 * DAY) } });
    expect(await undo(prog.id, way)).toMatchObject({ ok: true, done: [] });
    expect(await dayOf(g.id)).toBe(iso(at(31)));
    for (const junk of [null, "[]", "{}", "[1]", '[{"id":"x","from":"no","to":"no"}]']) {
      expect(await undo(prog.id, junk)).toMatchObject({ ok: false });
    }
  });
});

describe("the list", () => {
  it("holds exactly the unused hours the program's card counts as expired", async () => {
    const other = await program("Other");
    const bek = await mentor("Bek");
    const a = await student({ programId: prog.id });
    await enroll({ studentId: a.id, programId: other.id });
    // Partly used, and drawn in another program by the same mentor.
    await dated({ studentId: a.id, programId: prog.id, mentorId: akmal.id, minutes: 100 }, -2);
    await session({ studentId: a.id, programId: prog.id, mentorId: akmal.id, minutes: 30 });
    await session({ studentId: a.id, programId: other.id, mentorId: akmal.id, minutes: 45 });
    await session({ studentId: a.id, programId: prog.id, mentorId: akmal.id, minutes: 20, withinPlan: false });
    await dated({ studentId: a.id, programId: other.id, mentorId: akmal.id, minutes: 500 }, -2);
    // A bank is drawn by its own meetings, not by a mentor's; the pool by none.
    const b = await student({ programId: prog.id });
    await dated({ studentId: b.id, minutes: 300 }, -45, { isBank: true });
    await session({ studentId: b.id, mentorId: bek.id, minutes: 60, fromBank: true });
    await session({ studentId: b.id, mentorId: akmal.id, minutes: 15 });
    await dated({ studentId: (await student({ programId: prog.id })).id, minutes: 80 }, -30);
    // Out: used up, ending later than two weeks, archived.
    const c = await student({ programId: prog.id });
    await dated({ studentId: c.id, mentorId: akmal.id, minutes: 60 }, -1);
    await session({ studentId: c.id, mentorId: akmal.id, minutes: 60 });
    await dated({ studentId: c.id, mentorId: bek.id, minutes: 60 }, 15);
    await dated({ studentId: c.id, minutes: 40 }, 14);
    const gone = await student({ programId: prog.id });
    await dated({ studentId: gone.id, minutes: 999 }, -1);
    await prisma.user.update({ where: { id: gone.userId }, data: { status: "ARCHIVED" } });

    const now = new Date();
    const roster = await studentsWithHours(
      { enrollments: { some: { programId: prog.id } } },
      { now, programIds: [prog.id] }
    );
    const rows = listedDates(await dateRows(roster, prog.id, now));
    const of = (group: string) => rows.filter((r) => r.group === group).map((r) => r.unused);
    expect(of("soon")).toEqual([40]);
    expect(of("ended")).toEqual([70, 80]);
    expect(of("earlier")).toEqual([240]);
    const ended = [...of("ended"), ...of("earlier")].reduce((x, y) => x + y, 0);
    expect(ended).toBe(programTotals(roster).forfeited);
    expect(datesDue(roster, prog.id, now)).toEqual({ soon: 1, ended: 2, near: false });
    // What the page itself reads is this same roster.
    expect(programTotals(await programStudents(prog.id)).forfeited).toBe(ended);
  });

  it("stands under its dates: the next to end first, the last to have ended first", async () => {
    for (const d of [3, 0, -5, 3, -1, -40, 1, -5]) {
      await dated({ studentId: (await student({ programId: prog.id })).id, minutes: 60 }, d);
    }
    const now = new Date();
    const roster = await studentsWithHours({}, { now, programIds: [prog.id] });
    const rows = listedDates(await dateRows(roster, prog.id, now));
    const groups = (of: string) =>
      byDay(rows.filter((r) => r.group === of)).map((g) => [g.day, g.rows.length]);
    expect(groups("soon")).toEqual([[iso(at(0)), 1], [iso(at(1)), 1], [iso(at(3)), 2]]);
    expect(groups("ended")).toEqual([[iso(at(-1)), 1], [iso(at(-5)), 2]]);
    expect(groups("earlier")).toEqual([[iso(at(-40)), 1]]);
    expect(byDay([])).toEqual([]);
  });

  it("says each date and how near it is, and only today and tomorrow strongly", () => {
    const said = (day: string) => dayHeading(new Date(`${day}T00:00:00.000Z`), "2026-12-31");
    expect(said("2026-12-31")).toMatchObject({ text: "Today, December 31", near: true });
    expect(said("2027-01-01")).toMatchObject({ text: "Tomorrow, January 1", short: "Tomorrow, January 1", near: true });
    expect(said("2027-01-03")).toMatchObject({ text: "In 3 days, January 3", short: "January 3", near: false });
    expect(said("2026-12-30")).toMatchObject({ text: "Yesterday, December 30", near: false });
    expect(said("2026-12-26")).toMatchObject({ text: "5 days ago, December 26", short: "December 26", near: false });
    // Long ago the year is told whenever it is not this one.
    expect(said("2024-12-31").text).toBe("730 days ago, December 31, 2024");
  });

  it("gives a reason once, over everybody it holds for", () => {
    const left = [{ id: "a", why: "x" }, { id: "b", why: "y" }, { id: "c", why: "x" }];
    expect(byReason(left).map((g) => [g.why, g.rows.map((r) => r.id)])).toEqual([
      ["x", ["a", "c"]],
      ["y", ["b"]],
    ]);
  });

  it("is spoken of on the program's page as two facts that each stand alone", () => {
    const said = (soon: number, ended: number, near = false) =>
      dueFacts({ soon, ended, near }).map((f) => (f.near ? `! ${f.text}` : f.text));
    expect(said(32, 9, true)).toEqual(["! 32 students end in 14 days", "9 ended in the last 30"]);
    expect(said(1, 0)).toEqual(["1 student ends in 14 days"]);
    expect(said(0, 10)).toEqual(["10 students ended in the last 30 days"]);
    expect(said(0, 0)).toEqual([]);
  });

  it("counts a student once, and speaks up when hours end today or tomorrow", async () => {
    const bek = await mentor("Bek");
    const s = await student({ programId: prog.id, name: "Two Dates" });
    await dated({ studentId: s.id, mentorId: akmal.id, minutes: 60 }, 5);
    await dated({ studentId: s.id, mentorId: bek.id, minutes: 60 }, 5);
    await dated({ studentId: s.id, minutes: 60 }, 9);
    const other = await student({ programId: prog.id, name: "One Date" });
    const spent = await dated({ studentId: other.id, mentorId: akmal.id, minutes: 60 }, 5);
    const read = async () => {
      const now = new Date();
      const roster = await studentsWithHours({}, { now, programIds: [prog.id] });
      return { rows: listedDates(await dateRows(roster, prog.id, now)), due: datesDue(roster, prog.id, now) };
    };
    const { rows, due } = await read();
    expect(due).toEqual({ soon: 2, ended: 0, near: false });
    // The filter's count is the program page's.
    expect(studentCount(rows)).toBe(due.soon);
    const shape = byDay(rows).map((g) =>
      [...byStudent(g.rows).values()].map((own) => [own[0].student.name, own.length])
    );
    expect(shape).toEqual([[["One Date", 1], ["Two Dates", 2]], [["Two Dates", 1]]]);

    await dated({ studentId: s.id, mentorId: (await mentor("Cam")).id, minutes: 60 }, 1);
    expect((await read()).due).toEqual({ soon: 2, ended: 0, near: true });
    // Nothing unused is left on it, so its day is no reason to hurry.
    await prisma.hourAllocation.updateMany({ where: { mentorId: (await prisma.user.findFirstOrThrow({ where: { name: "Cam" } })).id }, data: { deadline: at(5) } });
    await prisma.hourAllocation.update({ where: { id: spent.id }, data: { deadline: at(0) } });
    await session({ studentId: other.id, mentorId: akmal.id, minutes: 60 });
    expect((await read()).due).toEqual({ soon: 1, ended: 0, near: false });
  });

  it("two students of one name stay two", () => {
    const same = [{ studentId: "a", n: 1 }, { studentId: "b", n: 2 }, { studentId: "a", n: 3 }];
    expect([...byStudent(same)].map(([id, own]) => [id, own.map((r) => r.n)])).toEqual([["a", [1, 3]], ["b", [2]]]);
    expect(studentCount(same)).toBe(2);
  });

  it("is searched by both names, and a mentor finds only their own hours", () => {
    const row = (id: string, name: string | null, by: string | null) => ({
      id, student: { name, email: `${id}@mail.com` }, mentor: by ? { name: by } : null,
    });
    const rows = [
      row("1", "Jamshid Rahmonov", "Sarvar Alimov"),
      row("2", "Jamshid Rahmonov", null),
      row("3", "Jamshid Alimov", "Akmal Karimov"),
      row("4", "Oʻtkir Gʻaniyev", "Akmal Karimov"),
      row("5", null, null),
    ];
    const of = (q: string) => findByName(rows, q).map((r) => r.id);
    expect(of("jamshid")).toEqual(["1", "2", "3"]);
    expect(of("  AKMAL  kar ")).toEqual(["3", "4"]);
    expect(of("sarvar")).toEqual(["1"]);
    // Both words in one name: not Jamshid Rahmonov, whose mentor is an Alimov.
    expect(of("Jamshid Alimov")).toEqual(["3"]);
    expect(of("o'tkir g'aniyev")).toEqual(["4"]);
    expect(of("otkir")).toEqual(["4"]);
    expect(of("5@mail")).toEqual(["5"]);
    expect(of("nobody")).toEqual([]);
    expect(of("  ")).toHaveLength(5);
  });

  it("acts only on ticks in view: not those of another list or hidden by a search", () => {
    const row = (id: string, name: string, by: string, group: "soon" | "ended") => ({
      id, group, student: { name, email: "" }, mentor: { name: by },
    });
    const rows = [
      row("1", "Abbos", "Akmal", "soon"),
      row("2", "Abbos", "Bek", "soon"),
      row("3", "Charos", "Bek", "soon"),
      row("4", "Diyor", "Bek", "ended"),
    ];
    const ticked = new Set(["1", "2", "4"]);
    const see = (query: string, group: "soon" | "ended" = "soon") => {
      const { shown, picked } = inView(rows, { group, query, ticked });
      return [shown.map((r) => r.id), picked.map((r) => r.id)];
    };
    expect(see("")).toEqual([["1", "2", "3"], ["1", "2"]]);
    expect(see("bek")).toEqual([["2", "3"], ["2"]]);
    expect(see("charos")).toEqual([["3"], []]);
    expect(see("", "ended")).toEqual([["4"], ["4"]]);
    expect(see("abbos", "ended")).toEqual([[], []]);
  });

  it("says who stays, and who only in part", () => {
    const of = (...ids: string[]) => ids.map((studentId) => ({ studentId }));
    expect(whoStays(of("a", "b"), [])).toBeNull();
    expect(whoStays(of("a"), of("b", "b"))).toBe("1 student keeps their date");
    expect(whoStays(of("a", "a"), of("a"))).toBe("Part of the hours keeps its date");
    expect(whoStays(of("a", "b"), of("a"))).toBe("1 of them keeps their date on part of the hours");
    expect(whoStays(of("a"), of("a", "b", "c"))).toBe("3 students keep their date, 1 of them on part of the hours");
  });

  it("offers dates used more than once, past the two weeks", async () => {
    const s = async (days: number) =>
      dated({ studentId: (await student({ programId: prog.id })).id, minutes: 60 }, days);
    for (const d of [0, 0, 7, 7, 31, 31, 59, 59, 59, 20]) await s(d);
    const now = new Date();
    const roster = await studentsWithHours({}, { now, programIds: [prog.id] });
    expect(usualDates(roster, prog.id, now)).toEqual([iso(at(31)), iso(at(59))]);
  });
});
