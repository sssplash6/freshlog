import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, pairing, platformAdmin, program, student } from "@/test/db";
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
const said = async (user: Person, tool: string, args: Json = {}) => {
  const result = await callTool(user, tool, args);
  expect(result.isError, wordsOf(result)).not.toBe(true);
  return wordsOf(result);
};
const refusal = async (user: Person, tool: string, args: Json = {}) => {
  const result = await callTool(user, tool, args);
  expect(result.isError, wordsOf(result)).toBe(true);
  return wordsOf(result);
};

/** A program that tracks applications, everybody who may touch it, and everybody who nearly may. */
async function setUp() {
  const p = await prisma.program.update({
    where: { id: (await program("Global Admissions")).id },
    data: { tracksAdmissions: true },
  });
  const other = await prisma.program.update({ where: { id: (await program("Research")).id }, data: { tracksAdmissions: true } });
  const kid = await student({ programId: p.id, name: "Test Student" });
  const [boss, leader, mine, neighbour, stranger] = [await admin(), await admin(), await mentor(), await admin(), await mentor()];
  await grant({ userId: boss.id, programId: p.id });
  await grant({ userId: leader.id, programId: p.id, role: "LEADER" });
  await grant({ userId: neighbour.id, programId: other.id });
  await pairing({ mentorId: mine.id, programId: p.id });
  await pairing({ mentorId: stranger.id, programId: other.id });
  const kidUser = await prisma.user.findUniqueOrThrow({ where: { id: kid.userId } });
  return { p, other, kid, kidUser, boss, leader, mine, neighbour, stranger };
}

const uni = (name: string, supplementalWords = 500) => prisma.university.create({ data: { name, nameKey: name.toLowerCase(), supplementalWords } });
const listed = (studentId: string, universityId: string, more: Json = {}) =>
  prisma.studentUniversity.create({ data: { studentId, universityId, ...more } });

describe("get_student_application", () => {
  it("reads the whole application, primary first, for staff and for the student's mentor", async () => {
    const { kid, boss, mine, leader } = await setUp();
    await prisma.studentApplication.create({ data: { studentId: kid.id, sat: 1450, ielts: 7.5, school: "School 1", gpa: "3.9", essayStage: "WRITING" } });
    await listed(kid.id, (await uni("Yale University")).id);
    const main = await listed(kid.id, (await uni("Harvard University")).id, { isPrimary: true, round: "ED" });
    await prisma.studentApScore.create({ data: { studentId: kid.id, subject: "Calculus BC", score: 5 } });

    const got = await read(boss, "get_student_application", { student_id: kid.id });
    expect(got).toMatchObject({
      student: { student_id: kid.id, name: "Test Student" },
      sat: 1450,
      ielts: 7.5,
      school: "School 1",
      gpa: "3.9",
      essay_stage: "WRITING",
      ap_scores: [{ ap_subject: "Calculus BC", score: 5 }],
      can_change: true,
      can_correct_word_counts: true,
    });
    expect(got.universities.map((u: Json) => u.name)).toEqual(["Harvard University", "Yale University"]);
    expect(got.universities[0]).toMatchObject({ student_university_id: main.id, primary: true, round: "ED", decision: null });

    expect(await read(mine, "get_student_application", { student_id: kid.id })).toMatchObject({ can_correct_word_counts: false });
    expect(await read(leader, "get_student_application", { student_id: kid.id })).toMatchObject({ can_change: false });
  });

  it("answers another program's admin, a strange mentor and a wrong id in the same words", async () => {
    const { kid, boss, neighbour, stranger } = await setUp();
    const nobody = await refusal(boss, "get_student_application", { student_id: "no-such-student" });
    expect(await refusal(neighbour, "get_student_application", { student_id: kid.id })).toBe(nobody);
    expect(await refusal(stranger, "get_student_application", { student_id: kid.id })).toBe(nobody);
  });

  it("is not a student's, not even about themselves", async () => {
    const { kid, kidUser } = await setUp();
    expect((await callTool(kidUser, "get_student_application", { student_id: kid.id })).isError).toBe(true);
  });

  it("does not open for a mentor once the student is archived, as the page does not", async () => {
    const { kid, mine, boss } = await setUp();
    await prisma.user.update({ where: { id: kid.userId }, data: { status: "ARCHIVED" } });
    await refusal(mine, "get_student_application", { student_id: kid.id });
    await refusal(mine, "update_student_application", { student_id: kid.id, sat: 1500 });
    await read(boss, "get_student_application", { student_id: kid.id });
  });

  it("says there is none to see where the program does not track them", async () => {
    const { p, kid, boss } = await setUp();
    await prisma.program.update({ where: { id: p.id }, data: { tracksAdmissions: false } });
    expect(await refusal(boss, "get_student_application", { student_id: kid.id })).toContain("no application you can see");
  });
});

