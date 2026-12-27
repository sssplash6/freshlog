import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, enroll, grant, mentor, pairing, program, student } from "@/test/db";

/**
 * Results for the app: the board, one student's card, the application's own
 * results (decisions, AP scores, the SAT, the year, photos) and a student's
 * own reports, each through the website's reader or action, with its rules.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const board = await import("@/app/api/v1/results/route");
const result = await import("@/app/api/v1/results/[id]/route");
const card = await import("@/app/api/v1/students/[id]/results/route");
const correction = await import("@/app/api/v1/students/[id]/results/[resultId]/route");
const decision = await import("@/app/api/v1/students/[id]/universities/[rowId]/decision/route");
const apScores = await import("@/app/api/v1/students/[id]/ap-scores/route");
const apScore = await import("@/app/api/v1/students/[id]/ap-scores/[scoreId]/route");
const sat = await import("@/app/api/v1/students/[id]/application/sat/route");
const year = await import("@/app/api/v1/students/[id]/application/year/route");
const photos = await import("@/app/api/v1/students/[id]/result-photos/route");
const photo = await import("@/app/api/v1/students/[id]/result-photos/[photoId]/route");
const bytes = await import("@/app/api/v1/result-photos/[id]/route");
const own = await import("@/app/api/v1/student/results/route");
const ownOne = await import("@/app/api/v1/student/results/[id]/route");
const lists = await import("@/app/api/v1/students/[id]/universities/route");
const page = await import("@/app/api/v1/students/[id]/admin/route");
const { meFor } = await import("@/lib/api/v1/me");
const { defaultAttendanceYear } = await import("@/lib/result-kinds");

const json = (method: string, body: unknown) =>
  new Request("http://test", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const body = async (response: Response | Promise<Response>) => (await response).json();
const as = (user: { id: string }) => (actor.value = { id: user.id });
const YEAR = defaultAttendanceYear();
const png = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], { type: "image/png" });

/** Full Support (tracks applications) with an admin and Aziz; Global Admissions, which doesn't, with Aziz in it too. */
async function setup() {
  const fs = await program("Full Support");
  await prisma.program.update({ where: { id: fs.id }, data: { tracksAdmissions: true } });
  const ga = await program("Global Admissions");
  const nodira = await admin("Nodira Aliyeva");
  await grant({ userId: nodira.id, programId: fs.id });
  await grant({ userId: nodira.id, programId: ga.id });
  const aziz = await student({ programId: fs.id, name: "Aziz Tursunov" });
  await enroll({ studentId: aziz.id, programId: ga.id });
  as(nodira);
  return { fs, ga, nodira, aziz };
}

beforeEach(() => {
  actor.value = null;
});

