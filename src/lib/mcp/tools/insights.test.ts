import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import { admin, allocation, grant, level, mentor, pairing, program, session, student } from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

type Person = Awaited<ReturnType<typeof admin>>;
type Json = Record<string, unknown>;

const read = async (user: Person, tool: string, args: Json = {}) => {
  const result = await callTool(user, tool, args);
  expect(result.isError, wordsOf(result)).not.toBe(true);
  return result.structuredContent as Record<string, Json[] & Json & string>;
};
const refusal = async (user: Person, tool: string, args: Json = {}) => {
  const result = await callTool(user, tool, args);
  expect(result.isError, wordsOf(result)).toBe(true);
  return wordsOf(result);
};

/** Two programs with a mentor each, an admin of each, and one student each. */
async function setUp() {
  const [p, other] = [await program("Global Admissions"), await program("Research")];
  const [boss, leader, neighbour, sales] = [await admin(), await admin(), await admin(), await admin()];
  await grant({ userId: boss.id, programId: p.id });
  await grant({ userId: leader.id, programId: p.id, role: "LEADER" });
  await grant({ userId: neighbour.id, programId: other.id });
  await grant({ userId: sales.id, programId: p.id, role: "SALES" });
  const [ann, ben] = [await mentor("Mentor Ann"), await mentor("Mentor Ben")];
  await pairing({ mentorId: ann.id, programId: p.id });
  await pairing({ mentorId: ben.id, programId: other.id });
  const [kid, friend] = [await student({ programId: p.id, name: "Kid One" }), await student({ programId: other.id, name: "Kid Two" })];
  const kidUser = await prisma.user.findUniqueOrThrow({ where: { id: kid.userId } });
  return { p, other, boss, leader, neighbour, sales, ann, ben, kid, friend, kidUser };
}

const rated = (id: string, studentRating: number, studentNote: string) =>
  prisma.session.update({ where: { id }, data: { studentRating, studentNote, studentAnsweredAt: new Date() } });

