import { describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, enroll, grant, program, student } from "@/test/db";

/**
 * Results in every program: who may record one, what a student may report,
 * what each program's admin reads, and how the rows about one thing become
 * one line.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const {
  removeOwnResult,
  removeResult,
  reportResult,
  saveEntryYear,
  saveResult,
  setProgramResultCategories,
} = await import("@/lib/actions/results");
const { reportPrograms, resultCards, resultsPrograms } = await import("@/lib/results");
const { defaultAttendanceYear, mergeResults, parseResultFields } = await import("@/lib/result-kinds");

function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    for (const one of Array.isArray(v) ? v : [v]) data.append(k, one);
  }
  return data;
}

const YEAR = String(defaultAttendanceYear());

/** Global Admissions with an admin and one student, nothing switched on. */
async function setup() {
  const ga = await program("Global Admissions");
  const boss = await admin("GA admin");
  await grant({ userId: boss.id, programId: ga.id });
  const kid = await student({ programId: ga.id });
  actor.value = boss;
  return { ga, boss, kid };
}

const cardsFor = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return resultCards(await resultsPrograms(user));
};

const offer = (kid: { id: string }, programId: string, more: Record<string, string> = {}) =>
  form({
    studentProfileId: kid.id,
    programId,
    category: "UNIVERSITY",
    title: "Yale University",
    outcome: "ADMITTED",
    attendanceYear: YEAR,
    ...more,
  });

describe("reading a result form", () => {
  it("asks a university result for its answer and its year of attendance", () => {
    const base = { category: "UNIVERSITY", title: " Yale   University " };
    expect(parseResultFields(form({ ...base, attendanceYear: YEAR }))).toMatchObject({ field: "outcome" });
    expect(parseResultFields(form({ ...base, outcome: "ADMITTED" }))).toMatchObject({
      field: "attendanceYear",
    });
    expect(parseResultFields(form({ ...base, outcome: "REJECTED", attendanceYear: YEAR, fullAid: "on" }))).toEqual({
      value: {
        category: "UNIVERSITY",
        title: "Yale University",
        titleKey: "yale university",
        detail: null,
        outcome: "REJECTED",
        score: null,
        attendanceYear: Number(YEAR),
        // Aid belongs to an offer, never to a rejection.
        fullAid: false,
        link: null,
      },
    });
  });

  it("checks an exam's score by the exam", () => {
    const exam = (fields: Record<string, string>) => parseResultFields(form({ category: "EXAM", ...fields }));
    expect(exam({ exam: "SAT", score: "1455" })).toMatchObject({ field: "score" });
    expect(exam({ exam: "SAT", score: "1450" })).toMatchObject({ value: { title: "SAT", score: "1450" } });
    expect(exam({ exam: "AP", subject: "Biology", score: "6" })).toMatchObject({ field: "score" });
    expect(exam({ exam: "AP", subject: "Biology", score: "5" })).toMatchObject({
      value: { title: "AP Biology", score: "5", outcome: null, attendanceYear: null },
    });
    expect(exam({ exam: "IELTS", score: "7" })).toMatchObject({ value: { title: "IELTS", score: "7.0" } });
    expect(exam({ exam: "OTHER", score: "B2" })).toMatchObject({ field: "title" });
    expect(exam({ exam: "OTHER", title: "Goethe-Zertifikat", score: "B2" })).toMatchObject({
      value: { title: "Goethe-Zertifikat", score: "B2" },
    });
  });

  it("refuses a link that is not one, and an answer from another kind", () => {
    const research = { category: "RESEARCH", title: "Journal of Emerging Investigators" };
    expect(parseResultFields(form({ ...research, outcome: "PUBLISHED", link: "jei.org" }))).toMatchObject({
      field: "link",
    });
    expect(parseResultFields(form({ ...research, outcome: "DEFERRED" }))).toMatchObject({ field: "outcome" });
    expect(parseResultFields(form({ ...research, outcome: "PUBLISHED" }))).toMatchObject({
      value: { outcome: "PUBLISHED", attendanceYear: null },
    });
  });
});

