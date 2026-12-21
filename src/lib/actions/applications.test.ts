import { describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { applicationAccess } from "@/lib/authz";
import {
  admin,
  allocation,
  platformAdmin,
  grant,
  mentor,
  pairing,
  program,
  student,
  enroll,
} from "@/test/db";

/**
 * University applications: who may read and change them, and the word count
 * that is entered once per university and picked after.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { setProgramTracksAdmissions } = await import("@/lib/actions/programs");
const {
  addResultPhoto,
  addStudentUniversity,
  correctUniversityWords,
  saveApplicationSnapshot,
  removeApScore,
  removeResultPhoto,
  saveApScore,
  saveSat,
  setEssayStage,
  setPrimaryUniversity,
  setUniversityDecision,
} = await import("@/lib/actions/applications");
const { resultCards, resultsPrograms } = await import("@/lib/results");
const { GET: getPhoto } = await import("@/app/api/result-photo/[id]/route");

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.append(k, v);
  return data;
}

/** Full Support with applications on, a mentor in it, and one student. */
async function setup() {
  const fs = await program("Full Support");
  await prisma.program.update({ where: { id: fs.id }, data: { tracksAdmissions: true } });
  const coach = await mentor("Coach");
  await pairing({ mentorId: coach.id, programId: fs.id });
  const kid = await student({ programId: fs.id });
  actor.value = coach;
  return { fs, coach, kid };
}

const access = async (userId: string, studentId: string) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const profile = await prisma.studentProfile.findUniqueOrThrow({
    where: { id: studentId },
    include: { enrollments: true },
  });
  return applicationAccess(user, profile);
};

describe("who may read and change an application", () => {
  it("lets a mentor working in the program read and write it", async () => {
    const { coach, kid } = await setup();
    expect(await access(coach.id, kid.id)).toEqual({ read: true, write: true });
  });

  it("lets a mentor who holds time with them there in, without a pairing", async () => {
    const { fs, kid } = await setup();
    const other = await mentor("Granted");
    await allocation({ studentId: kid.id, programId: fs.id, mentorId: other.id, minutes: 60 });
    expect(await access(other.id, kid.id)).toEqual({ read: true, write: true });
  });

  it("keeps out a mentor who reaches the student only through another program", async () => {
    const { kid } = await setup();
    const ga = await program("Global Admissions");
    await enroll({ studentId: kid.id, programId: ga.id });
    const gaMentor = await mentor("GA mentor");
    await pairing({ mentorId: gaMentor.id, programId: ga.id });
    await allocation({ studentId: kid.id, programId: ga.id, mentorId: gaMentor.id, minutes: 60 });
    expect(await access(gaMentor.id, kid.id)).toEqual({ read: false, write: false });

    actor.value = gaMentor;
    const result = await saveApplicationSnapshot(null, form({ studentProfileId: kid.id, sat: "1500" }));
    expect(result).toMatchObject({ ok: false });
    expect(await prisma.studentApplication.count()).toBe(0);
  });

  it("keeps out an admin of the student's other program", async () => {
    const { kid } = await setup();
    const ga = await program("Global Admissions");
    await enroll({ studentId: kid.id, programId: ga.id });
    const gaAdmin = await admin("GA admin");
    await grant({ userId: gaAdmin.id, programId: ga.id });
    expect(await access(gaAdmin.id, kid.id)).toEqual({ read: false, write: false });
  });

  it("lets a LEADER of the program read but not change", async () => {
    const { fs, kid } = await setup();
    const lead = await admin("Leader");
    await grant({ userId: lead.id, programId: fs.id, role: "LEADER" });
    expect(await access(lead.id, kid.id)).toEqual({ read: true, write: false });
  });

  it("shows nothing for a program that does not track applications", async () => {
    const ga = await program("Global Admissions");
    const boss = await admin("Boss");
    await grant({ userId: boss.id, programId: ga.id });
    const kid = await student({ programId: ga.id });
    expect(await access(boss.id, kid.id)).toEqual({ read: false, write: false });
  });
});

