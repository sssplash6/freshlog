import { describe, expect, it, vi } from "vitest";

import { formatShortDateTime } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { MAX_STUDENT_NOTE, formatNoteTime } from "@/lib/student-notes";
import { admin, enroll, grant, mentor, pairing, platformAdmin, program, student } from "@/test/db";

/**
 * Admin notes on a student. What is pinned is who: a note is written by an
 * admin of the program it is filed under, read by that program's staff and
 * nobody else's, and changed only by whoever wrote it.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { addStudentNote, deleteStudentNote, editStudentNote } = await import(
  "@/lib/actions/student-notes"
);
const { studentNotes } = await import("@/lib/screens/student-notes");

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.append(k, v);
  return data;
}

const notesOf = (studentId: string) =>
  prisma.studentNote.findMany({ where: { studentId }, orderBy: { createdAt: "asc" } });

/** A student in Global Admissions, and that program's admin signed in. */
async function setUp() {
  const p = await program("Global Admissions");
  const st = await student({ programId: p.id, name: "Aziz Rahimov" });
  const boss = await admin("Nodira Aliyeva");
  await grant({ userId: boss.id, programId: p.id });
  actor.value = boss;
  return { p, st, boss };
}

describe("adding a note", () => {
  it("files it under the program, in the name of who wrote it", async () => {
    const { p, st, boss } = await setUp();

    const saved = await addStudentNote(
      null,
      form({ studentProfileId: st.id, programId: p.id, body: "  Paid the second half late.  " })
    );

    expect(saved).toMatchObject({ ok: true });
    expect(await notesOf(st.id)).toMatchObject([
      { programId: p.id, authorId: boss.id, body: "Paid the second half late.", editedAt: null },
    ]);
  });

  it("keeps a note's line breaks as the browser's textarea posts them", async () => {
    const { p, st } = await setUp();

    await addStudentNote(
      null,
      form({ studentProfileId: st.id, programId: p.id, body: "Paid late.\r\nReceipt in the folder." })
    );

    expect((await notesOf(st.id))[0].body).toBe("Paid late.\nReceipt in the folder.");
  });

  it("is refused without words, and past the limit", async () => {
    const { p, st } = await setUp();
    const target = { studentProfileId: st.id, programId: p.id };

    expect(await addStudentNote(null, form({ ...target, body: "   " }))).toMatchObject({
      ok: false,
      field: "body",
    });
    expect(
      await addStudentNote(null, form({ ...target, body: "x".repeat(MAX_STUDENT_NOTE + 1) }))
    ).toMatchObject({ ok: false, field: "body" });
    expect(await notesOf(st.id)).toEqual([]);
  });

  it("is refused to a leader, a mentor and another program's admin, in one sentence", async () => {
    const { p, st } = await setUp();
    const other = await program("Master's Program");
    const fields = form({ studentProfileId: st.id, programId: p.id, body: "A penalty." });

    const leader = await admin("Leader");
    await grant({ userId: leader.id, programId: p.id, role: "LEADER" });
    const akmal = await mentor("Akmal Karimov");
    await pairing({ mentorId: akmal.id, programId: p.id });
    const elsewhere = await admin("Elsewhere");
    await grant({ userId: elsewhere.id, programId: other.id });

    const refusals = [];
    for (const who of [leader, akmal, elsewhere]) {
      actor.value = who;
      refusals.push(await addStudentNote(null, fields));
    }
    // And a student who does not exist reads the same as one out of reach.
    refusals.push(
      await addStudentNote(null, form({ studentProfileId: "nobody", programId: p.id, body: "x" }))
    );

    expect(new Set(refusals.map((r) => (r && !r.ok ? r.error : "saved"))).size).toBe(1);
    expect(refusals[0]).toMatchObject({ ok: false });
    expect(await notesOf(st.id)).toEqual([]);
  });

  it("is refused under a program the student is not in", async () => {
    const { st, boss } = await setUp();
    const other = await program("Master's Program");
    await grant({ userId: boss.id, programId: other.id });

    const saved = await addStudentNote(
      null,
      form({ studentProfileId: st.id, programId: other.id, body: "Filed in the wrong place." })
    );

    expect(saved).toMatchObject({ ok: false });
    expect(await notesOf(st.id)).toEqual([]);
  });

  it("asks which program when the admin could mean two", async () => {
    const { st, boss } = await setUp();
    const other = await program("Master's Program");
    await enroll({ studentId: st.id, programId: other.id });
    await grant({ userId: boss.id, programId: other.id });

    const saved = await addStudentNote(
      null,
      form({ studentProfileId: st.id, body: "Which program?" })
    );

    expect(saved).toMatchObject({ ok: false, field: "programId" });
  });
});

