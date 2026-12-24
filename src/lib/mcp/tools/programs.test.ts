import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApdashHours } from "@/lib/apdash-client";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import {
  admin,
  allocation,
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
} from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";
import { TOOLS } from "@/lib/mcp/tools";
import type { User } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));

/** What the Admissions Program app would answer. The real one is never asked. */
const apdash = vi.hoisted(() => ({ hours: null as unknown }));
vi.mock("@/lib/apdash-client", async (original) => ({
  ...(await original<typeof import("@/lib/apdash-client")>()),
  apdashHoursBetween: async () => apdash.hours as ApdashHours | null,
}));

beforeEach(() => {
  forgetAnswers();
  forgetHits();
  apdash.hours = null;
});
afterEach(() => vi.unstubAllEnvs());

/**
 * A program, its admin, a leader who may only look, and another program with an
 * admin of its own. `both` runs the other one and may only look at this: every
 * tool is offered to them, so what turns them away is the gate on the program.
 */
async function school() {
  const [mine, other] = [await program("Mine"), await program("Other")];
  const [boss, leader, stranger] = [await admin("Boss"), await admin("Leader"), await admin("Stranger")];
  await grant({ userId: boss.id, programId: mine.id });
  await grant({ userId: leader.id, programId: mine.id, role: "LEADER" });
  await grant({ userId: stranger.id, programId: other.id });
  const both = await admin("Both");
  await grant({ userId: both.id, programId: mine.id, role: "LEADER" });
  await grant({ userId: both.id, programId: other.id });
  return { mine, other, boss, leader, stranger, both };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const answer = async (user: User, tool: string, args: object = {}): Promise<any> => {
  const result = await callTool(user, tool, args);
  if (result.isError) throw new Error(wordsOf(result));
  return result.structuredContent;
};
const words = async (user: User, tool: string, args: object = {}) => wordsOf(await callTool(user, tool, args));
const refusal = async (user: User, tool: string, args: object = {}) => {
  const result = await callTool(user, tool, args);
  expect(result.isError).toBe(true);
  return wordsOf(result);
};
const row = (id: string) => prisma.program.findUniqueOrThrow({ where: { id } });

describe("who is offered what", () => {
  it("gives staff the reads, admins the changes, and platform admins theirs", async () => {
    const { boss, leader } = await school();
    const offered = async (user: User) => {
      const ctx = await contextOf(user);
      const names: string[] = [];
      for (const tool of TOOLS.filter((t) => t.group === "programs")) if (await tool.available(ctx)) names.push(tool.name);
      return names;
    };
    expect(await offered(leader)).toEqual(["list_programs", "get_program", "list_program_students"]);
    const bossSees = await offered(boss);
    expect(bossSees).toContain("rename_program");
    for (const theirs of ["create_program", "delete_program", "set_program_space"]) expect(bossSees).not.toContain(theirs);
    expect(await offered(await mentor())).toEqual(["list_my_mentor_programs"]);
    const s = await student({});
    expect(await offered(await prisma.user.findUniqueOrThrow({ where: { id: s.userId } }))).toEqual([]);
  });
});

describe("list_programs", () => {
  it("lists only one's own, with that program's figures alone", async () => {
    const { mine, other, boss, leader } = await school();
    const m = await mentor();
    const s = await student({ programId: mine.id });
    await enroll({ studentId: s.id, programId: other.id });
    await allocation({ studentId: s.id, programId: mine.id, mentorId: m.id, minutes: 100 });
    await allocation({ studentId: s.id, programId: other.id, mentorId: m.id, minutes: 9000 });
    await session({ studentId: s.id, programId: mine.id, mentorId: m.id, minutes: 40 });
    await level({ programId: mine.id });

    const got = await answer(boss, "list_programs");
    expect(got.programs).toHaveLength(1);
    expect(got.programs[0]).toMatchObject({ program_id: mine.id, can_change: true, students: 1, levels: 1, granted_minutes: 100, used_minutes: 40, remaining_minutes: 60 });
    expect((await answer(leader, "list_programs")).programs[0].can_change).toBe(false);
    expect((await callTool(await mentor(), "list_programs")).isError).toBe(true);
  });

  it("keeps archived programs apart, and pages", async () => {
    const boss = await platformAdmin();
    for (const name of ["Aaa", "Bbb", "Ccc"]) await program(name);
    await prisma.program.updateMany({ where: { name: "Bbb" }, data: { status: "ARCHIVED" } });
    const names = (got: { programs: { name: string }[] }) => got.programs.map((p) => p.name);
    expect(names(await answer(boss, "list_programs"))).toEqual(["Aaa", "Ccc"]);
    expect(names(await answer(boss, "list_programs", { status: "archived" }))).toEqual(["Bbb"]);
    const first = await answer(boss, "list_programs", { status: "all", limit: 2 });
    expect(first).toMatchObject({ total: 3, next_offset: 2 });
    expect(names(await answer(boss, "list_programs", { status: "all", limit: 2, offset: 2 }))).toEqual(["Bbb"]);
  });
});

describe("a mentor's own programs, and the places to put people in", () => {
  it("shows a mentor theirs and nobody else's", async () => {
    const { mine, other } = await school();
    const [m, colleague] = [await mentor(), await mentor()];
    await pairing({ mentorId: m.id, programId: mine.id });
    await pairing({ mentorId: colleague.id, programId: other.id });
    const s = await student({ programId: mine.id });
    await allocation({ studentId: s.id, mentorId: m.id, minutes: 90 });
    const got = await answer(m, "list_my_mentor_programs");
    expect(got.programs).toEqual([
      { program_id: mine.id, name: "Mine", cohort: null, students: 1, completed_minutes: 0, remaining_minutes: 90 },
    ]);
  });

  it("offers running programs one administers, and nothing to a leader", async () => {
    const { mine, boss, leader } = await school();
    const old = await program("Old");
    await grant({ userId: boss.id, programId: old.id });
    await prisma.program.update({ where: { id: old.id }, data: { status: "ARCHIVED" } });
    const l = await level({ programId: mine.id, name: "Emerging" });
    const c = await cohort({ programId: mine.id, levelId: l.id, name: "Fall" });
    const got = await answer(boss, "list_program_options");
    expect(got.programs).toEqual([
      expect.objectContaining({ program_id: mine.id, levels: [{ level_id: l.id, name: "Emerging", cohorts: [{ cohort_id: c.id, name: "Fall" }] }], cohorts: [] }),
    ]);
    expect((await callTool(leader, "list_program_options")).isError).toBe(true);
  });
});

describe("get_program", () => {
  it("says the same of another's program as of none", async () => {
    const { other, boss } = await school();
    const theirs = await refusal(boss, "get_program", { program_id: other.id });
    expect(theirs).toContain("nothing with that id");
    expect(await refusal(boss, "get_program", { program_id: "nope" })).toBe(theirs);
    expect(await refusal(await platformAdmin(), "get_program", { program_id: "nope" })).toBe(theirs);
    expect(await refusal(boss, "list_program_students", { program_id: other.id })).toBe(theirs);
  });

  it("shows who is where, and the settings to its admins only", async () => {
    const { mine, boss, leader, both } = await school();
    const l = await level({ programId: mine.id, name: "Emerging", standardMinutes: 600, standardDays: 90 });
    const c = await cohort({ programId: mine.id, levelId: l.id, name: "Fall" });
    const m = await mentor("Teaches Here");
    const spare = await mentor("Free Mentor");
    const gone = await mentor("Gone Mentor");
    await prisma.user.update({ where: { id: gone.id }, data: { status: "ARCHIVED" } });
    const pair = await pairing({ mentorId: m.id, programId: mine.id, cohortId: c.id });
    const s = await student({ programId: mine.id, levelId: l.id, cohortId: c.id });
    await allocation({ studentId: s.id, mentorId: m.id, minutes: 60 });
    const held = await session({ studentId: s.id, mentorId: m.id, minutes: 30 });
    await prisma.session.update({ where: { id: held.id }, data: { note: "words between them", studentRating: 2, studentNote: "what they thought" } });

    const seen = await answer(boss, "get_program", { program_id: mine.id });
    expect(seen.mentors).toEqual([{ pairing_id: pair.id, mentor_id: m.id, name: "Teaches Here", teaches: "Fall", students_with_time: 1 }]);
    expect(seen.levels[0]).toMatchObject({ level_id: l.id, joining_hours: { minutes: 600, days: 90 }, cohorts: [{ cohort_id: c.id, name: "Fall", students: 1, mentors: 1 }] });
    expect(seen.settings).toMatchObject({ tracks_payment: expect.any(Boolean), joining_hours: null });
    expect(seen.latest_sessions).toHaveLength(1);
    // The page's list has neither, and the mentors' names without their addresses.
    for (const kept of ["words between them", "what they thought", m.email]) expect(JSON.stringify(seen)).not.toContain(kept);
    expect(seen.assignable_mentors).toBeUndefined();
    expect(seen.shown_as_institute).toBeUndefined();

    const looked = await answer(leader, "get_program", { program_id: mine.id });
    expect(looked).toMatchObject({ can_change: false, mentors: seen.mentors });
    expect(looked.settings).toBeUndefined();
    expect(looked.cannot_be_deleted_because).toBeUndefined();

    const picker = (await answer(boss, "get_program", { program_id: mine.id, include_assignable_mentors: true })).assignable_mentors;
    expect(picker).toEqual([{ mentor_id: spare.id, name: "Free Mentor" }]);
    expect((await callTool(both, "get_program", { program_id: mine.id, include_assignable_mentors: true })).isError).toBe(true);
  });
});

describe("list_program_students", () => {
  it("pages, and counts this program's hours only", async () => {
    const { mine, other, leader } = await school();
    const m = await mentor();
    const s = await student({ programId: mine.id, name: "Aaa First" });
    await enroll({ studentId: s.id, programId: other.id });
    await allocation({ studentId: s.id, programId: mine.id, mentorId: m.id, minutes: 50, amountPaid: 777 });
    await allocation({ studentId: s.id, programId: other.id, mentorId: m.id, minutes: 9000 });
    for (let i = 0; i < 25; i++) await student({ programId: mine.id, name: `Student ${i}` });

    const first = await answer(leader, "list_program_students", { program_id: mine.id });
    expect(first).toMatchObject({ total: 26, next_page: 2 });
    expect(first.students[0]).toMatchObject({ student_id: s.id, granted_minutes: 50, remaining_minutes: 50 });
    expect(JSON.stringify(first)).not.toContain("777");
    const last = await answer(leader, "list_program_students", { program_id: mine.id, page: 2 });
    expect(last).toMatchObject({ next_page: null });
    expect(last.students).toHaveLength(1);
  });

  it("filters as the page does, and refuses a level of another program", async () => {
    const { mine, other, boss } = await school();
    const l = await level({ programId: mine.id, name: "Emerging" });
    const inLevel = await student({ programId: mine.id, levelId: l.id, name: "In Level" });
    await student({ programId: mine.id, name: "Waiting Here", status: "PENDING" });
    const left = await student({ programId: mine.id, name: "Left Long" });
    await prisma.user.update({ where: { id: left.userId }, data: { status: "ARCHIVED" } });
    const names = async (args: object) =>
      (await answer(boss, "list_program_students", { program_id: mine.id, ...args })).students.map((s: { name: string }) => s.name);
    expect(await names({ level_id: l.id })).toEqual(["In Level"]);
    expect(await names({ status: "pending" })).toEqual(["Waiting Here"]);
    expect(await names({ status: "archived" })).toEqual(["Left Long"]);
    expect(await names({ search: "level" })).toEqual(["In Level"]);
    expect(await names({ direction: "desc" })).toEqual(["Waiting Here", "In Level"]);
    expect(inLevel.id).toBeTruthy();
    const foreign = await level({ programId: other.id });
    expect(await refusal(boss, "list_program_students", { program_id: mine.id, level_id: foreign.id })).toBe(
      await refusal(boss, "list_program_students", { program_id: mine.id, level_id: "nope" })
    );
  });
});

describe("list_allocation_candidates", () => {
  it("is for the program's admins, and warns about lost time", async () => {
    const { mine, boss, both } = await school();
    const m = await mentor();
    const s = await student({ programId: mine.id, name: "Lost Hours" });
    await allocation({ studentId: s.id, mentorId: m.id, minutes: 60, deadlineInDays: -5 });
    const got = await answer(boss, "list_allocation_candidates", { program_id: mine.id });
    expect(got.students).toEqual([
      { student_id: s.id, name: "Lost Hours", holds: "1h expired unused", group: "Overdrawn or expired", warning: expect.stringContaining("expired unused in Mine") },
    ]);
    expect(await refusal(both, "list_allocation_candidates", { program_id: mine.id })).toContain("don't administer");
  });
});

describe("making and unmaking a program", () => {
  it("creates one and gives its id; a program's own admin can't", async () => {
    const { boss } = await school();
    const top = await platformAdmin();
    const made = await answer(top, "create_program", { name: "  Summer   Scholars " });
    expect((await row(made.program_id)).name).toBe("Summer Scholars");
    expect(await refusal(top, "create_program", { name: "summer scholars" })).toContain("already exists");
    expect((await callTool(boss, "create_program", { name: "Another One" })).isError).toBe(true);
  });

  it("renames, archives and restores for its admins, and for nobody nearer than that", async () => {
    const { mine, other, boss, both } = await school();
    await words(boss, "rename_program", { program_id: mine.id, name: "New Name" });
    expect((await row(mine.id)).name).toBe("New Name");
    await answer(boss, "set_program_archived", { program_id: mine.id, archived: true });
    expect((await row(mine.id)).status).toBe("ARCHIVED");
    await answer(boss, "set_program_archived", { program_id: mine.id, archived: false });
    expect((await row(mine.id)).status).toBe("ACTIVE");

    for (const [tool, args] of [
      ["rename_program", { name: "Not Theirs" }],
      ["set_program_archived", { archived: true }],
      ["set_program_features", { hour_bank: true }],
      ["set_program_standard_hours", { minutes: 60, days: 10 }],
      ["set_program_result_categories", { records: [] }],
      ["create_level", { name: "L" }],
      ["create_cohort", { name: "C" }],
    ] as const) {
      const theirs = await refusal(boss, tool, { program_id: other.id, ...args });
      expect(theirs, tool).toContain("nothing with that id");
      expect(await refusal(boss, tool, { program_id: "nope", ...args }), tool).toBe(theirs);
      expect(await refusal(both, tool, { program_id: mine.id, ...args }), tool).toContain("don't administer");
    }
    expect(await row(mine.id)).toMatchObject({ name: "New Name", status: "ACTIVE", hourBank: false, standardMinutes: null });
    expect(await row(other.id)).toMatchObject({ name: "Other", status: "ACTIVE", standardMinutes: null });
  });

  it("deletes an empty one, and says why it can't otherwise", async () => {
    const { mine, boss, stranger } = await school();
    const top = await platformAdmin();
    expect(await refusal(top, "delete_program", { program_id: mine.id })).toContain("Remove their access");
    for (const user of [boss, stranger]) expect((await callTool(user, "delete_program", { program_id: mine.id })).isError).toBe(true);
    const empty = await program("Empty One");
    await pairing({ mentorId: (await mentor()).id, programId: empty.id });
    expect(await words(top, "delete_program", { program_id: empty.id })).toBe("Empty One is deleted.");
    expect(await prisma.program.count({ where: { id: empty.id } })).toBe(0);
    expect(await prisma.program.count({ where: { id: mine.id } })).toBe(1);
  });

  it("counts what would go with one whose students have left, and asks first", async () => {
    const top = await platformAdmin();
    const past = await program("Past Program");
    const kid = await student({ programId: (await program("Elsewhere")).id });
    const writer = await admin();
    await prisma.studentResult.create({ data: { programId: past.id, studentId: kid.id, category: "OTHER", title: "Prize", titleKey: "prize", createdById: writer.id } });
    await prisma.studentNote.create({ data: { programId: past.id, studentId: kid.id, authorId: writer.id, body: "Words" } });
    const asked = await refusal(top, "delete_program", { program_id: past.id });
    expect(asked).toContain("1 result, 1 note about a student would go with Past Program");
    expect(await prisma.studentResult.count({ where: { programId: past.id } })).toBe(1);
    expect(await words(top, "delete_program", { program_id: past.id, delete_records: true })).toContain("With it went 1 result, 1 note");
    // Sessions keep it, whatever is agreed to.
    const held = await program("Held Program");
    await session({ studentId: kid.id, mentorId: (await mentor()).id, programId: held.id, minutes: 60 });
    expect(await refusal(top, "delete_program", { program_id: held.id, delete_records: true })).toContain("still holds 1 session");
    expect(await prisma.program.count({ where: { id: held.id } })).toBe(1);
  });
});

describe("a program's settings", () => {
  it("switches only what is named", async () => {
    const { mine, boss } = await school();
    await prisma.program.update({ where: { id: mine.id }, data: { tracksPayment: true, classHours: true, hourBank: false } });
    await words(boss, "set_program_features", { program_id: mine.id, hour_bank: true });
    expect(await row(mine.id)).toMatchObject({ tracksPayment: true, classHours: true, hourBank: true });
    await words(boss, "set_program_features", { program_id: mine.id, tracks_payment: false, class_hours: false });
    expect(await row(mine.id)).toMatchObject({ tracksPayment: false, classHours: false, hourBank: true });
    expect((await callTool(boss, "set_program_features", { program_id: mine.id })).isError).toBe(true);
  });

  it("lets an admin turn applications and the class schedule off, and only a platform admin on", async () => {
    const { mine, boss } = await school();
    const top = await platformAdmin();
    expect(await words(top, "set_program_gated_features", { program_id: mine.id, tracks_applications: true })).toMatch(/\d+ staff and \d+ mentors? can now read the scores/);
    expect(await row(mine.id)).toMatchObject({ tracksAdmissions: true, schedulesClasses: false });
    // One it may do and one it may not: neither is done.
    expect(await refusal(boss, "set_program_gated_features", { program_id: mine.id, tracks_applications: false, schedules_classes: true })).toContain("Nothing was changed");
    expect(await row(mine.id)).toMatchObject({ tracksAdmissions: true, schedulesClasses: false });
    await words(boss, "set_program_gated_features", { program_id: mine.id, tracks_applications: false });
    expect((await row(mine.id)).tracksAdmissions).toBe(false);
  });

  it("keeps the institute's name unless told otherwise", async () => {
    const { mine, boss } = await school();
    const top = await platformAdmin();
    const look = async () => {
      const { space, spaceName } = await row(mine.id);
      return [space, spaceName];
    };
    await words(top, "set_program_space", { program_id: mine.id, as_institute: true, institute_name: "Test Institute" });
    await words(top, "set_program_space", { program_id: mine.id, as_institute: false });
    expect(await look()).toEqual(["PROGRAM", "Test Institute"]);
    await words(top, "set_program_space", { program_id: mine.id, institute_name: null });
    expect(await look()).toEqual(["PROGRAM", null]);
    expect((await callTool(boss, "set_program_space", { program_id: mine.id, as_institute: true })).isError).toBe(true);
  });

  it("sets and clears joining hours, both or neither", async () => {
    const { mine, boss } = await school();
    const l = await level({ programId: mine.id });
    for (const [tool, args, read] of [
      ["set_program_standard_hours", { program_id: mine.id }, () => row(mine.id)],
      ["set_level_standard_hours", { level_id: l.id }, () => prisma.programLevel.findUniqueOrThrow({ where: { id: l.id } })],
    ] as const) {
      await words(boss, tool, { ...args, minutes: 600, days: 90 });
      expect(await read()).toMatchObject({ standardMinutes: 600, standardDays: 90 });
      expect((await callTool(boss, tool, { ...args, minutes: 600, days: null })).isError).toBe(true);
      expect((await callTool(boss, tool, { ...args, minutes: 600 })).isError).toBe(true);
      expect(await read()).toMatchObject({ standardMinutes: 600, standardDays: 90 });
      await words(boss, tool, { ...args, minutes: null, days: null });
      expect(await read()).toMatchObject({ standardMinutes: null, standardDays: null });
    }
  });

  it("changes one list of results and keeps the other", async () => {
    const { mine, boss } = await school();
    const set = (args: object) => callTool(boss, "set_program_result_categories", { program_id: mine.id, ...args });
    const now = async () => (await answer(boss, "get_program", { program_id: mine.id })).settings;
    await set({ records: ["UNIVERSITY", "EXAM"], students_report: ["EXAM"] });
    expect(await now()).toMatchObject({ records_results: ["UNIVERSITY", "EXAM"], students_report_results: ["EXAM"] });
    await set({ students_report: ["UNIVERSITY"] });
    expect(await now()).toMatchObject({ records_results: ["UNIVERSITY", "EXAM"], students_report_results: ["UNIVERSITY"] });
    await set({ records: ["UNIVERSITY", "RESEARCH"] });
    expect(await now()).toMatchObject({ records_results: ["UNIVERSITY", "RESEARCH"], students_report_results: ["UNIVERSITY"] });
    expect((await set({ students_report: ["EXAM"] })).isError).toBe(true);
    expect(await now()).toMatchObject({ students_report_results: ["UNIVERSITY"] });
  });
});

describe("levels and cohorts", () => {
  it("adds them, gives their ids, and deletes only empty ones", async () => {
    const { mine, boss } = await school();
    const { level_id } = await answer(boss, "create_level", { program_id: mine.id, name: "Emerging" });
    expect(await refusal(boss, "create_cohort", { program_id: mine.id, name: "Fall" })).toContain("Pick a level");
    const { cohort_id } = await answer(boss, "create_cohort", { program_id: mine.id, name: "Fall", level_id });
    expect(await prisma.cohort.findUniqueOrThrow({ where: { id: cohort_id } })).toMatchObject({ levelId: level_id, name: "Fall" });
    expect(await refusal(boss, "delete_level", { level_id })).toContain("still has 1 cohort");
    await words(boss, "delete_cohort", { cohort_id });
    await words(boss, "delete_level", { level_id });
    expect(await prisma.programLevel.count()).toBe(0);
  });

  it("answers another program's as if it were not there, and keeps a leader out", async () => {
    const { mine, other, boss, both } = await school();
    const [theirLevel, theirCohort] = [await level({ programId: other.id }), await cohort({ programId: other.id })];
    for (const [tool, name, theirs, extra] of [
      ["delete_level", "level_id", theirLevel.id, {}],
      ["set_level_standard_hours", "level_id", theirLevel.id, { minutes: 60, days: 5 }],
      ["delete_cohort", "cohort_id", theirCohort.id, {}],
    ] as const) {
      const said = await refusal(boss, tool, { [name]: theirs, ...extra });
      expect(said, tool).toContain("nothing with that id");
      expect(await refusal(boss, tool, { [name]: "nope", ...extra }), tool).toBe(said);
    }
    const own = await cohort({ programId: mine.id });
    expect((await callTool(both, "delete_cohort", { cohort_id: own.id })).isError).toBe(true);
    expect(await prisma.cohort.count()).toBe(2);
    // Under a level that is another program's, or in a program with none.
    expect((await callTool(boss, "create_cohort", { program_id: mine.id, name: "Odd", level_id: theirLevel.id })).isError).toBe(true);
  });
});

describe("get_admissions_programs", () => {
  const HOURS: ApdashHours = {
    from: "2026-12-01",
    to: "2026-12-02",
    generatedAt: null,
    programs: [
      {
        id: "co-1",
        name: "Cohort One",
        status: "active",
        month: null,
        year: null,
        timezone: null,
        weekCount: 8,
        studentCount: 4,
        mentors: [{ email: "someone@test.invalid", name: "Some Mentor" }],
        entries: [
          { id: "e-1", date: "2026-12-01", kind: "lecture", mentor: { email: "someone@test.invalid", name: "Some Mentor" }, minutes: 90, loggedSessionId: null },
        ],
      },
    ],
  };
  const linked = () => {
    vi.stubEnv("APDASH_URL", "https://apdash.test.invalid");
    vi.stubEnv("APDASH_PUBLIC_URL", "https://apdash.test.invalid");
    vi.stubEnv("APDASH_API_SECRET", "test");
  };

  it("lists the cohorts, then one's mentors by name only", async () => {
    linked();
    const top = await platformAdmin();
    apdash.hours = HOURS;
    const all = await answer(top, "get_admissions_programs");
    expect(all.cohorts).toEqual([expect.objectContaining({ cohort_id: "co-1", fulfilled_minutes: 90, students: 4 })]);
    const one = await answer(top, "get_admissions_programs", { cohort_id: "co-1", period: "30" });
    expect(one.mentors).toEqual([{ name: "Some Mentor", still_on_cohort: true, classes: 1, consultations: 0, fulfilled_minutes: 90 }]);
    expect(JSON.stringify([all, one])).not.toContain("someone@");
  });

  it("says the app didn't answer, rather than that there were no hours", async () => {
    linked();
    expect(await refusal(await platformAdmin(), "get_admissions_programs")).toContain("didn't answer");
  });

  it("is only for those who run a program its consultations land in, and nobody's when not linked", async () => {
    const { mine, boss, stranger } = await school();
    apdash.hours = HOURS;
    expect((await callTool(await platformAdmin(), "get_admissions_programs")).isError).toBe(true);
    linked();
    vi.stubEnv("APDASH_PROGRAMS", JSON.stringify({ any: mine.id }));
    expect((await callTool(boss, "get_admissions_programs")).isError).toBeUndefined();
    expect((await callTool(stranger, "get_admissions_programs")).isError).toBe(true);
  });
});