describe("get_hours_analytics", () => {
  // Today for the meetings and the end of the window, so a new year between the two breaks nothing.
  const TODAY = programToday(new Date());
  const LATELY = { from: new Date(Date.parse(TODAY) - 5 * 86_400_000).toISOString().slice(0, 10), to: TODAY };

  async function logged() {
    const all = await setUp();
    const { ann, ben, kid, friend } = all;
    await allocation({ studentId: kid.id, mentorId: ann.id, minutes: 600 });
    await session({ studentId: kid.id, mentorId: ann.id, minutes: 60 });
    await session({ studentId: kid.id, mentorId: ann.id, minutes: 30, withinPlan: false });
    await session({ studentId: kid.id, mentorId: ann.id, minutes: 45, attended: false });
    await session({ studentId: friend.id, mentorId: ben.id, minutes: 200 });
    await prisma.session.updateMany({ data: { date: new Date(TODAY) } });
    return all;
  }

  it("adds up the whole school in minutes, missed time apart, and never names a student", async () => {
    const { boss, ann, ben, p } = await logged();
    const got = await read(boss, "get_hours_analytics", LATELY);
    expect(got.totals).toMatchObject({
      hours_minutes: 290,
      in_plan_minutes: 260,
      extra_minutes: 30,
      missed_minutes: 45,
      sessions: 4,
      missed_sessions: 1,
      students: 2,
      mentors: 2,
    });
    expect(got.mentors).toMatchObject([
      { mentor_id: ben.id, rank: 1, hours_minutes: 200 },
      { mentor_id: ann.id, rank: 2, hours_minutes: 90 },
    ]);
    expect(got.programs.find((x: Json) => x.program_id === p.id)).toMatchObject({ hours_minutes: 90, granted_minutes: 600 });
    expect(got.grant_to_date).toMatchObject({ granted_minutes: 600 });
    expect(JSON.stringify(got)).not.toMatch(/Kid|@/);
  });

  it("narrows to a program and to a mentor, and pages the mentors by name", async () => {
    const { boss, ann, p } = await logged();
    expect((await read(boss, "get_hours_analytics", { ...LATELY, program_id: p.id })).totals).toMatchObject({ hours_minutes: 90 });
    const one = await read(boss, "get_hours_analytics", { ...LATELY, mentor_id: ann.id });
    expect(one.totals).toMatchObject({ hours_minutes: 90, missed_minutes: 45 });
    expect(one.grant_to_date).toBeUndefined();
    // Second of the school still, when the list is narrowed to her name.
    expect((await read(boss, "get_hours_analytics", { ...LATELY, search: "ann" })).mentors).toMatchObject([{ rank: 2, name: "Mentor Ann" }]);
    expect(await read(boss, "get_hours_analytics", { ...LATELY, limit: 1 })).toMatchObject({ mentors_total: 2, next_offset: 1 });
  });

  it("gives a mentor the hours of everybody and nobody's place or rating", async () => {
    const { ann, ben } = await logged();
    const s = await prisma.session.findFirstOrThrow({ where: { mentorId: ben.id } });
    await rated(s.id, 2, "Late");
    const got = await read(ann, "get_hours_analytics", LATELY);
    expect(got.mentors.map((m: Json) => [m.name, m.rank])).toEqual([
      ["Mentor Ben", undefined],
      ["Mentor Ann", undefined],
    ]);
    const self = await read(ann, "get_hours_analytics", { ...LATELY, mentor_id: "me" });
    expect(self.mentor).toEqual({ mentor_id: ann.id, name: "Mentor Ann" });
    expect((await read(ann, "get_hours_analytics", { ...LATELY, mentor_id: ben.id })).mentor).toEqual({ mentor_id: ben.id, name: "Mentor Ben" });
  });

  it("gives staff the rating of a mentor whose ratings they read, and none from another program", async () => {
    const { ann, boss, neighbour } = await logged();
    const s = await prisma.session.findFirstOrThrow({ where: { mentorId: ann.id } });
    await rated(s.id, 4, "Good");
    const about = { ...LATELY, mentor_id: ann.id };
    expect((await read(boss, "get_hours_analytics", about)).mentor).toMatchObject({ rating: { average: 4, count: 1 } });
    expect((await read(neighbour, "get_hours_analytics", about)).mentor).toMatchObject({ rating: { average: null, count: 0 } });
  });

  it("answers somebody of one institute about its levels, and about the school when asked", async () => {
    const { ann, p, kid } = await logged();
    await prisma.program.update({ where: { id: p.id }, data: { space: "INSTITUTE", spaceName: "The Institute" } });
    const l = await level({ programId: p.id, name: "Emerging" });
    await prisma.studentEnrollment.updateMany({ where: { studentId: kid.id }, data: { levelId: l.id } });
    const inside = await read(ann, "get_hours_analytics", LATELY);
    expect(inside.about).toMatchObject({ frame: "institute", institute: "The Institute", programs_are: "levels" });
    expect(inside.programs).toMatchObject([{ program_id: l.id, name: "Emerging", hours_minutes: 90 }]);
    const school = await read(ann, "get_hours_analytics", { ...LATELY, whole_school: true });
    expect(school).toMatchObject({ about: { frame: "school" }, totals: { hours_minutes: 290 } });
  });

  it("says what is wrong with the days and the ids", async () => {
    const { boss } = await setUp();
    for (const [args, field] of [
      [{ from: "2026-01-01" }, "to"],
      [{ from: "2026-02-01", to: "2026-01-01" }, "from"],
      [{ from: "2026-01-01", to: "2026-02-01", month: 1 }, "from"],
      [{ year: 2099 }, "year"],
      [{ program_id: "nope" }, "program_id"],
      [{ mentor_id: "nope" }, "mentor_id"],
    ] as const) {
      expect(await refusal(boss, "get_hours_analytics", args)).toMatch(new RegExp(`^${field}: `));
    }
  });

  it("turns a student away, one who also mentors included", async () => {
    const { kidUser, p } = await logged();
    await refusal(kidUser, "get_hours_analytics");
    await pairing({ mentorId: kidUser.id, programId: p.id });
    await refusal(kidUser, "get_hours_analytics");
  });
});