describe("recording a result", () => {
  it("lets a program's admin record every kind, in a program that tracks no applications", async () => {
    const { ga, boss, kid } = await setup();
    expect(await saveResult(null, offer(kid, ga.id, { detail: "Economics", fullAid: "on" }))).toMatchObject({
      ok: true,
    });
    expect(
      await saveResult(
        null,
        form({ studentProfileId: kid.id, programId: ga.id, category: "EXAM", exam: "SAT", score: "1520" })
      )
    ).toMatchObject({ ok: true, message: "SAT: 1520." });
    expect(
      await saveResult(
        null,
        form({
          studentProfileId: kid.id,
          programId: ga.id,
          category: "EXTRACURRICULAR",
          title: "YYGS",
          outcome: "ADMITTED",
          attendanceYear: YEAR,
        })
      )
    ).toMatchObject({ ok: true });

    const [card] = await cardsFor(boss.id);
    expect(card.application).toBeNull();
    expect(card.lines.map((l) => [l.category, l.title, l.outcome ?? l.score, l.year, l.fullAid])).toEqual([
      ["UNIVERSITY", "Yale University", "ADMITTED", Number(YEAR), true],
      ["EXAM", "SAT", "1520", null, false],
      ["EXTRACURRICULAR", "YYGS", "ADMITTED", Number(YEAR), false],
    ]);
    // Not on an application: this program has none.
    expect(await prisma.studentApplication.count()).toBe(0);
  });

  it("keeps one row for the same thing entered twice", async () => {
    const { ga, kid } = await setup();
    await saveResult(null, offer(kid, ga.id, { outcome: "DEFERRED" }));
    expect(await saveResult(null, offer(kid, ga.id, { title: "yale  university" }))).toMatchObject({
      ok: true,
      message: "yale university updated.",
    });
    const rows = await prisma.studentResult.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "ADMITTED", byStudent: false });
  });

  it("refuses a LEADER, an admin of another program, and a student who is only visiting", async () => {
    const { ga, kid } = await setup();
    const leader = await admin("Leader");
    await grant({ userId: leader.id, programId: ga.id, role: "LEADER" });
    actor.value = leader;
    expect(await saveResult(null, offer(kid, ga.id))).toMatchObject({ ok: false });

    const fs = await program("Full Support");
    const fsAdmin = await admin("FS admin");
    await grant({ userId: fsAdmin.id, programId: fs.id });
    actor.value = fsAdmin;
    // Not their program, and not a program the student is in.
    expect(await saveResult(null, offer(kid, ga.id))).toMatchObject({ ok: false });
    expect(await saveResult(null, offer(kid, fs.id))).toMatchObject({ ok: false });

    // Lent to Full Support for a few hours: still Global Admissions' student.
    const exchange = await prisma.programExchange.create({
      data: {
        studentId: kid.id,
        fromProgramId: ga.id,
        toProgramId: fs.id,
        minutes: 420,
        deadline: new Date(Date.now() + 30 * 86_400_000),
        sentById: fsAdmin.id,
      },
    });
    await prisma.studentEnrollment.create({
      data: { studentId: kid.id, programId: fs.id, exchangeId: exchange.id },
    });
    expect(await saveResult(null, offer(kid, fs.id))).toMatchObject({ ok: false });
    expect(await prisma.studentResult.count()).toBe(0);
    expect(await cardsFor(fsAdmin.id)).toEqual([]);
  });

  it("shows each program's admin that program's results and not the other's", async () => {
    const { ga, boss, kid } = await setup();
    const sat = await program("SAT");
    await enroll({ studentId: kid.id, programId: sat.id });
    const satAdmin = await admin("SAT admin");
    await grant({ userId: satAdmin.id, programId: sat.id });

    await saveResult(null, offer(kid, ga.id));
    actor.value = satAdmin;
    await saveResult(
      null,
      form({ studentProfileId: kid.id, programId: sat.id, category: "EXAM", exam: "SAT", score: "1500" })
    );

    expect((await cardsFor(boss.id))[0].lines.map((l) => l.title)).toEqual(["Yale University"]);
    expect((await cardsFor(satAdmin.id))[0].lines.map((l) => l.title)).toEqual(["SAT"]);
    // And neither may remove the other's.
    const yale = await prisma.studentResult.findFirstOrThrow({ where: { programId: ga.id } });
    expect(await removeResult(null, form({ id: yale.id }))).toMatchObject({ ok: false });
    actor.value = boss;
    expect(await removeResult(null, form({ id: yale.id }))).toMatchObject({ ok: true });
  });

  it("writes a SAT and an AP score to the application where the program tracks one", async () => {
    const fs = await program("Full Support");
    await prisma.program.update({ where: { id: fs.id }, data: { tracksAdmissions: true } });
    const boss = await admin("FS admin");
    await grant({ userId: boss.id, programId: fs.id });
    const kid = await student({ programId: fs.id });
    actor.value = boss;

    const exam = (fields: Record<string, string>) =>
      saveResult(null, form({ studentProfileId: kid.id, programId: fs.id, category: "EXAM", ...fields }));
    expect(await exam({ exam: "SAT", score: "1540" })).toMatchObject({ ok: true });
    expect(await exam({ exam: "AP", subject: "Calculus BC", score: "5" })).toMatchObject({ ok: true });
    expect(await exam({ exam: "TOEFL", score: "110" })).toMatchObject({ ok: true });

    expect(await prisma.studentApplication.findUnique({ where: { studentId: kid.id } })).toMatchObject({
      sat: 1540,
    });
    expect(await prisma.studentApScore.findMany()).toMatchObject([{ subject: "Calculus BC", score: 5 }]);
    // Only the exam the application has no place for is a row.
    expect((await prisma.studentResult.findMany()).map((r) => r.title)).toEqual(["TOEFL"]);
    const [card] = await cardsFor(boss.id);
    expect(card.lines.map((l) => [l.title, l.score, l.items[0].source])).toEqual([
      ["AP Calculus BC", "5", "AP"],
      ["SAT", "1540", "SAT"],
      ["TOEFL", "110", "STAFF"],
    ]);
  });

  it("dates a university list's decisions with the application's year of attendance", async () => {
    const fs = await program("Full Support");
    await prisma.program.update({ where: { id: fs.id }, data: { tracksAdmissions: true } });
    const boss = await admin("FS admin");
    await grant({ userId: boss.id, programId: fs.id });
    const kid = await student({ programId: fs.id });
    const mit = await prisma.university.create({ data: { name: "MIT", nameKey: "mit", supplementalWords: 0 } });
    await prisma.studentUniversity.create({
      data: { studentId: kid.id, universityId: mit.id, decision: "ADMITTED" },
    });

    actor.value = boss;
    expect(await saveEntryYear(null, form({ studentProfileId: kid.id, entryYear: "1999" }))).toMatchObject({
      ok: false,
    });
    expect(await saveEntryYear(null, form({ studentProfileId: kid.id, entryYear: YEAR }))).toMatchObject({
      ok: true,
    });
    expect((await cardsFor(boss.id))[0].lines[0]).toMatchObject({ title: "MIT", year: Number(YEAR) });

    // Somebody with no part in the application cannot move its year.
    const other = await admin("GA admin");
    await grant({ userId: other.id, programId: (await program("Global Admissions")).id });
    actor.value = other;
    expect(await saveEntryYear(null, form({ studentProfileId: kid.id, entryYear: "" }))).toMatchObject({
      ok: false,
    });
  });
});