describe("update_student_application", () => {
  const recordOf = (studentId: string) => prisma.studentApplication.findUniqueOrThrow({ where: { studentId } });

  it("keeps what was left out, and null clears", async () => {
    const { kid, boss } = await setUp();
    await prisma.studentApplication.create({
      data: { studentId: kid.id, sat: 1450, ielts: 7.5, school: "School 1", gpa: "3.9", essayStage: "WRITING", entryYear: 2027 },
    });
    await said(boss, "update_student_application", { student_id: kid.id, school: "School 2" });
    expect(await recordOf(kid.id)).toMatchObject({ sat: 1450, ielts: 7.5, school: "School 2", gpa: "3.9", essayStage: "WRITING", entryYear: 2027 });
    await said(boss, "update_student_application", { student_id: kid.id, sat: null, gpa: null });
    expect(await recordOf(kid.id)).toMatchObject({ sat: null, ielts: 7.5, school: "School 2", gpa: null, essayStage: "WRITING" });
  });

  it("sets the SAT alone, clears it alone, and moves the essay", async () => {
    const { kid, mine } = await setUp();
    expect(await said(mine, "update_student_application", { student_id: kid.id, sat: 1500 })).toBe("SAT: 1500.\nSAT: nothing before, 1500 now.");
    await said(mine, "update_student_application", { student_id: kid.id, essay_stage: "DONE" });
    expect(await recordOf(kid.id)).toMatchObject({ sat: 1500, essayStage: "DONE" });
    expect(await said(mine, "update_student_application", { student_id: kid.id, sat: null })).toBe("SAT cleared.\nSAT: 1500 before, nothing now.");
    const both = await said(mine, "update_student_application", { student_id: kid.id, ielts: 8, essay_stage: "WRITING" });
    expect(both).toContain("Motivational essay");
    expect(await recordOf(kid.id)).toMatchObject({ sat: null, ielts: 8, essayStage: "WRITING" });
  });

  it("says what stood there before, for each field it changed and no other", async () => {
    const { kid, boss } = await setUp();
    await prisma.studentApplication.create({ data: { studentId: kid.id, sat: 1450, ielts: 7.5, gpa: "3.9", essayStage: "WRITING" } });
    const words = await said(boss, "update_student_application", { student_id: kid.id, sat: 1000, ielts: null, gpa: "3.9", essay_stage: "DONE" });
    expect(words).toContain("SAT: 1450 before, 1000 now.");
    expect(words).toContain("IELTS: 7.5 before, nothing now.");
    expect(words).toMatch(/Motivational essay: \S.* before, \S.* now\./);
    expect(words).not.toMatch(/GPA|School/);
  });

  it("keeps every change when one person's app sends several at once", async () => {
    const { kid, boss } = await setUp();
    await Promise.all(
      [{ ielts: 7.5 }, { gpa: "3.9" }, { school: "New school" }].map((one) => said(boss, "update_student_application", { student_id: kid.id, ...one }))
    );
    expect(await recordOf(kid.id)).toMatchObject({ ielts: 7.5, gpa: "3.9", school: "New school" });
  });

  it("refuses a leader, another program's admin, and nothing to change", async () => {
    const { kid, leader, neighbour, boss } = await setUp();
    await refusal(leader, "update_student_application", { student_id: kid.id, sat: 1500 });
    await refusal(neighbour, "update_student_application", { student_id: kid.id, sat: 1500 });
    await refusal(boss, "update_student_application", { student_id: kid.id });
    expect(await prisma.studentApplication.count()).toBe(0);
  });
});

