import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { keepUpload } from "@/lib/mcp/uploads";
import { prisma } from "@/lib/prisma";
import { defaultAttendanceYear } from "@/lib/result-kinds";
import { admin, grant, mentor, pairing, PNG_BYTES, program, student } from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

type Person = Awaited<ReturnType<typeof admin>>;
type Json = Record<string, unknown>;

const YEAR = defaultAttendanceYear();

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

const recording = async (name: string, more: Json = {}) =>
  prisma.program.update({
    where: { id: (await program(name)).id },
    data: { resultCategories: "UNIVERSITY,EXAM,RESEARCH,EXTRACURRICULAR", studentResultCategories: "UNIVERSITY,EXAM", ...more },
  });

/** `p` records results; `ga` does and tracks applications as well. One student in each. */
async function setUp() {
  const [p, ga] = [await recording("Research"), await recording("Global Admissions", { tracksAdmissions: true })];
  const [kid, applicant] = [await student({ programId: p.id, name: "Kid One" }), await student({ programId: ga.id, name: "Kid Two" })];
  const [boss, leader, gaBoss, mine] = [await admin(), await admin(), await admin(), await mentor()];
  await grant({ userId: boss.id, programId: p.id });
  await grant({ userId: leader.id, programId: p.id, role: "LEADER" });
  await grant({ userId: gaBoss.id, programId: ga.id });
  await pairing({ mentorId: mine.id, programId: p.id });
  await pairing({ mentorId: mine.id, programId: ga.id });
  const userOf = (s: { userId: string }) => prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
  return { p, ga, kid, applicant, boss, leader, gaBoss, mine, kidUser: await userOf(kid), applicantUser: await userOf(applicant) };
}

const offer = (studentId: string, programId: string, more: Json = {}) => ({
  student_id: studentId,
  program_id: programId,
  category: "UNIVERSITY",
  title: "Yale University",
  outcome: "ADMITTED",
  attendance_year: YEAR,
  ...more,
});

describe("list_results", () => {
  it("shows only the reader's own programs, with ids for what they may change", async () => {
    const { p, ga, kid, applicant, boss, leader, gaBoss } = await setUp();
    await said(boss, "save_result", offer(kid.id, p.id, { full_aid: true, detail: "History" }));
    await said(gaBoss, "save_result", offer(applicant.id, ga.id, { title: "Rice University" }));

    const got = await read(boss, "list_results");
    expect(got.students).toMatchObject([
      {
        student_id: kid.id,
        name: "Kid One",
        results: [{ category: "UNIVERSITY", title: "Yale University", answer: "Admitted", full_aid: true, detail: "History", source: "STAFF", can_change: true }],
        can_add_results_in: [p.id],
      },
    ]);
    expect(JSON.stringify(got)).not.toMatch(/Rice|Kid Two|@/);
    expect((await read(leader, "list_results")).students[0]).toMatchObject({ results: [{ can_change: false }], can_add_results_in: [] });

    const totals = await read(boss, "list_results", { show: "universities" });
    expect(totals.universities).toMatchObject([{ name: "Yale University", admitted: 1, rejected: 0 }]);
  });

  it("answers another program's id as one that does not exist, and says when a filter is not on offer", async () => {
    const { p, ga, applicant, boss } = await setUp();
    expect(await refusal(boss, "list_results", { program_id: ga.id })).toBe(await refusal(boss, "list_results", { program_id: "nope" }));
    expect(await refusal(boss, "list_results", { student_id: applicant.id })).toBe(await refusal(boss, "list_results", { student_id: "nope" }));
    await refusal(boss, "list_results", { attendance_year: 1999 });
    await prisma.program.update({ where: { id: p.id }, data: { resultCategories: "EXAM" } });
    expect(await refusal(boss, "list_results", { category: "RESEARCH" })).toMatch(/^category: /);
  });

  it("is not for a mentor, a student, or staff whose programs record nothing", async () => {
    const { p, boss, mine, kidUser } = await setUp();
    await refusal(mine, "list_results");
    await refusal(kidUser, "list_results");
    await prisma.program.update({ where: { id: p.id }, data: { resultCategories: "" } });
    await refusal(boss, "list_results");
  });

  it("folds the student's report under staff's entry and says what it said", async () => {
    const { p, kid, boss, kidUser } = await setUp();
    await said(kidUser, "report_my_result", {
      category: "UNIVERSITY",
      title: "Yale University",
      outcome: "WAITLISTED",
      attendance_year: YEAR,
      testimonial: "It took a while.",
    });
    let line = (await read(boss, "list_results")).students[0].results as unknown as Json[];
    expect(line).toMatchObject([{ source: "STUDENT", answer: "Waitlisted", testimonial: "It took a while." }]);
    await said(boss, "save_result", offer(kid.id, p.id));
    line = (await read(boss, "list_results")).students[0].results as unknown as Json[];
    expect(line).toMatchObject([{ source: "STAFF", answer: "Admitted", student_reported: { answer: "Waitlisted" } }]);
    expect(line).toHaveLength(1);
  });
});

