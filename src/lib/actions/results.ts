"use server";

import { revalidatePath } from "next/cache";

import { adminWriteScope, assertApplicationWrite, assertProgramScope, scopeCovers } from "@/lib/authz";
import { isApSubject } from "@/lib/applications";
import { ROLES } from "@/lib/constants";
import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import {
  CATEGORY_LABEL,
  attendanceYears,
  isResultCategory,
  parseCategories,
  parseResultFields,
  parseTestimonial,
  storeCategories,
  type ResultFields,
} from "@/lib/result-kinds";
import { studentCategories } from "@/lib/results";
import type { ActionState } from "@/lib/actions/shared";

/**
 * Results, written two ways into the same rows: by the admins of the program
 * a result belongs to, and by the student it is about, where their program
 * asks them to.
 *
 * A result names its program, so every question here is asked of the program
 * on the ROW and of the student's own enrollment in it — never of "a program
 * this student is in" (AGENTS.md § "Ask the row, not the student").
 *
 * No notifications and no ledger: none of it moves hours.
 */

/** One sentence for "not yours", "no such student" and "not in that program". */
const NOT_YOURS: ActionState = { ok: false, error: "You can't change that student's results." };

function revalidate(studentProfileId: string) {
  revalidatePath("/results");
  revalidatePath("/student/results");
  revalidatePath(`/students/${studentProfileId}`);
}

/** What a result reads as in a sentence: "Harvard: admitted", "SAT: 1520". */
function sentence(fields: Pick<ResultFields, "title" | "score">, verb: string): string {
  return fields.score != null ? `${fields.title}: ${fields.score}.` : `${fields.title} ${verb}.`;
}

/**
 * The student and the program a staff write is about, or null for every kind
 * of "no": not signed in, no such student, not their own program, no ADMIN
 * grant there.
 */
async function staffTarget(studentProfileId: string, programId: string) {
  const actor = await getCurrentUser();
  if (!actor) return null;
  const [profile, program] = await Promise.all([
    prisma.studentProfile.findUnique({
      where: { id: studentProfileId },
      select: { id: true, enrollments: { select: { programId: true, exchangeId: true } } },
    }),
    prisma.program.findUnique({
      where: { id: programId },
      select: { id: true, name: true, resultCategories: true, tracksAdmissions: true },
    }),
  ]);
  if (!profile || !program) return null;
  if (!scopeCovers(await adminWriteScope(actor), program.id)) return null;
  if (!profile.enrollments.some((e) => e.programId === program.id && !e.exchangeId)) return null;
  return { actor, profile, program };
}

/**
 * Record a result for a student, or correct one (`id`).
 *
 * The same thing entered twice is one result: a second "SAT" replaces the
 * first, as a retake's score does, and a university named again takes the new
 * answer. A student's own report is never the row replaced — theirs stays
 * theirs, and the card shows staff's entry over it.
 *
 * In a program that tracks applications, a SAT or an AP score goes where the
 * student's page keeps it, so the application and Results never hold two.
 */