describe("a student's universities", () => {
  const rowsOf = (studentId: string) =>
    prisma.studentUniversity.findMany({ where: { studentId }, include: { university: true }, orderBy: { createdAt: "asc" } });

  it("lists the shared ones to pick from, by any words of the name", async () => {
    const { kid, boss, leader } = await setUp();
    const yale = await uni("Yale University");
    await uni("Harvard University");
    await listed(kid.id, yale.id);
    const all = await read(boss, "list_known_universities", { student_id: kid.id });
    expect(all.universities.map((u: Json) => [u.name, u.on_their_list])).toEqual([
      ["Harvard University", false],
      ["Yale University", true],
    ]);
    expect((await read(boss, "list_known_universities", { student_id: kid.id, search: "univ har" })).total).toBe(1);
    await refusal(leader, "list_known_universities", { student_id: kid.id });
  });

  it("adds a saved one, a new one, and a new name that turns out to be saved", async () => {
    const { kid, boss } = await setUp();
    const yale = await uni("Yale University", 700);
    await said(boss, "add_student_university", { student_id: kid.id, university_id: yale.id, primary: true, round: "ED" });
    const words = await said(boss, "add_student_university", {
      student_id: kid.id,
      new_name: "Brown University",
      supplemental_words: 900,
      primary: true,
    });
    expect(words).toContain("Yale University is no longer the primary choice and lost its round (ED).");
    await uni("Rice University", 300);
    await said(boss, "add_student_university", { student_id: kid.id, new_name: "rice university", primary: false });

    const rows = await rowsOf(kid.id);
    expect(rows.map((r) => [r.university.name, r.university.supplementalWords, r.isPrimary, r.round])).toEqual([
      ["Yale University", 700, false, null],
      ["Brown University", 900, true, null],
      ["Rice University", 300, false, null],
    ]);
    expect(await prisma.university.count()).toBe(3);
  });

  it("asks for a new one's word count under the tool's own name, and for a round only on the primary", async () => {
    const { kid, boss, leader, stranger } = await setUp();
    expect(await refusal(boss, "add_student_university", { student_id: kid.id, new_name: "Brown University", primary: false })).toMatch(
      /^supplemental_words: /
    );
    await refusal(boss, "add_student_university", { student_id: kid.id, primary: false });
    expect(
      await refusal(boss, "add_student_university", { student_id: kid.id, new_name: "Brown", supplemental_words: 1, primary: false, round: "ED" })
    ).toMatch(/^round: /);
    for (const person of [leader, stranger]) {
      await refusal(person, "add_student_university", { student_id: kid.id, new_name: "Brown", supplemental_words: 1, primary: false });
    }
    expect(await prisma.university.count()).toBe(0);
  });

  it("changes a decision, a stage, the primary and its round, and leaves the rest", async () => {
    const { kid, mine } = await setUp();
    const yale = await listed(kid.id, (await uni("Yale University")).id, { isPrimary: true, round: "REA", essayStage: "WRITING" });
    const rice = await listed(kid.id, (await uni("Rice University")).id);
    const change = (args: Json) => said(mine, "update_student_university", { student_id: kid.id, ...args });
    const row = (id: string) => prisma.studentUniversity.findUniqueOrThrow({ where: { id } });

    await change({ student_university_id: yale.id, decision: "DEFERRED" });
    expect(await row(yale.id)).toMatchObject({ decision: "DEFERRED", isPrimary: true, round: "REA", essayStage: "WRITING" });
    // Already the primary: its round is not lost by saying so again.
    await change({ student_university_id: yale.id, primary: true, essay_stage: "DONE" });
    expect(await row(yale.id)).toMatchObject({ round: "REA", essayStage: "DONE", decision: "DEFERRED" });
    await change({ student_university_id: yale.id, decision: null, round: "EA" });
    expect(await row(yale.id)).toMatchObject({ decision: null, round: "EA" });

    const words = await change({ student_university_id: rice.id, primary: true, round: "ED" });
    expect(words).toContain("Yale University no longer is, and lost its round (EA).");
    expect(await row(rice.id)).toMatchObject({ isPrimary: true, round: "ED" });
    expect(await row(yale.id)).toMatchObject({ isPrimary: false, round: null });
    await change({ student_university_id: rice.id, round: null });
    expect(await row(rice.id)).toMatchObject({ isPrimary: true, round: null });
  });

  it("changes nothing when any part of the change is wrong", async () => {
    const { kid, boss, leader } = await setUp();
    const row = await listed(kid.id, (await uni("Brown University", 0)).id);
    const about = { student_id: kid.id, student_university_id: row.id };
    expect(await refusal(boss, "update_student_university", { ...about, decision: "ADMITTED", essay_stage: "DONE" })).toMatch(/^essay_stage: /);
    expect(await refusal(boss, "update_student_university", { ...about, decision: "ADMITTED", round: "ED" })).toMatch(/^round: /);
    await refusal(boss, "update_student_university", about);
    await refusal(leader, "update_student_university", { ...about, decision: "ADMITTED" });
    await refusal(boss, "update_student_university", { student_id: kid.id, student_university_id: "nope", decision: "ADMITTED" });
    expect(await prisma.studentUniversity.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ decision: null, round: null });
  });

  it("takes one off, only from the student it is asked about", async () => {
    const { p, kid, boss, leader } = await setUp();
    const friend = await student({ programId: p.id });
    const yale = await uni("Yale University");
    const [row, theirs] = [await listed(kid.id, yale.id), await listed(friend.id, yale.id)];
    await refusal(leader, "remove_student_university", { student_id: kid.id, student_university_id: row.id });
    await refusal(boss, "remove_student_university", { student_id: kid.id, student_university_id: theirs.id });
    await said(boss, "remove_student_university", { student_id: kid.id, student_university_id: row.id });
    expect((await prisma.studentUniversity.findMany()).map((r) => r.id)).toEqual([theirs.id]);
    expect(await prisma.university.count()).toBe(1);
  });

  it("corrects a word count for an admin, and not for the student's mentor", async () => {
    const { kid, boss, mine } = await setUp();
    const yale = await uni("Yale University", 700);
    await listed(kid.id, yale.id);
    const args = { student_id: kid.id, university_id: yale.id, supplemental_words: 650 };
    await refusal(mine, "correct_university_word_count", args);
    expect(await said(boss, "correct_university_word_count", args)).toContain("700");
    expect(await prisma.university.findUniqueOrThrow({ where: { id: yale.id } })).toMatchObject({ supplementalWords: 650 });
    const elsewhere = await uni("Rice University");
    await refusal(boss, "correct_university_word_count", { ...args, university_id: elsewhere.id });
  });
});