describe("save_result", () => {
  const rows = () => prisma.studentResult.findMany({ orderBy: { createdAt: "asc" } });

  it("corrects one by its id, and keeps what was left out", async () => {
    const { p, kid, boss } = await setUp();
    await said(boss, "save_result", offer(kid.id, p.id, { full_aid: true, detail: "History", link: "https://example.com/a" }));
    const [{ id }] = await rows();
    const about = { student_id: kid.id, program_id: p.id, result_id: id };
    await said(boss, "save_result", { ...about, detail: "Law" });
    expect(await rows()).toMatchObject([
      { id, title: "Yale University", outcome: "ADMITTED", attendanceYear: YEAR, fullAid: true, detail: "Law", link: "https://example.com/a" },
    ]);
    await said(boss, "save_result", { ...about, detail: null, outcome: "REJECTED" });
    expect(await rows()).toMatchObject([{ outcome: "REJECTED", fullAid: false, detail: null, link: "https://example.com/a" }]);
    expect(await refusal(boss, "save_result", { ...about, category: "RESEARCH" })).toMatch(/^category: /);
  });

  it("takes the same thing entered again for the same result, and keeps what the second left out", async () => {
    const { p, kid, boss } = await setUp();
    await said(boss, "save_result", offer(kid.id, p.id, { detail: "History", link: "https://example.com/a" }));
    expect(await said(boss, "save_result", offer(kid.id, p.id, { title: "yale university", outcome: "DEFERRED" }))).toContain("Before: Yale University, Admitted.");
    expect(await rows()).toMatchObject([{ outcome: "DEFERRED", detail: "History", link: "https://example.com/a" }]);
  });

  it("records an exam and corrects its score alone", async () => {
    const { p, kid, boss } = await setUp();
    const about = { student_id: kid.id, program_id: p.id };
    await said(boss, "save_result", { ...about, category: "EXAM", exam: "IELTS", score: "7.5" });
    await said(boss, "save_result", { ...about, category: "EXAM", exam: "OTHER", title: "Olympiad", score: "12" });
    const [ielts, other] = await rows();
    await said(boss, "save_result", { ...about, result_id: ielts.id, score: "8" });
    await said(boss, "save_result", { ...about, result_id: other.id, score: "14" });
    expect(await rows()).toMatchObject([
      { title: "IELTS", score: "8.0" },
      { title: "Olympiad", score: "14" },
    ]);
  });

  it("puts a SAT where the application keeps it, and says a link has no place there", async () => {
    const { ga, applicant, gaBoss } = await setUp();
    const sat = { student_id: applicant.id, program_id: ga.id, category: "EXAM", exam: "SAT", score: "1500" };
    expect(await refusal(gaBoss, "save_result", { ...sat, link: "https://example.com/a" })).toMatch(/^link: /);
    expect(await said(gaBoss, "save_result", sat)).toContain("on the student's application");
    expect(await prisma.studentApplication.findMany()).toMatchObject([{ sat: 1500 }]);
    expect(await rows()).toEqual([]);
    expect((await read(gaBoss, "list_results")).students[0].results).toMatchObject([{ title: "SAT", answer: "1500", source: "SAT" }]);
  });

  it("says which score on the application it replaced, whatever the exam was called", async () => {
    const { ga, p, applicant, kid, gaBoss, boss } = await setUp();
    const exam = { student_id: applicant.id, program_id: ga.id, category: "EXAM" };
    await prisma.studentApplication.create({ data: { studentId: applicant.id, sat: 1550 } });
    expect(await said(gaBoss, "save_result", { ...exam, exam: "SAT", score: "1000" })).toContain("on the student's application, replacing 1550.");
    const named = { ...exam, exam: "OTHER", title: "SAT" };
    expect(await refusal(gaBoss, "save_result", { ...named, score: "900", link: "https://example.com/a" })).toMatch(/^link: /);
    expect(await said(gaBoss, "save_result", { ...named, score: "900" })).toContain("on the student's application, replacing 1000.");
    await said(gaBoss, "save_result", { ...exam, exam: "AP", ap_subject: "Calculus BC", score: "5" });
    expect(await said(gaBoss, "save_result", { ...exam, exam: "AP", ap_subject: "Calculus BC", score: "1" })).toContain("replacing 5.");
    expect(await said(gaBoss, "save_result", { ...exam, exam: "AP", ap_subject: "Calculus BC", score: "1" })).not.toContain("replacing");
    // Where nothing is tracked, it is a result like any other.
    expect(await said(boss, "save_result", { ...exam, student_id: kid.id, program_id: p.id, exam: "SAT", score: "1000" })).not.toContain("application");
  });

  it("is one entry when an app sends the same one twice at once", async () => {
    const { p, kid, boss, kidUser } = await setUp();
    const ielts = { program_id: p.id, category: "EXAM", exam: "IELTS", score: "7.5" };
    await Promise.all([1, 2].map(() => said(boss, "save_result", { student_id: kid.id, ...ielts })));
    await Promise.all([1, 2].map(() => said(kidUser, "report_my_result", ielts)));
    expect((await rows()).length).toBe(2);
  });

  it("refuses what the kind has no place for, under the tool's own names", async () => {
    const { p, kid, boss } = await setUp();
    const about = { student_id: kid.id, program_id: p.id };
    expect(await refusal(boss, "save_result", { ...about, category: "EXAM", exam: "SAT", score: "1500", outcome: "ADMITTED" })).toMatch(/^outcome: /);
    expect(await refusal(boss, "save_result", offer(kid.id, p.id, { outcome: "REJECTED", full_aid: true }))).toMatch(/^full_aid: /);
    expect(await refusal(boss, "save_result", { ...about, category: "RESEARCH", title: "J", outcome: "PUBLISHED", attendance_year: YEAR })).toMatch(/^attendance_year: /);
    expect(await refusal(boss, "save_result", offer(kid.id, p.id, { attendance_year: 1990 }))).toMatch(/^attendance_year: /);
    expect(await refusal(boss, "save_result", { ...about, category: "EXAM", exam: "AP", ap_subject: "Calculus", score: "5" })).toMatch(/^ap_subject: /);
    expect(await refusal(boss, "save_result", about)).toMatch(/^category: /);
    expect(await rows()).toEqual([]);
  });

  it("refuses a leader, another program's admin, a mentor and the student, writing nothing", async () => {
    const { p, ga, kid, applicant, boss, leader, gaBoss, mine, kidUser } = await setUp();
    for (const person of [leader, gaBoss, mine, kidUser]) await refusal(person, "save_result", offer(kid.id, p.id));
    const nobody = await refusal(boss, "save_result", offer("nope", p.id));
    expect(await refusal(boss, "save_result", offer(applicant.id, p.id))).toBe(nobody);
    expect(await refusal(boss, "save_result", offer(applicant.id, ga.id))).toBe(nobody);
    expect(await rows()).toEqual([]);
  });
});