export async function saveResult(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const programId = String(formData.get("programId") ?? "");
  const id = String(formData.get("id") ?? "");
  const target = await staffTarget(studentProfileId, programId);
  if (!target) return NOT_YOURS;
  const { actor, profile, program } = target;

  const parsed = parseResultFields(formData);
  if ("error" in parsed) return { ok: false, error: parsed.error, field: parsed.field };
  const fields = parsed.value;
  if (!parseCategories(program.resultCategories).includes(fields.category)) {
    return {
      ok: false,
      error: `${program.name} doesn't record ${CATEGORY_LABEL[fields.category].toLowerCase()} results.`,
      field: "category",
    };
  }

  if (id) {
    // The row's own student and program, so an id from another card changes nothing.
    const row = await prisma.studentResult.findFirst({
      where: { id, studentId: profile.id, programId: program.id },
      select: { id: true },
    });
    if (!row) return { ok: false, error: "That result isn't on their card any more." };
    await prisma.studentResult.update({
      where: { id: row.id },
      data: { ...fields, updatedById: actor.id },
    });
    revalidate(profile.id);
    return { ok: true, message: sentence(fields, "saved") };
  }

  if (program.tracksAdmissions && fields.category === "EXAM" && fields.score != null) {
    const subject = fields.title.startsWith("AP ") ? fields.title.slice(3) : "";
    if (fields.title === "SAT" || isApSubject(subject)) {
      const denied = await assertApplicationWrite(actor, profile);
      if (denied) return denied;
      if (fields.title === "SAT") {
        await prisma.studentApplication.upsert({
          where: { studentId: profile.id },
          create: { studentId: profile.id, sat: Number(fields.score), updatedById: actor.id },
          update: { sat: Number(fields.score), updatedById: actor.id },
        });
      } else {
        await prisma.studentApScore.upsert({
          where: { studentId_subject: { studentId: profile.id, subject } },
          create: { studentId: profile.id, subject, score: Number(fields.score), updatedById: actor.id },
          update: { score: Number(fields.score), updatedById: actor.id },
        });
      }
      revalidate(profile.id);
      return { ok: true, message: sentence(fields, "saved") };
    }
  }

  const same = await prisma.studentResult.findFirst({
    where: {
      studentId: profile.id,
      programId: program.id,
      category: fields.category,
      titleKey: fields.titleKey,
      byStudent: false,
    },
    select: { id: true },
  });
  if (same) {
    await prisma.studentResult.update({
      where: { id: same.id },
      data: { ...fields, updatedById: actor.id },
    });
  } else {
    await prisma.studentResult.create({
      data: {
        ...fields,
        studentId: profile.id,
        programId: program.id,
        createdById: actor.id,
        updatedById: actor.id,
      },
    });
  }

  revalidate(profile.id);
  return { ok: true, message: sentence(fields, same ? "updated" : "added") };
}

/** Take a result off a student's card — staff's own entry or the student's report. */
export async function removeResult(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };
  const id = String(formData.get("id") ?? "");
  const row = await prisma.studentResult.findUnique({
    where: { id },
    select: { id: true, studentId: true, programId: true, title: true },
  });
  if (!row || !scopeCovers(await adminWriteScope(actor), row.programId)) return NOT_YOURS;

  await prisma.studentResult.delete({ where: { id: row.id } });
  revalidate(row.studentId);
  return { ok: true, message: `${row.title} removed.` };
}

/**
 * Set the year a student's university decisions are for, or clear it. One per
 * application: every answer on a list is for the same autumn.
 */
export async function saveEntryYear(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const profile = await prisma.studentProfile.findUnique({
    where: { id: studentProfileId },
    select: { id: true, enrollments: { select: { programId: true, exchangeId: true } } },
  });
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };

  const raw = String(formData.get("entryYear") ?? "");
  const entryYear = raw === "" ? null : Number(raw);
  if (entryYear !== null && !attendanceYears().includes(entryYear)) {
    return { ok: false, error: "Pick the year of attendance.", field: "entryYear" };
  }

  await prisma.studentApplication.upsert({
    where: { studentId: profile.id },
    create: { studentId: profile.id, entryYear, updatedById: actor.id },
    update: { entryYear, updatedById: actor.id },
  });
  revalidate(profile.id);
  return {
    ok: true,
    message: entryYear ? `Year of attendance: ${entryYear}.` : "Year of attendance cleared.",
  };
}

/** The signed-in student's own profile, or null for anybody else. */
async function reportingStudent() {
  const actor = await getCurrentUser();
  if (!actor || actor.role !== ROLES.STUDENT) return null;
  const profile = await prisma.studentProfile.findUnique({
    where: { userId: actor.id },
    select: { id: true },
  });
  return profile ? { actor, profile } : null;
}

/**
 * A student reports a result of their own: an offer, a score, a rejection.
 *
 * Only to a program of their own that asks for this kind of result — an admin
 * chooses which, per program — and read only by that program's admins. A
 * second report about the same thing replaces their first.
 */