describe("AP scores", () => {
  it("records one per subject, replaces it, and removes it", async () => {
    const { kid, mine } = await setUp();
    await said(mine, "save_ap_score", { student_id: kid.id, ap_subject: "Calculus BC", score: 3 });
    await said(mine, "save_ap_score", { student_id: kid.id, ap_subject: "Calculus BC", score: 5 });
    const [row, ...more] = await prisma.studentApScore.findMany();
    expect([row.score, more.length]).toEqual([5, 0]);
    expect(await said(mine, "remove_ap_score", { student_id: kid.id, ap_score_id: row.id })).toContain("It was AP Calculus BC, 5.");
    expect(await prisma.studentApScore.count()).toBe(0);
  });

  it("lists the subjects when one is not known, and refuses who may only read", async () => {
    const { p, kid, boss, leader, neighbour } = await setUp();
    expect(await refusal(boss, "save_ap_score", { student_id: kid.id, ap_subject: "Calculus", score: 5 })).toMatch(/^ap_subject: .*Calculus BC/);
    for (const person of [leader, neighbour]) {
      await refusal(person, "save_ap_score", { student_id: kid.id, ap_subject: "Calculus BC", score: 5 });
    }
    const friend = await student({ programId: p.id });
    const theirs = await prisma.studentApScore.create({ data: { studentId: friend.id, subject: "Biology", score: 4 } });
    await refusal(boss, "remove_ap_score", { student_id: kid.id, ap_score_id: theirs.id });
    await refusal(leader, "remove_ap_score", { student_id: friend.id, ap_score_id: theirs.id });
    expect(await prisma.studentApScore.count()).toBe(1);
  });
});