describe("the snapshot and the essay stages", () => {
  it("saves and validates the snapshot", async () => {
    const { kid } = await setup();
    expect(
      await saveApplicationSnapshot(null, form({ studentProfileId: kid.id, sat: "1455" }))
    ).toMatchObject({ ok: false, field: "sat" });
    expect(
      await saveApplicationSnapshot(null, form({ studentProfileId: kid.id, ielts: "7.3" }))
    ).toMatchObject({ ok: false, field: "ielts" });

    const ok = await saveApplicationSnapshot(
      null,
      form({ studentProfileId: kid.id, sat: "1,480", ielts: "7.5", school: " Lyceum  No. 1 ", gpa: "3.9/4.0" })
    );
    expect(ok).toMatchObject({ ok: true });
    expect(await prisma.studentApplication.findUnique({ where: { studentId: kid.id } })).toMatchObject({
      sat: 1480,
      ielts: 7.5,
      school: "Lyceum No. 1",
      gpa: "3.9/4.0",
    });
  });

  it("refuses to move another student's supplemental through this student", async () => {
    const { fs, kid } = await setup();
    const other = await student({ programId: fs.id });
    await addStudentUniversity(null, form({ studentProfileId: other.id, universityId: "new", newName: "Yale", words: "750" }));
    const row = await prisma.studentUniversity.findFirstOrThrow({ where: { studentId: other.id } });

    const result = await setEssayStage(
      null,
      form({ studentProfileId: kid.id, target: row.id, stage: "DONE" })
    );
    expect(result).toMatchObject({ ok: false });
    expect((await prisma.studentUniversity.findUniqueOrThrow({ where: { id: row.id } })).essayStage).toBeNull();
  });
});

describe("the university list", () => {
  it("saves a new university's word count once, and fills it in after", async () => {
    const { fs, kid } = await setup();
    await addStudentUniversity(
      null,
      form({ studentProfileId: kid.id, universityId: "new", newName: "Princeton University", words: "1,000" })
    );
    const princeton = await prisma.university.findFirstOrThrow();
    expect(princeton).toMatchObject({ name: "Princeton University", supplementalWords: 1000 });

    // Typed again for another student, differently, with a different count:
    // it is the same university, and the saved count stands.
    const second = await student({ programId: fs.id });
    const result = await addStudentUniversity(
      null,
      form({ studentProfileId: second.id, universityId: "new", newName: "princeton  university", words: "650" })
    );
    expect(result).toMatchObject({ ok: true });
    expect(result && result.ok && result.message).toContain("that count stands");
    expect(await prisma.university.count()).toBe(1);
    expect(
      await prisma.studentUniversity.findFirstOrThrow({ where: { studentId: second.id } })
    ).toMatchObject({ universityId: princeton.id });
  });

  it("keeps one primary, and a round only on it", async () => {
    const { kid } = await setup();
    await addStudentUniversity(
      null,
      form({ studentProfileId: kid.id, universityId: "new", newName: "MIT", words: "900", primary: "on", round: "EA" })
    );
    await addStudentUniversity(
      null,
      form({ studentProfileId: kid.id, universityId: "new", newName: "Harvard", words: "800", primary: "on", round: "REA" })
    );
    const rows = await prisma.studentUniversity.findMany({
      where: { studentId: kid.id },
      include: { university: true },
    });
    const byName = Object.fromEntries(rows.map((r) => [r.university.name, r]));
    expect(byName.MIT).toMatchObject({ isPrimary: false, round: null });
    expect(byName.Harvard).toMatchObject({ isPrimary: true, round: "REA" });

    await setPrimaryUniversity(null, form({ studentProfileId: kid.id, id: byName.MIT.id, round: "" }));
    const after = await prisma.studentUniversity.findMany({ where: { studentId: kid.id, isPrimary: true } });
    expect(after.map((r) => r.id)).toEqual([byName.MIT.id]);
  });

  it("lets an admin, and not a mentor, correct a word count", async () => {
    const { fs, coach, kid } = await setup();
    await addStudentUniversity(
      null,
      form({ studentProfileId: kid.id, universityId: "new", newName: "Stanford", words: "500" })
    );
    const stanford = await prisma.university.findFirstOrThrow();

    actor.value = coach;
    expect(
      await correctUniversityWords(null, form({ universityId: stanford.id, words: "650" }))
    ).toMatchObject({ ok: false });

    const boss = await admin("Boss");
    await grant({ userId: boss.id, programId: fs.id });
    actor.value = boss;
    expect(
      await correctUniversityWords(null, form({ universityId: stanford.id, words: "650" }))
    ).toMatchObject({ ok: true });
    expect((await prisma.university.findUniqueOrThrow({ where: { id: stanford.id } })).supplementalWords).toBe(650);
  });
});