export async function reportResult(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const student = await reportingStudent();
  if (!student) return { ok: false, error: "Sign in as a student to report a result." };
  const { actor, profile } = student;

  const programId = String(formData.get("programId") ?? "");
  const enrollment = await prisma.studentEnrollment.findFirst({
    where: { studentId: profile.id, programId, exchangeId: null, program: { status: "ACTIVE" } },
    select: {
      program: { select: { id: true, name: true, resultCategories: true, studentResultCategories: true } },
    },
  });
  // "Not your program" and "no such program" are one answer.
  if (!enrollment) return { ok: false, error: "Pick one of your programs.", field: "programId" };
  const { program } = enrollment;

  const parsed = parseResultFields(formData);
  if ("error" in parsed) return { ok: false, error: parsed.error, field: parsed.field };
  const fields = parsed.value;
  if (!studentCategories(program).includes(fields.category)) {
    return {
      ok: false,
      error: `${program.name} doesn't ask for ${CATEGORY_LABEL[fields.category].toLowerCase()} results.`,
      field: "category",
    };
  }
  const testimonial = parseTestimonial(formData.get("testimonial"));
  if ("error" in testimonial) return { ok: false, error: testimonial.error, field: testimonial.field };

  const data = { ...fields, testimonial: testimonial.value, updatedById: actor.id };
  const mine = await prisma.studentResult.findFirst({
    where: {
      studentId: profile.id,
      programId: program.id,
      category: fields.category,
      titleKey: fields.titleKey,
      byStudent: true,
    },
    select: { id: true },
  });
  if (mine) {
    await prisma.studentResult.update({ where: { id: mine.id }, data });
  } else {
    await prisma.studentResult.create({
      data: {
        ...data,
        studentId: profile.id,
        programId: program.id,
        byStudent: true,
        createdById: actor.id,
      },
    });
  }

  revalidate(profile.id);
  return {
    ok: true,
    message: mine
      ? `Updated. ${program.name}'s admins see the new answer.`
      : `Sent to ${program.name}'s admins. Thank you for telling us.`,
  };
}

/** A student takes back a report of their own. Staff's entries are not theirs to remove. */
export async function removeOwnResult(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const student = await reportingStudent();
  if (!student) return { ok: false, error: "Sign in as a student to do that." };
  const id = String(formData.get("id") ?? "");
  const { count } = await prisma.studentResult.deleteMany({
    where: { id, studentId: student.profile.id, byStudent: true },
  });
  if (count === 0) return { ok: false, error: "That report isn't yours to remove any more." };
  revalidate(student.profile.id);
  return { ok: true, message: "Report removed." };
}

/**
 * Which kinds of result a program records, and which of those its students
 * may report. The program's own admins decide both.
 *
 * Unticking a kind hides what was entered under it and keeps it; ticking it
 * again brings it back. Students can only be asked for a kind the program
 * records, so a kind unticked on the left is dropped on the right.
 */
export async function setProgramResultCategories(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const programId = String(formData.get("programId") ?? "");
  const denied = await assertProgramScope(actor, programId);
  if (denied) return denied;

  const program = await prisma.program.findUnique({ where: { id: programId } });
  if (!program) return { ok: false, error: "Program not found." };

  const record = formData.getAll("record").map(String).filter(isResultCategory);
  const report = formData
    .getAll("report")
    .map(String)
    .filter(isResultCategory)
    .filter((c) => record.includes(c));
  const resultCategories = storeCategories(record);
  const studentResultCategories = storeCategories(report);
  if (
    resultCategories === program.resultCategories &&
    studentResultCategories === program.studentResultCategories
  ) {
    return { ok: true, message: "No change." };
  }

  await prisma.program.update({
    where: { id: programId },
    data: { resultCategories, studentResultCategories },
  });

  revalidatePath("/", "layout");
  const names = (list: typeof record) =>
    list.length === 0 ? "nothing" : parseCategories(storeCategories(list)).map((c) => CATEGORY_LABEL[c]).join(", ");
  return {
    ok: true,
    message: `${program.name} records: ${names(record)}. Students report: ${names(report)}.`,
  };
}