describe("reading the notes", () => {
  it("gives one program's admin that program's notes, oldest first, and not the other's", async () => {
    const { p, st, boss } = await setUp();
    const other = await program("Master's Program");
    await enroll({ studentId: st.id, programId: other.id });
    const theirs = await admin("Master's Admin");
    await grant({ userId: theirs.id, programId: other.id });

    await prisma.studentNote.create({
      data: { studentId: st.id, programId: p.id, authorId: boss.id, body: "First.", createdAt: new Date("2026-12-01T05:00:00Z") },
    });
    await prisma.studentNote.create({
      data: { studentId: st.id, programId: p.id, authorId: boss.id, body: "Second.", createdAt: new Date("2026-12-02T05:00:00Z") },
    });
    await prisma.studentNote.create({
      data: { studentId: st.id, programId: other.id, authorId: theirs.id, body: "Master's fee.", createdAt: new Date("2026-12-03T05:00:00Z") },
    });

    expect((await studentNotes(st.id, [p.id])).map((n) => n.body)).toEqual(["First.", "Second."]);
    expect((await studentNotes(st.id, [other.id])).map((n) => n.body)).toEqual(["Master's fee."]);
    // A platform admin reads them all.
    expect(await studentNotes(st.id, undefined)).toHaveLength(3);
    expect((await studentNotes(st.id, [p.id]))[0]).toMatchObject({
      author: { id: boss.id, name: "Nodira Aliyeva" },
      program: { id: p.id, name: "Global Admissions" },
    });
  });

  it("keeps the words of a writer whose account is gone", async () => {
    const { p, st } = await setUp();
    const gone = await admin("Gone");
    await prisma.studentNote.create({
      data: { studentId: st.id, programId: p.id, authorId: gone.id, body: "Still here." },
    });
    await prisma.user.delete({ where: { id: gone.id } });

    expect(await studentNotes(st.id, [p.id])).toMatchObject([{ body: "Still here.", author: null }]);
  });
});

describe("changing a note", () => {
  it("lets its writer correct it, and marks it edited only when the words changed", async () => {
    const { p, st } = await setUp();
    await addStudentNote(null, form({ studentProfileId: st.id, programId: p.id, body: "Paid 500." }));
    const [note] = await notesOf(st.id);

    expect(await editStudentNote(null, form({ noteId: note.id, body: "Paid 500." }))).toMatchObject({ ok: true });
    expect((await notesOf(st.id))[0].editedAt).toBeNull();

    expect(await editStudentNote(null, form({ noteId: note.id, body: "Paid 550." }))).toMatchObject({ ok: true });
    const [after] = await notesOf(st.id);
    expect(after.body).toBe("Paid 550.");
    expect(after.editedAt).not.toBeNull();
  });

  it("is refused to another admin of the same program, who cannot delete it either", async () => {
    const { p, st } = await setUp();
    await addStudentNote(null, form({ studentProfileId: st.id, programId: p.id, body: "Mine." }));
    const [note] = await notesOf(st.id);

    const colleague = await admin("Colleague");
    await grant({ userId: colleague.id, programId: p.id });
    actor.value = colleague;

    expect(await editStudentNote(null, form({ noteId: note.id, body: "Theirs." }))).toMatchObject({ ok: false });
    expect(await deleteStudentNote(null, form({ noteId: note.id }))).toMatchObject({ ok: false });
    expect(await notesOf(st.id)).toMatchObject([{ body: "Mine." }]);
  });

  it("is refused to its writer once their grant is gone", async () => {
    const { p, st, boss } = await setUp();
    await addStudentNote(null, form({ studentProfileId: st.id, programId: p.id, body: "Mine." }));
    const [note] = await notesOf(st.id);
    await prisma.programStaff.deleteMany({ where: { userId: boss.id } });

    expect(await editStudentNote(null, form({ noteId: note.id, body: "Later." }))).toMatchObject({ ok: false });
    expect(await deleteStudentNote(null, form({ noteId: note.id }))).toMatchObject({ ok: false });
    expect(await notesOf(st.id)).toHaveLength(1);
  });

  it("lets its writer delete it, and a platform admin delete anybody's", async () => {
    const { p, st } = await setUp();
    const target = { studentProfileId: st.id, programId: p.id };
    await addStudentNote(null, form({ ...target, body: "One." }));
    await addStudentNote(null, form({ ...target, body: "Two." }));
    const [one, two] = await notesOf(st.id);

    expect(await deleteStudentNote(null, form({ noteId: one.id }))).toMatchObject({ ok: true });

    actor.value = await platformAdmin();
    // Theirs to delete, never to reword: the name above the words is the writer's.
    expect(await editStudentNote(null, form({ noteId: two.id, body: "Reworded." }))).toMatchObject({ ok: false });
    expect(await deleteStudentNote(null, form({ noteId: two.id }))).toMatchObject({ ok: true });
    expect(await notesOf(st.id)).toEqual([]);
  });
});

describe("a note's time", () => {
  // 14:51 in Tashkent on 11 December is 09:51 UTC.
  const now = new Date("2026-12-11T09:51:00Z");

  it("says Today and Yesterday on Tashkent's calendar, then the date", () => {
    expect(formatNoteTime(new Date("2026-12-11T09:51:00Z"), now)).toBe("Today, 14:51");
    // 20:30 UTC on the 10th is already 01:30 on the 11th in Tashkent.
    expect(formatNoteTime(new Date("2026-12-10T20:30:00Z"), now)).toBe("Today, 01:30");
    expect(formatNoteTime(new Date("2026-12-10T04:05:00Z"), now)).toBe("Yesterday, 09:05");
    // Older than that, the stamp every other row uses (its year only when it is not this one).
    const older = new Date("2026-12-01T04:05:00Z");
    expect(formatNoteTime(older, now)).toBe(formatShortDateTime(older));
    expect(formatNoteTime(older, now)).toContain("December 1");
  });
});