describe("a student's own report", () => {
  const report = (programId: string, more: Record<string, string> = {}) =>
    reportResult(
      null,
      form({
        programId,
        category: "UNIVERSITY",
        title: "Yale University",
        outcome: "REJECTED",
        attendanceYear: YEAR,
        ...more,
      })
    );

  it("is refused until the program asks for that kind, and then is read by its admins", async () => {
    const { ga, boss, kid } = await setup();
    actor.value = { id: kid.userId };
    expect(await report(ga.id)).toMatchObject({ ok: false, field: "category" });
    expect((await reportPrograms(kid.userId))?.programs).toEqual([]);

    actor.value = boss;
    expect(
      await setProgramResultCategories(
        null,
        form({ programId: ga.id, record: ["UNIVERSITY", "EXTRACURRICULAR"], report: ["UNIVERSITY", "EXAM"] })
      )
    ).toMatchObject({ ok: true });
    // Exams are not recorded here, so students are not asked for them either.
    expect(await prisma.program.findUniqueOrThrow({ where: { id: ga.id } })).toMatchObject({
      resultCategories: "UNIVERSITY,EXTRACURRICULAR",
      studentResultCategories: "UNIVERSITY",
    });
    expect((await reportPrograms(kid.userId))?.programs).toEqual([
      { id: ga.id, name: "Global Admissions", categories: ["UNIVERSITY"] },
    ]);

    actor.value = { id: kid.userId };
    expect(await report(ga.id, { testimonial: "  The essay sessions helped.  " })).toMatchObject({ ok: true });
    expect(await reportResult(null, form({ programId: ga.id, category: "EXAM", exam: "SAT", score: "1500" }))).toMatchObject({
      ok: false,
      field: "category",
    });

    const [card] = await cardsFor(boss.id);
    expect(card.lines).toMatchObject([
      {
        title: "Yale University",
        outcome: "REJECTED",
        reported: true,
        testimonial: "The essay sessions helped.",
      },
    ]);
  });

  it("replaces their earlier report, and is theirs alone to take back", async () => {
    const { ga, kid } = await setup();
    await prisma.program.update({ where: { id: ga.id }, data: { studentResultCategories: "UNIVERSITY" } });
    actor.value = { id: kid.userId };
    await report(ga.id, { outcome: "WAITLISTED" });
    expect(await report(ga.id, { outcome: "ADMITTED" })).toMatchObject({ ok: true });
    const rows = await prisma.studentResult.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "ADMITTED", byStudent: true, studentId: kid.id });

    const other = await student({ programId: ga.id });
    actor.value = { id: other.userId };
    expect(await removeOwnResult(null, form({ id: rows[0].id }))).toMatchObject({ ok: false });
    actor.value = { id: kid.userId };
    expect(await removeOwnResult(null, form({ id: rows[0].id }))).toMatchObject({ ok: true });
    expect(await prisma.studentResult.count()).toBe(0);
  });

  it("cannot be sent to a program that is not theirs, or by staff", async () => {
    const { ga, boss, kid } = await setup();
    const fs = await program("Full Support");
    await prisma.program.updateMany({ data: { studentResultCategories: "UNIVERSITY" } });
    actor.value = { id: kid.userId };
    expect(await report(fs.id)).toMatchObject({ ok: false, field: "programId" });
    actor.value = boss;
    expect(await report(ga.id)).toMatchObject({ ok: false });
    expect(await prisma.studentResult.count()).toBe(0);
  });

  it("never replaces what staff recorded, and stands under it as one line", async () => {
    const { ga, boss, kid } = await setup();
    await prisma.program.update({ where: { id: ga.id }, data: { studentResultCategories: "UNIVERSITY" } });
    await saveResult(null, offer(kid, ga.id, { outcome: "WAITLISTED" }));
    actor.value = { id: kid.userId };
    await report(ga.id, { outcome: "ADMITTED", testimonial: "Got off the waitlist." });

    expect(await prisma.studentResult.count()).toBe(2);
    const [card] = await cardsFor(boss.id);
    expect(card.lines).toHaveLength(1);
    expect(card.lines[0]).toMatchObject({
      outcome: "WAITLISTED",
      reported: false,
      testimonial: "Got off the waitlist.",
    });
    expect(card.lines[0].items.map((i) => [i.source, i.outcome])).toEqual([
      ["STAFF", "WAITLISTED"],
      ["STUDENT", "ADMITTED"],
    ]);
  });
});