describe("the application's own results", () => {
  it("records decisions, AP scores, the SAT and the year through the website's actions, and the record reads them", async () => {
    const { aziz } = await setup();
    const id = aziz.id;
    expect(await body(lists.POST(json("POST", { name: "Yale University", words: 650 }), ctx({ id })))).toMatchObject({ ok: true });
    const row = (await prisma.studentUniversity.findFirstOrThrow({ where: { studentId: id } })).id;

    expect(await body(decision.PUT(json("PUT", { decision: "ADMITTED" }), ctx({ id, rowId: row })))).toEqual({ ok: true, message: "Yale University: admitted." });
    expect(await body(decision.PUT(json("PUT", { decision: "MAYBE" }), ctx({ id, rowId: row })))).toMatchObject({ ok: false, field: "decision" });
    expect(await body(apScores.POST(json("POST", { subject: "Calculus BC", score: "5" }), ctx({ id })))).toEqual({ ok: true, message: "AP Calculus BC: 5." });
    expect(await body(apScores.POST(json("POST", { subject: "Calculus BC", score: "7" }), ctx({ id })))).toMatchObject({ ok: false, field: "score" });
    expect(await body(apScores.POST(json("POST", { subject: "Basket weaving", score: "5" }), ctx({ id })))).toMatchObject({ ok: false, field: "subject" });
    expect(await body(sat.PUT(json("PUT", { sat: "1510" }), ctx({ id })))).toEqual({ ok: true, message: "SAT: 1510." });
    expect(await body(year.PUT(json("PUT", { entryYear: YEAR }), ctx({ id })))).toEqual({ ok: true, message: `Year of attendance: ${YEAR}.` });
    expect(await body(year.PUT(json("PUT", { entryYear: 1990 }), ctx({ id })))).toMatchObject({ ok: false, field: "entryYear" });

    const record = await body(page.GET(new Request("http://test"), ctx({ id })));
    expect(record.results).toBe(true);
    expect(record.application).toMatchObject({ sat: 1510, editable: true });
    expect(record.application.universities[0]).toMatchObject({ university: { name: "Yale University" }, decision: "ADMITTED" });
    expect(record.application.apScores).toEqual([{ id: expect.any(String), subject: "Calculus BC", score: 5 }]);
    expect(record.application.apSubjects).toContain("Calculus BC");

    const ap = record.application.apScores[0].id;
    expect(await body(apScore.DELETE(new Request("http://test"), ctx({ id, scoreId: ap })))).toEqual({ ok: true, message: "AP score removed." });
    expect(await body(decision.PUT(json("PUT", { decision: null }), ctx({ id, rowId: row })))).toEqual({ ok: true, message: "Yale University: waiting for a decision." });
    expect(await body(year.PUT(json("PUT", { entryYear: null }), ctx({ id })))).toEqual({ ok: true, message: "Year of attendance cleared." });
    expect(await body(sat.PUT(json("PUT", { sat: "" }), ctx({ id })))).toEqual({ ok: true, message: "SAT cleared." });
  });

  it("gives a mentor who works with them the decisions and AP scores, but not the results only staff read", async () => {
    const { fs, aziz } = await setup();
    await prisma.studentApScore.create({ data: { studentId: aziz.id, subject: "Biology", score: 4 } });
    const kamola = await mentor("Kamola");
    await pairing({ mentorId: kamola.id, programId: fs.id });
    as(kamola);
    expect(await body(apScores.POST(json("POST", { subject: "Chemistry", score: "3" }), ctx({ id: aziz.id })))).toMatchObject({ ok: true });
    // Their card on Results is staff's: a mentor without a grant there has none.
    expect((await card.GET(new Request("http://test"), ctx({ id: aziz.id }))).status).toBe(404);
    expect(await body(card.POST(json("POST", { programId: fs.id, category: "EXAM", exam: "IELTS", score: "7.5" }), ctx({ id: aziz.id })))).toEqual({
      ok: false,
      error: "You can't change that student's results.",
    });
  });

  it("refuses a stranger in the action's words", async () => {
    const { aziz } = await setup();
    as(await mentor("Stranger"));
    expect(await body(apScores.POST(json("POST", { subject: "Biology", score: "5" }), ctx({ id: aziz.id })))).toEqual({
      ok: false,
      error: "You can't change that student's application.",
    });
    expect(await body(sat.PUT(json("PUT", { sat: 1500 }), ctx({ id: aziz.id })))).toMatchObject({ ok: false, field: "sat" });
  });
});