describe("list_ratings", () => {
  async function withRatings() {
    const all = await setUp();
    const { ann, ben, kid, friend } = all;
    const s = await session({ studentId: kid.id, mentorId: ann.id, minutes: 60 });
    await rated(s.id, 5, "Very clear");
    await prisma.mentorFeedback.create({ data: { studentId: kid.id, mentorId: ann.id, rating: 2, comment: "Often late" } });
    await prisma.mentorFeedback.create({ data: { studentId: friend.id, mentorId: ben.id, rating: 1, comment: "Elsewhere" } });
    return all;
  }

  it("gives an admin their programs' and names the writer", async () => {
    const { boss, ann, kid } = await withRatings();
    const summary = await read(boss, "list_ratings");
    expect(summary).toMatchObject({ whose: "programs", count: 2, average: 3.5, stars: { "2": 1, "5": 1 } });
    expect(summary.mentors).toMatchObject([{ mentor_id: ann.id, average: 3.5, count: 2 }]);
    const written = await read(boss, "list_ratings", { part: "written" });
    expect(written.ratings).toMatchObject([{ rating: 2, comment: "Often late", mentor: { name: "Mentor Ann" }, student: { user_id: kid.userId, name: "Kid One" } }]);
    const meetings = await read(boss, "list_ratings", { part: "meetings" });
    expect(meetings.ratings).toMatchObject([{ rating: 5, note: "Very clear", student: { name: "Kid One" }, program: "Global Admissions" }]);
    expect(JSON.stringify([summary, written, meetings])).not.toMatch(/Elsewhere|Mentor Ben|@/);
  });

  it("names no writer of a written rating to a leader", async () => {
    const { leader } = await withRatings();
    const written = await read(leader, "list_ratings", { part: "written" });
    expect(written.ratings).toMatchObject([{ comment: "Often late", student: null }]);
    expect(JSON.stringify(written)).not.toContain("Kid One");
  });

  it("narrows by stars and by mentor, and answers a mentor from elsewhere as nobody", async () => {
    const { boss, ann, ben, other } = await withRatings();
    expect((await read(boss, "list_ratings", { part: "written", stars_min: 3 })).total).toBe(0);
    expect((await read(boss, "list_ratings", { part: "written", stars_max: 2, mentor_id: ann.id })).total).toBe(1);
    expect(await refusal(boss, "list_ratings", { mentor_id: ben.id })).toBe(await refusal(boss, "list_ratings", { mentor_id: "nope" }));
    expect(await refusal(boss, "list_ratings", { program_id: other.id })).toBe(await refusal(boss, "list_ratings", { program_id: "nope" }));
    await refusal(boss, "list_ratings", { stars_min: 4, stars_max: 2 });
  });

  it("gives a mentor their own, anonymous, with meetings as a number only", async () => {
    const { ann } = await withRatings();
    const own = await read(ann, "list_ratings", { part: "written" });
    expect(own).toMatchObject({ whose: "own", average: 3.5, count: 2, meetings: { count: 1 }, ratings: [{ rating: 2, comment: "Often late" }] });
    expect(JSON.stringify(own)).not.toMatch(/Kid One|Very clear|Elsewhere/);
    // Days or one meeting would say who a score came from.
    expect(await refusal(ann, "list_ratings", { part: "meetings" })).toMatch(/^part: /);
    expect(await refusal(ann, "list_ratings", { from: "2026-01-01" })).toMatch(/^from: /);
    expect(await refusal(ann, "list_ratings", { mentor_id: "me" })).toMatch(/^mentor_id: /);
  });

  it("is not for sales or a student", async () => {
    const { sales, kidUser } = await withRatings();
    await refusal(sales, "list_ratings");
    await refusal(kidUser, "list_ratings");
  });
});

describe("rating a mentor", () => {
  it("records it, tells the admins the score alone, and lists it back", async () => {
    const { kid, kidUser, ann, ben, boss, neighbour } = await setUp();
    await session({ studentId: kid.id, mentorId: ann.id, minutes: 60 });
    const before = await read(kidUser, "list_my_mentor_reports");
    expect(before).toMatchObject({ can_rate: [{ mentor_id: ann.id, name: "Mentor Ann", sees_my_name: false }], reports: [] });

    const sent = await callTool(kidUser, "rate_mentor", { mentor_id: ann.id, rating: 2, comment: "Often late" });
    expect(sent.isError, wordsOf(sent)).not.toBe(true);
    expect(await prisma.mentorFeedback.findMany()).toMatchObject([{ studentId: kid.id, mentorId: ann.id, rating: 2, comment: "Often late", namedToMentor: false }]);
    const told = await prisma.notification.findMany({ where: { type: "FEEDBACK_RECEIVED" } });
    expect(told.map((n) => n.userId)).toContain(boss.id);
    expect(told.map((n) => n.userId)).not.toContain(neighbour.id);
    expect(JSON.stringify(told)).not.toContain("Often late");
    expect((await read(kidUser, "list_my_mentor_reports")).reports).toMatchObject([{ mentor: "Mentor Ann", rating: 2, comment: "Often late" }]);

    // Somebody else's mentor, and nobody: the same words.
    expect(await refusal(kidUser, "rate_mentor", { mentor_id: ben.id, rating: 1 })).toBe(await refusal(kidUser, "rate_mentor", { mentor_id: "nope", rating: 1 }));
    await refusal(ann, "rate_mentor", { mentor_id: ben.id, rating: 1 });
    await refusal(ann, "list_my_mentor_reports");
    expect(await prisma.mentorFeedback.count()).toBe(1);
  });

  it("does not send a name to a mentor who is their admin before the student was told", async () => {
    const { p, kid, kidUser, ann } = await setUp();
    await grant({ userId: ann.id, programId: p.id });
    await session({ studentId: kid.id, mentorId: ann.id, minutes: 60 });
    expect((await read(kidUser, "list_my_mentor_reports")).can_rate).toMatchObject([{ sees_my_name: true }]);
    expect(await refusal(kidUser, "rate_mentor", { mentor_id: ann.id, rating: 4 })).toMatch(/^told_mentor_sees_name: /);
    expect(await prisma.mentorFeedback.count()).toBe(0);
    await callTool(kidUser, "rate_mentor", { mentor_id: ann.id, rating: 4, told_mentor_sees_name: true });
    expect(await prisma.mentorFeedback.findMany()).toMatchObject([{ rating: 4, namedToMentor: true }]);
  });
});