describe("which kinds a program records", () => {
  it("hides a kind that is unticked and keeps what was entered", async () => {
    const { ga, boss, kid } = await setup();
    await saveResult(null, offer(kid, ga.id));
    await setProgramResultCategories(null, form({ programId: ga.id, record: ["EXAM"] }));
    expect((await cardsFor(boss.id))[0].lines).toEqual([]);
    expect(await saveResult(null, offer(kid, ga.id))).toMatchObject({ ok: false, field: "category" });

    await setProgramResultCategories(null, form({ programId: ga.id, record: ["EXAM", "UNIVERSITY"] }));
    expect((await cardsFor(boss.id))[0].lines.map((l) => l.title)).toEqual(["Yale University"]);
  });

  it("takes Results away from a program that records nothing, and is the program's own to change", async () => {
    const { ga, boss } = await setup();
    const outsider = await admin("FS admin");
    await grant({ userId: outsider.id, programId: (await program("Full Support")).id });
    actor.value = outsider;
    expect(await setProgramResultCategories(null, form({ programId: ga.id }))).toMatchObject({ ok: false });

    actor.value = boss;
    expect(await setProgramResultCategories(null, form({ programId: ga.id }))).toMatchObject({ ok: true });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: boss.id } });
    expect(await resultsPrograms(user)).toEqual([]);
  });
});

describe("folding items into lines", () => {
  const item = (more: Partial<Parameters<typeof mergeResults>[0][number]>) => ({
    id: "x",
    source: "STAFF" as const,
    programId: "p",
    category: "UNIVERSITY" as const,
    title: "Harvard",
    detail: null,
    outcome: null,
    score: null,
    year: null,
    fullAid: false,
    link: null,
    testimonial: null,
    ...more,
  });

  it("gives a university still waiting on the list the answer the student reported", () => {
    const [line, ...rest] = mergeResults([
      item({ source: "STUDENT", title: "harvard", outcome: "ADMITTED", year: 2027, fullAid: true }),
      item({ source: "LIST", id: "list" }),
    ]);
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      title: "Harvard",
      outcome: "ADMITTED",
      year: 2027,
      fullAid: true,
      reported: true,
    });
    expect(line.items.map((i) => i.source)).toEqual(["LIST", "STUDENT"]);
  });

  it("orders by kind, then good news, then what is open, then what closed", () => {
    const lines = mergeResults([
      item({ category: "EXAM", title: "SAT", score: "1500" }),
      item({ title: "Brown", outcome: "REJECTED" }),
      item({ title: "Cornell" }),
      item({ title: "Amherst", outcome: "WAITLISTED" }),
      item({ title: "Yale", outcome: "ADMITTED" }),
    ]);
    expect(lines.map((l) => l.title)).toEqual(["Yale", "Amherst", "Cornell", "Brown", "SAT"]);
  });
});