describe("remove_result", () => {
  it("removes an entry, and answers somebody else's id as one that does not exist", async () => {
    const { p, kid, boss, leader, gaBoss } = await setUp();
    await said(boss, "save_result", offer(kid.id, p.id));
    const { id } = await prisma.studentResult.findFirstOrThrow();
    const nobody = await refusal(boss, "remove_result", { result_id: "nope" });
    expect(await refusal(gaBoss, "remove_result", { result_id: id })).toBe(nobody);
    expect(await refusal(leader, "remove_result", { result_id: id })).toBe(nobody);
    expect(await said(boss, "remove_result", { result_id: id })).toContain("It was Yale University, Admitted, for Kid One.");
    expect(await prisma.studentResult.count()).toBe(0);
  });
});

describe("entry year", () => {
  it("is set and cleared once there is a university on the list, by the application's admin", async () => {
    const { applicant, kid, gaBoss, boss, mine } = await setUp();
    await refusal(gaBoss, "set_entry_year", { student_id: applicant.id, entry_year: YEAR });
    const yale = await prisma.university.create({ data: { name: "Yale University", nameKey: "yale university", supplementalWords: 0 } });
    await prisma.studentUniversity.create({ data: { studentId: applicant.id, universityId: yale.id } });

    await said(gaBoss, "set_entry_year", { student_id: applicant.id, entry_year: YEAR });
    expect((await read(gaBoss, "list_results")).students[0]).toMatchObject({ entry_year: YEAR });
    for (const person of [boss, mine]) await refusal(person, "set_entry_year", { student_id: applicant.id, entry_year: null });
    await refusal(boss, "set_entry_year", { student_id: kid.id, entry_year: YEAR });
    expect(await refusal(gaBoss, "set_entry_year", { student_id: applicant.id, entry_year: 1990 })).toMatch(/^entry_year: /);
    await said(gaBoss, "set_entry_year", { student_id: applicant.id, entry_year: null });
    expect(await prisma.studentApplication.findMany()).toMatchObject([{ entryYear: null }]);
  });
});