describe("admin notes", () => {
  const SECRET = "Paid the second half late.";
  const noteBy = (author: Person, studentId: string, programId: string, body = SECRET) =>
    prisma.studentNote.create({ data: { studentId, programId, authorId: author.id, body } });

  it("never reach a mentor or a student, through any of the four tools or the application", async () => {
    const { p, kid, kidUser, boss, mine } = await setUp();
    const note = await noteBy(boss, kid.id, p.id);
    for (const person of [mine, kidUser]) {
      const answers = [
        await callTool(person, "list_student_notes", { student_id: kid.id }),
        await callTool(person, "add_student_note", { student_id: kid.id, program_id: p.id, body: "Mine" }),
        await callTool(person, "edit_student_note", { note_id: note.id, body: "Mine" }),
        await callTool(person, "delete_student_note", { note_id: note.id }),
      ];
      expect(answers.map((a) => a.isError)).toEqual([true, true, true, true]);
      expect(JSON.stringify(answers)).not.toContain(SECRET);
    }
    expect(JSON.stringify(await callTool(mine, "get_student_application", { student_id: kid.id }))).not.toContain(SECRET);
    expect(await prisma.studentNote.findMany()).toMatchObject([{ body: SECRET }]);
  });

  it("does not tell a mentor who is staff elsewhere that their own student has one", async () => {
    const { p, other, kid, boss, mine } = await setUp();
    await grant({ userId: mine.id, programId: other.id });
    const note = await noteBy(boss, kid.id, p.id);
    const nobody = await refusal(mine, "list_student_notes", { student_id: "nope" });
    expect(await refusal(mine, "list_student_notes", { student_id: kid.id })).toBe(nobody);
    expect(await refusal(mine, "edit_student_note", { note_id: note.id, body: "x" })).toBe(
      await refusal(mine, "edit_student_note", { note_id: "nope", body: "x" })
    );
    expect(await refusal(mine, "delete_student_note", { note_id: note.id })).toBe(await refusal(mine, "delete_student_note", { note_id: "nope" }));
  });

  it("are read newest first, only from the reader's own programs", async () => {
    const { p, other, kid, boss, leader, neighbour } = await setUp();
    await prisma.studentEnrollment.create({ data: { studentId: kid.id, programId: other.id } });
    await noteBy(boss, kid.id, p.id, "First");
    await prisma.studentNote.create({
      data: { studentId: kid.id, programId: p.id, authorId: boss.id, body: "Second", createdAt: new Date(Date.now() + 1000) },
    });
    await noteBy(neighbour, kid.id, other.id, "Research only");

    const got = await read(boss, "list_student_notes", { student_id: kid.id, limit: 1 });
    expect(got.notes).toMatchObject([{ body: "Second", can_edit: true, can_delete: true, program: "Global Admissions" }]);
    expect(got).toMatchObject({ total: 2, next_offset: 1, add_to: [{ program_id: p.id }] });
    const seen = await read(leader, "list_student_notes", { student_id: kid.id });
    expect(seen.notes.map((n: Json) => [n.body, n.can_edit, n.can_delete])).toEqual([
      ["Second", false, false],
      ["First", false, false],
    ]);
    expect(seen.add_to).toEqual([]);
    expect(JSON.stringify([got, seen])).not.toContain("Research only");
  });

  it("are added by an admin, filed under the only program without asking, and not by a leader", async () => {
    const { p, other, kid, boss, leader } = await setUp();
    await said(boss, "add_student_note", { student_id: kid.id, body: "Agreed on a pause." });
    expect(await prisma.studentNote.findMany()).toMatchObject([{ programId: p.id, authorId: boss.id, body: "Agreed on a pause." }]);
    await refusal(leader, "add_student_note", { student_id: kid.id, body: "Hello" });

    await prisma.studentEnrollment.create({ data: { studentId: kid.id, programId: other.id } });
    await grant({ userId: boss.id, programId: other.id });
    expect(await refusal(boss, "add_student_note", { student_id: kid.id, body: "Which one?" })).toMatch(/^program_id: /);
  });

  it("are changed by their writer alone, and deleted by the writer or a platform admin", async () => {
    const { p, kid, boss } = await setUp();
    const second = await admin();
    await grant({ userId: second.id, programId: p.id });
    const note = await noteBy(boss, kid.id, p.id);
    await refusal(second, "edit_student_note", { note_id: note.id, body: "Changed" });
    await refusal(second, "delete_student_note", { note_id: note.id });
    await said(boss, "edit_student_note", { note_id: note.id, body: "Paid in full." });
    expect(await prisma.studentNote.findMany()).toMatchObject([{ body: "Paid in full." }]);
    await said(await platformAdmin(), "delete_student_note", { note_id: note.id });
    expect(await prisma.studentNote.count()).toBe(0);
  });
});