describe("photos on a Results card", () => {
  const upload = (id: string, file: Blob) => {
    const form = new FormData();
    form.append("photo", file, "photo.jpg");
    // A body naming another student changes nothing: the card is the path's.
    form.append("studentProfileId", "somebody-else");
    return photos.POST(new Request("http://test", { method: "POST", body: form }), ctx({ id }));
  };

  it("are added from multipart, served under the bearer to the application's readers only, and removed", async () => {
    const { aziz } = await setup();
    expect(await body(upload(aziz.id, png()))).toEqual({ ok: true, message: "Photo added." });
    expect(await body(upload(aziz.id, new Blob(["<script>"], { type: "image/png" })))).toMatchObject({ ok: false, field: "photo" });
    expect(await body(photos.POST(json("POST", {}), ctx({ id: aziz.id })))).toMatchObject({ ok: false, field: "photo" });

    const stored = await prisma.resultPhoto.findFirstOrThrow({ where: { studentId: aziz.id } });
    const results = await body(card.GET(new Request("http://test"), ctx({ id: aziz.id })));
    expect(results.card.photos).toEqual([`/api/v1/result-photos/${stored.id}`]);
    const served = await bytes.GET(new Request("http://test"), ctx({ id: stored.id }));
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");

    as(await mentor("Stranger"));
    expect((await bytes.GET(new Request("http://test"), ctx({ id: stored.id }))).status).toBe(404);
    expect(await body(photo.DELETE(new Request("http://test"), ctx({ id: aziz.id, photoId: stored.id })))).toMatchObject({ ok: false });

    actor.value = null;
    expect((await bytes.GET(new Request("http://test"), ctx({ id: stored.id }))).status).toBe(401);
  });

  it("are removed by an editor", async () => {
    const { aziz, nodira } = await setup();
    await upload(aziz.id, png());
    const stored = await prisma.resultPhoto.findFirstOrThrow();
    as(nodira);
    expect(await body(photo.DELETE(new Request("http://test"), ctx({ id: aziz.id, photoId: stored.id })))).toEqual({ ok: true, message: "Photo removed." });
    expect(await prisma.resultPhoto.count()).toBe(0);
  });
});

describe("a student's card", () => {
  it("records, corrects and removes results in the action's words, and reads them as the board folds them", async () => {
    const { fs, ga, aziz } = await setup();
    const id = aziz.id;
    // An IELTS in a program that doesn't track applications is a row of its own.
    expect(await body(card.POST(json("POST", { programId: ga.id, category: "EXAM", exam: "IELTS", score: "7.5" }), ctx({ id })))).toEqual({ ok: true, message: "IELTS: 7.5." });
    // A SAT in one that does lands on the application, where the student's page keeps it.
    expect(await body(card.POST(json("POST", { programId: fs.id, category: "EXAM", exam: "SAT", score: "1480" }), ctx({ id })))).toEqual({ ok: true, message: "SAT: 1480." });
    expect((await prisma.studentApplication.findUniqueOrThrow({ where: { studentId: id } })).sat).toBe(1480);
    expect(await prisma.studentResult.count({ where: { title: "SAT" } })).toBe(0);
    const offer = { programId: ga.id, category: "UNIVERSITY", title: "Harvard University", outcome: "ADMITTED", attendanceYear: YEAR, fullAid: true };
    expect(await body(card.POST(json("POST", offer), ctx({ id })))).toEqual({ ok: true, message: "Harvard University added." });
    expect(await body(card.POST(json("POST", { ...offer, outcome: "MAYBE" }), ctx({ id })))).toMatchObject({ ok: false, field: "outcome" });
    expect(await body(card.POST(json("POST", { ...offer, attendanceYear: "2027" }), ctx({ id })))).toMatchObject({ ok: false, field: "attendanceYear" });
    expect(await body(card.POST(json("POST", { ...offer, fullAid: "yes" }), ctx({ id })))).toMatchObject({ ok: false, field: "fullAid" });

    const read = await body(card.GET(new Request("http://test"), ctx({ id })));
    expect(read.vocab.years).toContain(YEAR);
    expect(read.vocab.exams.map((e: { value: string }) => e.value)).toContain("IELTS");
    expect(read.card).toMatchObject({
      student: { id, name: "Aziz Tursunov", avatarPath: null },
      program: "Full Support, Global Admissions",
      categories: ["UNIVERSITY", "EXAM", "RESEARCH", "EXTRACURRICULAR"],
      application: { entryYear: null, writable: true, onList: false },
      photos: [],
      news: [{ title: "Harvard University", year: YEAR }],
      waiting: 0,
    });
    expect(read.card.addIn.map((p: { name: string }) => p.name).sort()).toEqual(["Full Support", "Global Admissions"]);
    expect(read.card.figures).toEqual([
      { label: "Offers", value: "1" },
      { label: "SAT", value: "1480" },
      { label: "Papers", value: null },
      { label: "EC", value: null },
    ]);
    const harvard = read.card.lines.find((l: { title: string }) => l.title === "Harvard University");
    expect(harvard).toMatchObject({ answer: "Admitted", tone: "good", fullAid: true, year: YEAR, reported: false, report: null, editable: true, first: { source: "STAFF" } });
    const satLine = read.card.lines.find((l: { title: string }) => l.title === "SAT");
    expect(satLine).toMatchObject({ answer: "1480", tone: "neutral", first: { id: "sat", source: "SAT", programId: fs.id }, editable: true });

    expect(await body(correction.PATCH(json("PATCH", { ...offer, outcome: "WAITLISTED" }), ctx({ id, resultId: harvard.first.id })))).toEqual({ ok: true, message: "Harvard University saved." });
    const after = (await body(card.GET(new Request("http://test"), ctx({ id })))).card.lines.find((l: { title: string }) => l.title === "Harvard University");
    expect(after).toMatchObject({ answer: "Waitlisted", tone: "attention", fullAid: false });
    expect(await body(result.DELETE(new Request("http://test"), ctx({ id: harvard.first.id })))).toEqual({ ok: true, message: "Harvard University removed." });
  });

  it("reads for a LEADER, who changes nothing", async () => {
    const { ga, aziz } = await setup();
    const leader = await admin("Leader");
    await grant({ userId: leader.id, programId: ga.id, role: "LEADER" });
    as(leader);
    const read = await body(card.GET(new Request("http://test"), ctx({ id: aziz.id })));
    expect(read.card).toMatchObject({ addIn: [], application: null, categories: ["UNIVERSITY", "EXAM", "RESEARCH", "EXTRACURRICULAR"] });
    expect(await body(card.POST(json("POST", { programId: ga.id, category: "EXAM", exam: "ACT", score: "33" }), ctx({ id: aziz.id })))).toEqual({
      ok: false,
      error: "You can't change that student's results.",
    });
  });
});