describe("photos", () => {
  const uploaded = async (user: Person) => {
    const made = (await callTool(user, "create_upload_link", { purpose: "result_photo", label: "Offer letter" })).structuredContent as { upload_id: string };
    const kept = await keepUpload(user.id, made.upload_id, new Blob([PNG_BYTES], { type: "image/png" }));
    expect(kept).toMatchObject({ ok: true });
    return made.upload_id;
  };

  it("adds one, shows it, and removes it", async () => {
    const { applicant, gaBoss } = await setUp();
    await said(gaBoss, "add_result_photo", { student_id: applicant.id, upload_id: await uploaded(gaBoss) });
    const [photo_id] = (await read(gaBoss, "list_results")).students[0].photo_ids as string[];
    const seen = await callTool(gaBoss, "get_result_photo", { photo_id });
    expect(seen.content.some((part) => part.type === "image")).toBe(true);
    await said(gaBoss, "remove_result_photo", { student_id: applicant.id, photo_id });
    expect(await prisma.resultPhoto.count()).toBe(0);
  });

  it("is kept from another program's admin in the words of one that is not there", async () => {
    const { applicant, gaBoss, boss, mine } = await setUp();
    await said(gaBoss, "add_result_photo", { student_id: applicant.id, upload_id: await uploaded(gaBoss) });
    const { id: photo_id } = await prisma.resultPhoto.findFirstOrThrow();
    const nobody = await refusal(boss, "get_result_photo", { photo_id: "nope" });
    expect(await refusal(boss, "get_result_photo", { photo_id })).toBe(nobody);
    await refusal(boss, "remove_result_photo", { student_id: applicant.id, photo_id });
    await refusal(mine, "remove_result_photo", { student_id: applicant.id, photo_id });
    await refusal(boss, "add_result_photo", { student_id: applicant.id, upload_id: await uploaded(boss) });
    expect(await prisma.resultPhoto.count()).toBe(1);
  });
});

describe("a student's own reports", () => {
  it("are sent, corrected without losing what was left out, and taken back", async () => {
    const { p, kid, kidUser, boss } = await setUp();
    await said(boss, "save_result", offer(kid.id, p.id, { title: "Rice University" }));
    const report = { category: "UNIVERSITY", title: "Yale University", attendance_year: YEAR };
    await said(kidUser, "report_my_result", { ...report, outcome: "DEFERRED", detail: "History", testimonial: "Start early." });
    expect(await said(kidUser, "report_my_result", { ...report, outcome: "ADMITTED" })).toContain("Before: Yale University, Deferred.");
    const mine = await read(kidUser, "list_my_reported_results");
    expect(mine.reports).toMatchObject([{ title: "Yale University", answer: "Admitted", detail: "History", testimonial: "Start early." }]);
    expect(mine.report_to).toMatchObject([{ program_id: p.id, categories: ["UNIVERSITY", "EXAM"] }]);
    // What staff recorded about them is staff's.
    expect(JSON.stringify(mine)).not.toContain("Rice");

    await said(kidUser, "remove_my_result", { result_id: mine.reports[0].result_id });
    expect((await prisma.studentResult.findMany()).map((r) => r.title)).toEqual(["Rice University"]);
  });

  it("cannot touch staff's entry or another student's report", async () => {
    const { p, kid, kidUser, applicantUser, boss } = await setUp();
    await said(boss, "save_result", offer(kid.id, p.id, { title: "Rice University" }));
    await said(applicantUser, "report_my_result", { category: "EXAM", exam: "IELTS", score: "7" });
    const nobody = await refusal(kidUser, "remove_my_result", { result_id: "nope" });
    for (const row of await prisma.studentResult.findMany()) {
      expect(await refusal(kidUser, "remove_my_result", { result_id: row.id })).toBe(nobody);
    }
    expect(await prisma.studentResult.count()).toBe(2);
  });

  it("go only to a program of theirs that asks, for a kind it asks for", async () => {
    const { p, ga, kidUser, mine } = await setUp();
    const exam = { category: "EXAM", exam: "IELTS", score: "7" };
    expect(await refusal(kidUser, "report_my_result", { ...exam, program_id: ga.id })).toMatch(/^program_id: /);
    expect(await refusal(kidUser, "report_my_result", { category: "RESEARCH", title: "J", outcome: "PUBLISHED" })).toMatch(/^category: /);
    await refusal(mine, "report_my_result", exam);
    await prisma.program.update({ where: { id: p.id }, data: { studentResultCategories: "" } });
    await refusal(kidUser, "report_my_result", exam);
    expect(await callTool(kidUser, "list_my_reported_results")).toMatchObject({ structuredContent: { report_to: [], reports: [] } });
    expect(await prisma.studentResult.count()).toBe(0);
  });
});
