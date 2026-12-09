import { describe, expect, it, vi } from "vitest";

import { STUDENT_CHANGE } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import {
  admin,
  allocation,
  assignment,
  grant,
  mentor,
  pairing,
  program,
  student,
  studentTask,
} from "@/test/db";

/**
 * The change log's writers. Each pins that a change an admin can be asked
 * about a month later leaves a row saying who made it and from what to what,
 * and that a save which changed nothing leaves none: the forms post every
 * field back, and a log of dates that did not move would not be read.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { enrollStudent, setMentorAllocation, setStudentName } = await import(
  "@/lib/actions/students"
);
const { archiveStudent, restoreStudent } = await import("@/lib/actions/archive");
const { updateAssignment } = await import("@/lib/actions/assignments");
const { updateStudentTask } = await import("@/lib/actions/student-tasks");

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.append(k, v);
  return data;
}

const log = (studentId: string) =>
  prisma.studentChange.findMany({ where: { studentId }, orderBy: { createdAt: "asc" } });

/** A student with 2h granted with Akmal in one program, and its admin signed in. */
async function setUp() {
  const p = await program("Global Admissions");
  const st = await student({ programId: p.id, name: "Aziz Rahimov" });
  const akmal = await mentor("Akmal Karimov");
  await pairing({ mentorId: akmal.id, programId: p.id });
  const boss = await admin("Nodira Aliyeva");
  await grant({ userId: boss.id, programId: p.id });
  const held = await allocation({ studentId: st.id, programId: p.id, mentorId: akmal.id, minutes: 120 });
  actor.value = boss;
  return { p, st, akmal, boss, held };
}

const day = (d: Date) => d.toISOString().slice(0, 10);

describe("a grant's use-by date", () => {
  it("is written down when it moves, with the date it moved from", async () => {
    const { p, st, akmal, boss, held } = await setUp();

    const saved = await setMentorAllocation(
      null,
      form({
        studentProfileId: st.id,
        programId: p.id,
        mentorId: akmal.id,
        minutes: "120",
        deadline: "2027-06-30",
      })
    );
    expect(saved).toMatchObject({ ok: true });

    expect(await log(st.id)).toMatchObject([
      {
        kind: STUDENT_CHANGE.DEADLINE,
        programId: p.id,
        mentorId: akmal.id,
        changedById: boss.id,
        oldValue: day(held.deadline),
        newValue: "2027-06-30",
      },
    ]);
    // The minutes did not move, so the hours' own trail says nothing.
    await expect(prisma.hourAllotmentChange.count()).resolves.toBe(0);
  });

  it("is not written when only the hours change", async () => {
    const { p, st, akmal, held } = await setUp();

    await setMentorAllocation(
      null,
      form({
        studentProfileId: st.id,
        programId: p.id,
        mentorId: akmal.id,
        minutes: "240",
        deadline: day(held.deadline),
      })
    );

    expect(await log(st.id)).toEqual([]);
    await expect(prisma.hourAllotmentChange.count()).resolves.toBe(1);
  });

  it("is not written for a new grant, whose hours row already says it was made", async () => {
    const { p, st } = await setUp();
    const umid = await mentor("Umid Rashidov");
    await pairing({ mentorId: umid.id, programId: p.id });

    await setMentorAllocation(
      null,
      form({
        studentProfileId: st.id,
        programId: p.id,
        mentorId: umid.id,
        minutes: "60",
        deadline: "2027-06-30",
      })
    );

    expect(await log(st.id)).toEqual([]);
  });
});

describe("the rest of a student's record", () => {
  it("keeps a renamed student's old name, and nothing for a name saved unchanged", async () => {
    const { st, boss } = await setUp();

    await setStudentName(null, form({ studentProfileId: st.id, name: "Aziz Rahimov" }));
    expect(await log(st.id)).toEqual([]);

    await setStudentName(null, form({ studentProfileId: st.id, name: "Aziz Rakhimov" }));
    expect(await log(st.id)).toMatchObject([
      {
        kind: STUDENT_CHANGE.NAME,
        programId: null,
        changedById: boss.id,
        oldValue: "Aziz Rahimov",
        newValue: "Aziz Rakhimov",
      },
    ]);
  });

  it("says who archived them and who brought them back", async () => {
    const { st, boss } = await setUp();

    expect(await archiveStudent(null, form({ studentProfileId: st.id }))).toMatchObject({ ok: true });
    expect(await restoreStudent(null, form({ studentProfileId: st.id }))).toMatchObject({ ok: true });

    expect(await log(st.id)).toMatchObject([
      { kind: STUDENT_CHANGE.ARCHIVED, changedById: boss.id },
      { kind: STUDENT_CHANGE.RESTORED, changedById: boss.id },
    ]);
  });

  it("names the program a student was enrolled in, under that program", async () => {
    const { st, boss } = await setUp();
    const masters = await program("Master's Program");
    await grant({ userId: boss.id, programId: masters.id });

    expect(
      await enrollStudent(null, form({ studentProfileId: st.id, programId: masters.id }))
    ).toMatchObject({ ok: true });

    expect(await log(st.id)).toMatchObject([
      { kind: STUDENT_CHANGE.ENROLLED, programId: masters.id, newValue: "Master's Program" },
    ]);
  });
});

describe("a task's due date", () => {
  it("is written down when an agenda item's date moves, and not when its note does", async () => {
    const { p, st, akmal } = await setUp();
    const a = await assignment({ studentId: st.id, programId: p.id, mentorId: akmal.id, purpose: "Personal statement" });
    const edit = (fields: Record<string, string>) =>
      updateAssignment(
        null,
        form({ assignmentId: a.id, purpose: "", purposeCustom: "Personal statement", minuteLimit: "", dueOn: "", dueNote: "", note: "", ...fields })
      );

    expect(await edit({ dueNote: "March-May" })).toMatchObject({ ok: true });
    expect(await log(st.id)).toEqual([]);

    expect(await edit({ dueNote: "March-May", dueOn: "2027-03-01" })).toMatchObject({ ok: true });
    expect(await log(st.id)).toMatchObject([
      {
        kind: STUDENT_CHANGE.TASK_DUE,
        programId: p.id,
        mentorId: akmal.id,
        subject: "Personal statement",
        oldValue: null,
        newValue: "2027-03-01",
      },
    ]);
  });

  it("is written down when a mentor's task for the student is re-dated", async () => {
    const { p, st, akmal } = await setUp();
    const task = await studentTask({ studentId: st.id, programId: p.id, mentorId: akmal.id, title: "Rewrite the draft" });

    expect(
      await updateStudentTask(
        null,
        form({ taskId: task.id, title: "Rewrite the draft", dueOn: "2027-03-01", note: "" })
      )
    ).toMatchObject({ ok: true });

    expect(await log(st.id)).toMatchObject([
      {
        kind: STUDENT_CHANGE.TASK_DUE,
        subject: "Rewrite the draft",
        oldValue: day(task.dueOn),
        newValue: "2027-03-01",
      },
    ]);
  });
});