describe("the board", () => {
  it("is the page's: filters, figures, totals by university and the cards, most good news first", async () => {
    const { ga, aziz, nodira } = await setup();
    const bek = await student({ programId: ga.id, name: "Bek Karimov" });
    await body(card.POST(json("POST", { programId: ga.id, category: "UNIVERSITY", title: "Yale University", outcome: "ADMITTED", attendanceYear: YEAR }), ctx({ id: bek.id })));
    await body(card.POST(json("POST", { programId: ga.id, category: "UNIVERSITY", title: "Yale University", outcome: "REJECTED", attendanceYear: YEAR }), ctx({ id: aziz.id })));
    await body(card.POST(json("POST", { programId: ga.id, category: "RESEARCH", title: "Journal of Emerging Investigators", outcome: "SUBMITTED" }), ctx({ id: aziz.id })));

    const all = await body(board.GET(new Request("http://test/api/v1/results")));
    expect(all).toMatchObject({ program: null, subtitle: "All programs", kind: null, years: [YEAR], year: null, everyone: 2 });
    expect(all.programs.map((p: { name: string }) => p.name)).toEqual(["Full Support", "Global Admissions"]);
    expect(all.kinds).toEqual([
      { value: null, label: "All", count: 2 },
      { value: "UNIVERSITY", label: "University", count: 2 },
      { value: "EXAM", label: "Exams", count: 0 },
      { value: "RESEARCH", label: "Research", count: 1 },
      { value: "EXTRACURRICULAR", label: "Extra-curricular", count: 0 },
    ]);
    expect(all.cards.map((c: { student: { name: string } }) => c.student.name)).toEqual(["Bek Karimov", "Aziz Tursunov"]);
    expect(all.cards[0]).toMatchObject({ program: "Global Admissions", news: [{ title: "Yale University", year: YEAR }] });
    expect(all.cards[1].program).toBe("Full Support, Global Admissions");
    expect(all.stats[0]).toEqual({ label: "Offers", value: "1", hint: "1 student admitted, by 1 university" });
    expect(all.stats[1]).toEqual({ label: "Average SAT", value: null, hint: "No SAT score yet" });
    expect(all.byUniversity).toEqual([{ name: "Yale University", applied: 2, admitted: 1, waitlisted: 0, deferred: 0, rejected: 1, waiting: 0 }]);

    const research = await body(board.GET(new Request(`http://test/api/v1/results?program=${ga.id}&category=RESEARCH&year=1999`)));
    expect(research).toMatchObject({ program: ga.id, subtitle: "Global Admissions", kind: "RESEARCH", year: null, byUniversity: [] });
    expect(research.cards.map((c: { student: { name: string } }) => c.student.name)).toEqual(["Aziz Tursunov"]);
    expect(research.stats.map((s: { label: string }) => s.label)).toEqual(["Papers published or accepted", "Under review"]);

    // An id outside the reader's grants reads as no filter at all.
    const elsewhere = await program("Elsewhere");
    expect((await body(board.GET(new Request(`http://test/api/v1/results?program=${elsewhere.id}`)))).program).toBeNull();

    expect((await meFor(await prisma.user.findUniqueOrThrow({ where: { id: nodira.id } }))).results).toBe(true);
    const kamola = await mentor("Kamola");
    as(kamola);
    expect((await board.GET(new Request("http://test/api/v1/results"))).status).toBe(404);
    expect((await meFor(kamola)).results).toBe(false);
  });
});