describe("switching applications on and off", () => {
  const toggle = (programId: string, on: boolean) =>
    setProgramTracksAdmissions(null, form({ programId, tracksAdmissions: on ? "on" : "off" }));

  it("refuses a program admin who would switch it on for their own program", async () => {
    const { kid } = await setup();
    const ga = await program("Global Admissions");
    await enroll({ studentId: kid.id, programId: ga.id });
    const gaAdmin = await admin("GA admin");
    await grant({ userId: gaAdmin.id, programId: ga.id });
    actor.value = gaAdmin;

    expect(await toggle(ga.id, true)).toMatchObject({ ok: false });
    expect((await prisma.program.findUniqueOrThrow({ where: { id: ga.id } })).tracksAdmissions).toBe(false);
    // So the student's Full Support application stays out of their reach.
    expect(await access(gaAdmin.id, kid.id)).toEqual({ read: false, write: false });
  });

  it("lets the program's admin switch it off, and a platform admin back on", async () => {
    const { fs } = await setup();
    const boss = await admin("FS admin");
    await grant({ userId: boss.id, programId: fs.id });
    actor.value = boss;
    expect(await toggle(fs.id, false)).toMatchObject({ ok: true });
    expect(await toggle(fs.id, true)).toMatchObject({ ok: false });

    actor.value = await platformAdmin();
    expect(await toggle(fs.id, true)).toMatchObject({ ok: true });
    expect((await prisma.program.findUniqueOrThrow({ where: { id: fs.id } })).tracksAdmissions).toBe(true);
  });
});

describe("results", () => {
  async function listed(studentProfileId: string, name: string) {
    await addStudentUniversity(
      null,
      form({ studentProfileId, universityId: "new", newName: name, words: "0" })
    );
    return prisma.studentUniversity.findFirstOrThrow({
      where: { studentId: studentProfileId, university: { name } },
    });
  }

  it("records a decision, and clears it back to waiting", async () => {
    const { kid } = await setup();
    const nyu = await listed(kid.id, "NYU");
    const decide = (decision: string) =>
      setUniversityDecision(null, form({ studentProfileId: kid.id, id: nyu.id, decision }));

    expect(await decide("MAYBE")).toMatchObject({ ok: false });
    expect(await decide("ADMITTED")).toMatchObject({ ok: true, message: "NYU: admitted." });
    const admitted = await prisma.studentUniversity.findUniqueOrThrow({ where: { id: nyu.id } });
    expect(admitted.decision).toBe("ADMITTED");
    expect(admitted.decidedAt).not.toBeNull();

    expect(await decide("")).toMatchObject({ ok: true });
    expect(await prisma.studentUniversity.findUniqueOrThrow({ where: { id: nyu.id } })).toMatchObject({
      decision: null,
      decidedAt: null,
    });
  });

  it("saves the SAT alone, leaving the rest of the snapshot as it was", async () => {
    const { kid } = await setup();
    await prisma.studentApplication.create({
      data: { studentId: kid.id, sat: 1400, ielts: 7.5, school: "Lyceum 1", gpa: "4.8" },
    });
    expect(await saveSat(null, form({ studentProfileId: kid.id, sat: "1455" }))).toMatchObject({ ok: false });
    expect(await saveSat(null, form({ studentProfileId: kid.id, sat: "1510" }))).toMatchObject({ ok: true });
    expect(await prisma.studentApplication.findUniqueOrThrow({ where: { studentId: kid.id } })).toMatchObject({
      sat: 1510,
      ielts: 7.5,
      school: "Lyceum 1",
      gpa: "4.8",
    });
  });

  it("refuses to decide another student's university through this student", async () => {
    const { fs, kid } = await setup();
    const other = await student({ programId: fs.id });
    const theirs = await listed(other.id, "Yale");
    expect(
      await setUniversityDecision(
        null,
        form({ studentProfileId: kid.id, id: theirs.id, decision: "REJECTED" })
      )
    ).toMatchObject({ ok: false });
    expect((await prisma.studentUniversity.findUniqueOrThrow({ where: { id: theirs.id } })).decision).toBeNull();
  });

  it("keeps one AP score per subject, a retake replacing it", async () => {
    const { kid } = await setup();
    const save = (subject: string, score: string) =>
      saveApScore(null, form({ studentProfileId: kid.id, subject, score }));

    expect(await save("Calc BC", "5")).toMatchObject({ ok: false, field: "subject" });
    expect(await save("Calculus BC", "6")).toMatchObject({ ok: false, field: "score" });
    expect(await save("Calculus BC", "4")).toMatchObject({ ok: true });
    expect(await save("Calculus BC", "5")).toMatchObject({
      ok: true,
      message: "AP Calculus BC: 5, replacing 4.",
    });
    const scores = await prisma.studentApScore.findMany({ where: { studentId: kid.id } });
    expect(scores).toHaveLength(1);
    expect(scores[0]).toMatchObject({ subject: "Calculus BC", score: 5 });

    expect(
      await removeApScore(null, form({ studentProfileId: kid.id, id: scores[0].id }))
    ).toMatchObject({ ok: true });
    expect(await prisma.studentApScore.count()).toBe(0);
  });

  it("refuses a LEADER, who may only read", async () => {
    const { fs, kid } = await setup();
    const leader = await admin("Leader");
    await grant({ userId: leader.id, programId: fs.id, role: "LEADER" });
    actor.value = leader;
    expect(
      await saveApScore(null, form({ studentProfileId: kid.id, subject: "Biology", score: "5" }))
    ).toMatchObject({ ok: false });
  });

  it("lists a tracked program's own students with their results, and no visitor", async () => {
    const { fs, kid } = await setup();
    await prisma.studentApplication.create({ data: { studentId: kid.id, sat: 1520 } });
    await saveApScore(null, form({ studentProfileId: kid.id, subject: "Biology", score: "5" }));
    const mit = await listed(kid.id, "MIT");
    await setUniversityDecision(null, form({ studentProfileId: kid.id, id: mit.id, decision: "ADMITTED" }));

    // A Global Admissions student sent to Full Support on an exchange is not
    // Full Support's, and neither are their results.
    const ga = await program("Global Admissions");
    const visitor = await student({ programId: ga.id });
    const exchange = await prisma.programExchange.create({
      data: {
        studentId: visitor.id,
        fromProgramId: ga.id,
        toProgramId: fs.id,
        minutes: 420,
        deadline: new Date(Date.now() + 30 * 86_400_000),
        sentById: kid.userId,
      },
    });
    await prisma.studentEnrollment.create({
      data: { studentId: visitor.id, programId: fs.id, exchangeId: exchange.id },
    });

    const boss = await admin("FS admin");
    await grant({ userId: boss.id, programId: fs.id });
    const programs = await resultsPrograms(boss);
    expect(programs.map((p) => p.id)).toEqual([fs.id]);

    const cards = await resultCards(programs);
    expect(cards.map((c) => c.profileId)).toEqual([kid.id]);
    expect(
      cards[0].lines.map((l) => ({ title: l.title, outcome: l.outcome, score: l.score }))
    ).toEqual([
      { title: "MIT", outcome: "ADMITTED", score: null },
      { title: "AP Biology", outcome: null, score: "5" },
      { title: "SAT", outcome: null, score: "1520" },
    ]);
    expect(cards[0].application).toMatchObject({ programId: fs.id, writable: true });

    // Every program records results, so Global Admissions' admin has a board
    // too — of Global Admissions' own students, with nothing of the
    // application Full Support keeps.
    const gaAdmin = await admin("GA admin");
    await grant({ userId: gaAdmin.id, programId: ga.id });
    const theirs = await resultsPrograms(gaAdmin);
    expect(theirs.map((p) => p.id)).toEqual([ga.id]);
    const gaCards = await resultCards(theirs);
    expect(gaCards.map((c) => c.profileId)).toEqual([visitor.id]);
    expect(gaCards[0]).toMatchObject({ lines: [], application: null, photoIds: [] });
  });
});

