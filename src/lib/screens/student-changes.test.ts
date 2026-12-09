import { describe, expect, it } from "vitest";

import { STUDENT_CHANGE } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { readChangeGroup, studentChangeLog } from "@/lib/screens/student-changes";
import { recordStudentChange } from "@/lib/student-changes";
import { admin, enroll, mentor, program, student } from "@/test/db";

/**
 * The change log as a reader gets it: two tables as one list, and one
 * program's admin reading one program's rows.
 */
async function setUp() {
  const ga = await program("Global Admissions");
  const masters = await program("Master's Program");
  const st = await student({ programId: ga.id });
  await enroll({ studentId: st.id, programId: masters.id });
  const [akmal, nodira] = await Promise.all([mentor("Akmal Karimov"), admin("Nodira Aliyeva")]);
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));

  // Oldest first: hours in GA, a date in GA, a date in the Master's, a rename.
  await prisma.hourAllotmentChange.create({
    data: { studentId: st.id, programId: ga.id, mentorId: akmal.id, changedById: nodira.id, oldMinutes: 0, newMinutes: 120, createdAt: at(0) },
  });
  const rest = [
    { kind: STUDENT_CHANGE.DEADLINE, programId: ga.id, mentorId: akmal.id, from: "2026-12-10", to: "2026-12-20" },
    { kind: STUDENT_CHANGE.DEADLINE, programId: masters.id, mentorId: akmal.id, from: "2027-01-10", to: "2027-01-20" },
    { kind: STUDENT_CHANGE.NAME, from: "Aziz", to: "Aziz Rahimov" },
  ] as const;
  for (const change of rest) {
    await recordStudentChange(prisma, { studentId: st.id, changedById: nodira.id, ...change });
  }
  const rows = await prisma.studentChange.findMany({ where: { studentId: st.id }, orderBy: { createdAt: "asc" } });
  // Spread over four minutes, so the order is the one written and not the clock's.
  for (const [i, row] of rows.entries()) {
    await prisma.studentChange.update({ where: { id: row.id }, data: { createdAt: at(i + 1) } });
  }
  return { ga, masters, st, akmal, nodira };
}

const page = { page: 1, pageSize: 50 };

describe("studentChangeLog", () => {
  it("reads hours and the rest as one list, latest at the top", async () => {
    const { st, nodira, akmal } = await setUp();

    const { entries, total, groups } = await studentChangeLog(st.id, undefined, page);

    expect(entries.map((e) => e.kind)).toEqual([
      STUDENT_CHANGE.NAME,
      STUDENT_CHANGE.DEADLINE,
      STUDENT_CHANGE.DEADLINE,
      STUDENT_CHANGE.HOURS,
    ]);
    expect(total).toBe(4);
    expect(groups).toEqual(["time", "deadlines", "account"]);
    expect(entries[3]).toMatchObject({
      from: "0",
      to: "120",
      by: { id: nodira.id },
      mentor: { id: akmal.id },
      program: { name: "Global Admissions" },
    });
  });

  it("gives one program's admin that program's rows and the person's own, and no trace of the other", async () => {
    const { st, ga } = await setUp();

    const { entries, total } = await studentChangeLog(st.id, [ga.id], page);

    expect(entries.map((e) => [e.kind, e.program?.name ?? null])).toEqual([
      [STUDENT_CHANGE.NAME, null],
      [STUDENT_CHANGE.DEADLINE, "Global Admissions"],
      [STUDENT_CHANGE.HOURS, "Global Admissions"],
    ]);
    expect(total).toBe(3);
  });

  it("narrows to one group, and still offers the others", async () => {
    const { st } = await setUp();

    const { entries, total, groups } = await studentChangeLog(st.id, undefined, { ...page, group: "deadlines" });

    expect(entries.map((e) => e.kind)).toEqual([STUDENT_CHANGE.DEADLINE, STUDENT_CHANGE.DEADLINE]);
    expect(total).toBe(2);
    expect(groups).toEqual(["time", "deadlines", "account"]);
  });

  it("pages the two tables as one list", async () => {
    const { st } = await setUp();

    const second = await studentChangeLog(st.id, undefined, { page: 2, pageSize: 3 });

    expect(second.entries.map((e) => e.kind)).toEqual([STUDENT_CHANGE.HOURS]);
    expect(second.total).toBe(4);
  });

  it("calls a row with no mentor the hour bank where the student holds one", async () => {
    const { st, ga, masters, nodira } = await setUp();
    await prisma.hourAllocation.create({
      data: { studentId: st.id, programId: masters.id, mentorId: null, minutes: 600, deadline: new Date("2027-06-30"), isBank: true },
    });
    for (const programId of [ga.id, masters.id]) {
      await recordStudentChange(prisma, {
        studentId: st.id,
        kind: STUDENT_CHANGE.DEADLINE,
        programId,
        changedById: nodira.id,
        from: "2027-01-01",
        to: "2027-06-30",
      });
    }

    const { entries } = await studentChangeLog(st.id, undefined, page);
    const poolRows = entries.filter((e) => e.kind === STUDENT_CHANGE.DEADLINE && !e.mentor);

    expect(poolRows.map((e) => [e.program?.name, e.bank]).sort()).toEqual([
      ["Global Admissions", false],
      ["Master's Program", true],
    ]);
  });
});

describe("readChangeGroup", () => {
  it("reads a known group and nothing else", () => {
    expect(readChangeGroup("deadlines")).toBe("deadlines");
    expect(readChangeGroup("")).toBeUndefined();
    expect(readChangeGroup("everything")).toBeUndefined();
  });
});