describe("a student's own reports", () => {
  it("are offered only where a program asks, read by its admins as the student's word, and taken back", async () => {
    const { ga, aziz, nodira } = await setup();
    const azizUser = await prisma.user.findUniqueOrThrow({ where: { id: aziz.userId } });
    as(azizUser);
    expect((await own.GET()).status).toBe(404);
    expect((await meFor(azizUser)).reportResults).toBe(false);

    await prisma.program.update({ where: { id: ga.id }, data: { studentResultCategories: "UNIVERSITY" } });
    expect((await meFor(azizUser)).reportResults).toBe(true);
    const offered = await body(own.GET());
    expect(offered).toMatchObject({ programs: [{ id: ga.id, name: "Global Admissions", categories: ["UNIVERSITY"] }], sent: [] });

    const report = { programId: ga.id, category: "UNIVERSITY", title: "MIT", outcome: "ADMITTED", attendanceYear: YEAR, testimonial: "The essays helped." };
    expect(await body(own.POST(json("POST", report)))).toEqual({ ok: true, message: "Sent to Global Admissions's admins. Thank you for telling us." });
    expect(await body(own.POST(json("POST", { ...report, category: "EXAM", exam: "SAT", score: "1500" })))).toMatchObject({ ok: false, field: "category" });
    const sent = (await body(own.GET())).sent;
    expect(sent).toEqual([
      expect.objectContaining({ title: "MIT", answer: "Admitted", attendanceYear: YEAR, testimonial: "The essays helped.", program: null }),
    ]);

    as(nodira);
    const mit = (await body(card.GET(new Request("http://test"), ctx({ id: aziz.id })))).card.lines.find((l: { title: string }) => l.title === "MIT");
    expect(mit).toMatchObject({ reported: true, testimonial: "The essays helped.", first: { source: "STUDENT" } });
    // Staff's entries are not the student's to remove.
    const staffRow = await prisma.studentResult.create({
      data: { studentId: aziz.id, programId: ga.id, category: "RESEARCH", title: "Nature", titleKey: "nature", outcome: "PUBLISHED" },
    });

    as(azizUser);
    expect(await body(ownOne.DELETE(new Request("http://test"), ctx({ id: staffRow.id })))).toEqual({ ok: false, error: "That report isn't yours to remove any more." });
    expect(await body(ownOne.DELETE(new Request("http://test"), ctx({ id: sent[0].id })))).toEqual({ ok: true, message: "Report removed." });
    // Staff's own card is not a student's to read.
    expect((await card.GET(new Request("http://test"), ctx({ id: aziz.id }))).status).toBe(404);
  });
});