describe("photos on a Results card", () => {
  // The smallest real PNG header, which is all the sniff reads.
  const png = () =>
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: "image/png",
    });
  const upload = (studentProfileId: string, photo: Blob) => {
    const data = form({ studentProfileId });
    data.append("photo", photo, "photo.png");
    return addResultPhoto(data);
  };
  const serve = (id: string) =>
    getPhoto(new Request(`http://x/api/result-photo/${id}`), { params: Promise.resolve({ id }) });

  it("stores a real image, refuses anything else, and removes it", async () => {
    const { kid } = await setup();
    expect(await upload(kid.id, new Blob(["<script>"], { type: "image/png" }))).toMatchObject({ ok: false });
    expect(await upload(kid.id, png())).toMatchObject({ ok: true });
    const photo = await prisma.resultPhoto.findFirstOrThrow({ where: { studentId: kid.id } });
    expect(photo.mimeType).toBe("image/png");
    const boss = await platformAdmin();
    expect((await resultCards(await resultsPrograms(boss)))[0].photoIds).toEqual([photo.id]);

    expect(
      await removeResultPhoto(form({ studentProfileId: kid.id, id: photo.id }))
    ).toMatchObject({ ok: true });
    expect(await prisma.resultPhoto.count()).toBe(0);
  });

  it("refuses a LEADER, who may only read", async () => {
    const { fs, kid } = await setup();
    const leader = await admin("Leader");
    await grant({ userId: leader.id, programId: fs.id, role: "LEADER" });
    actor.value = leader;
    expect(await upload(kid.id, png())).toMatchObject({ ok: false });
  });

  it("serves a photo to its readers and answers 404 to everybody else", async () => {
    const { kid } = await setup();
    await upload(kid.id, png());
    const photo = await prisma.resultPhoto.findFirstOrThrow();
    expect((await serve(photo.id)).status).toBe(200);
    expect((await serve(photo.id)).headers.get("Content-Type")).toBe("image/png");

    const ga = await program("Global Admissions");
    const outsider = await admin("GA admin");
    await grant({ userId: outsider.id, programId: ga.id });
    actor.value = outsider;
    expect((await serve(photo.id)).status).toBe(404);
  });
});
