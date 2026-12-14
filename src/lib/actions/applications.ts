"use server";

import { revalidatePath } from "next/cache";

import { adminWriteScope, assertApplicationWrite, scopeCovers } from "@/lib/authz";
import {
  DECISION_LABEL,
  isApSubject,
  isDecision,
  isEssayStage,
  isRound,
  parseApScore,
  parseIelts,
  parseOptionalText,
  parseSat,
  parseSupplementalWords,
  tidyUniversityName,
  universityKey,
  wordsLabel,
} from "@/lib/applications";
import { sniffImageType } from "@/lib/avatar";
import { getCurrentUser } from "@/lib/dal";
import { RESULT_PHOTO_LIMIT, RESULT_PHOTO_MAX_BYTES } from "@/lib/result-photos";
import { prisma } from "@/lib/prisma";
import type { ActionState } from "@/lib/actions/shared";

/**
 * University applications, written by the student's mentors in a program that
 * tracks them and by that program's admins — `applicationAccess` decides, and
 * every action here asks it before it reads anything it would echo back.
 *
 * No notifications and no ledger: a stage moving from Writing to Finalizing is
 * not news anybody is waiting on, and none of it moves hours.
 */

/** The student, with what the gate needs, or null for every kind of "no". */
function loadStudent(studentProfileId: string) {
  return prisma.studentProfile.findUnique({
    where: { id: studentProfileId },
    select: {
      id: true,
      enrollments: { select: { programId: true, exchangeId: true } },
    },
  });
}

function revalidateStudent(studentProfileId: string) {
  revalidatePath(`/students/${studentProfileId}`);
  revalidatePath("/results");
}

/** SAT, IELTS, school and GPA — saved together, each one clearable. */
export async function saveApplicationSnapshot(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };

  const sat = parseSat(formData.get("sat"));
  if ("error" in sat) return { ok: false, error: sat.error, field: "sat" };
  const ielts = parseIelts(formData.get("ielts"));
  if ("error" in ielts) return { ok: false, error: ielts.error, field: "ielts" };
  const school = parseOptionalText(formData.get("school"), "School", 120);
  if ("error" in school) return { ok: false, error: school.error, field: "school" };
  const gpa = parseOptionalText(formData.get("gpa"), "GPA", 20);
  if ("error" in gpa) return { ok: false, error: gpa.error, field: "gpa" };

  const data = {
    sat: sat.value,
    ielts: ielts.value,
    school: school.value,
    gpa: gpa.value,
    updatedById: actor.id,
  };
  await prisma.studentApplication.upsert({
    where: { studentId: profile.id },
    create: { studentId: profile.id, ...data },
    update: data,
  });

  revalidateStudent(profile.id);
  return { ok: true, message: "Snapshot saved." };
}

/**
 * Move an essay to a stage: the motivational essay (`target` = "essay") or the
 * supplemental for one university on the student's list (`target` = that
 * row's id). Asked of the ROW's student, so a row id from another student's
 * list cannot be moved by somebody who may edit this one.
 */
export async function setEssayStage(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const target = String(formData.get("target") ?? "");
  const stage = String(formData.get("stage") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };
  if (!isEssayStage(stage)) return { ok: false, error: "Pick one of the four stages." };

  if (target === "essay") {
    await prisma.studentApplication.upsert({
      where: { studentId: profile.id },
      create: { studentId: profile.id, essayStage: stage, updatedById: actor.id },
      update: { essayStage: stage, updatedById: actor.id },
    });
  } else {
    const { count } = await prisma.studentUniversity.updateMany({
      where: { id: target, studentId: profile.id },
      data: { essayStage: stage },
    });
    if (count === 0) return { ok: false, error: "That university isn't on their list any more." };
  }

  revalidateStudent(profile.id);
  return { ok: true };
}

/**
 * Put a university on the student's list.
 *
 * Either one already in the shared list (`universityId`), whose word count
 * comes with it, or a new one (`newName` + `words`) — which is how the count
 * is entered, once, for everybody after. A new name that matches one already
 * there, however it is capitalised, is that one: the count already saved
 * stands, and the reader is told so rather than having theirs silently
 * dropped.
 */
export async function addStudentUniversity(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };

  const primary = String(formData.get("primary") ?? "") === "on";
  const rawRound = String(formData.get("round") ?? "");
  if (rawRound && !isRound(rawRound)) return { ok: false, error: "Pick ED, REA or EA, or none." };
  const round = primary && isRound(rawRound) ? rawRound : null;

  const universityId = String(formData.get("universityId") ?? "");
  let university: { id: string; name: string; supplementalWords: number };
  let note = "";
  if (universityId && universityId !== "new") {
    const found = await prisma.university.findUnique({ where: { id: universityId } });
    if (!found) return { ok: false, error: "Pick a university from the list." };
    university = found;
  } else {
    const name = tidyUniversityName(String(formData.get("newName") ?? ""));
    if (name.length < 2) return { ok: false, error: "Type the university's name.", field: "newName" };
    if (name.length > 120) return { ok: false, error: "That name is too long.", field: "newName" };
    const words = parseSupplementalWords(formData.get("words"));
    if ("error" in words) return { ok: false, error: words.error, field: "words" };

    const key = universityKey(name);
    const existing = await prisma.university.findUnique({ where: { nameKey: key } });
    if (existing) {
      university = existing;
      if (existing.supplementalWords !== words.value) {
        note = ` ${existing.name} was already saved with ${wordsLabel(existing.supplementalWords).toLowerCase()}, so that count stands.`;
      }
    } else {
      // A second mentor adding the same new name at the same moment loses the
      // unique key to the first, and takes the row the first one made.
      university = await prisma.university
        .create({
          data: { name, nameKey: key, supplementalWords: words.value, createdById: actor.id },
        })
        .catch(async (error) => {
          const raced = await prisma.university.findUnique({ where: { nameKey: key } });
          if (!raced) throw error;
          return raced;
        });
    }
  }

  const already = await prisma.studentUniversity.findUnique({
    where: { studentId_universityId: { studentId: profile.id, universityId: university.id } },
  });
  if (already) return { ok: false, error: `${university.name} is already on their list.` };

  await prisma.$transaction(async (tx) => {
    if (primary) {
      await tx.studentUniversity.updateMany({
        where: { studentId: profile.id, isPrimary: true },
        data: { isPrimary: false, round: null },
      });
    }
    await tx.studentUniversity.create({
      data: { studentId: profile.id, universityId: university.id, isPrimary: primary, round },
    });
  });

  revalidateStudent(profile.id);
  return {
    ok: true,
    message: `${university.name} added${primary ? " as their primary choice" : ""}.${note}`,
  };
}

/**
 * Make a university on the list the primary choice, with its round, or set
 * the primary's round. The previous primary, if any, becomes one of the
 * others and loses its round — a round belongs to the primary only.
 */
export async function setPrimaryUniversity(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const id = String(formData.get("id") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile) return denied ?? { ok: false, error: "Sign in to do that." };

  const rawRound = String(formData.get("round") ?? "");
  if (rawRound && !isRound(rawRound)) return { ok: false, error: "Pick ED, REA or EA, or none." };
  const round = isRound(rawRound) ? rawRound : null;

  const row = await prisma.studentUniversity.findFirst({
    where: { id, studentId: profile.id },
    include: { university: true },
  });
  if (!row) return { ok: false, error: "That university isn't on their list any more." };

  await prisma.$transaction([
    prisma.studentUniversity.updateMany({
      where: { studentId: profile.id, isPrimary: true, id: { not: row.id } },
      data: { isPrimary: false, round: null },
    }),
    prisma.studentUniversity.update({
      where: { id: row.id },
      data: { isPrimary: true, round },
    }),
  ]);

  revalidateStudent(profile.id);
  return {
    ok: true,
    message: `${row.university.name} is their primary choice${round ? ` (${round})` : ""}.`,
  };
}

/** Take a university off the student's list, with its supplemental's stage. */
export async function removeStudentUniversity(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const id = String(formData.get("id") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile) return denied ?? { ok: false, error: "Sign in to do that." };

  const row = await prisma.studentUniversity.findFirst({
    where: { id, studentId: profile.id },
    include: { university: true },
  });
  if (!row) return { ok: false, error: "That university isn't on their list any more." };

  await prisma.studentUniversity.delete({ where: { id: row.id } });

  revalidateStudent(profile.id);
  return { ok: true, message: `${row.university.name} removed from their list.` };
}

/**
 * Correct a university's supplemental word count — for every student who
 * lists it, since the count is the university's.
 *
 * An admin of a program that tracks applications, and nobody else: a mentor
 * picks the saved count, and a count any mentor could change would be one
 * mentor's typo on every student's page.
 */
export async function correctUniversityWords(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  if (!actor) return { ok: false, error: "Sign in to do that." };

  const scope = await adminWriteScope(actor);
  const tracked = await prisma.program.findMany({
    where: { tracksAdmissions: true },
    select: { id: true },
  });
  if (!tracked.some((p) => scopeCovers(scope, p.id))) {
    return { ok: false, error: "Only an admin of a program that tracks applications can correct a word count." };
  }

  const universityId = String(formData.get("universityId") ?? "");
  const university = await prisma.university.findUnique({ where: { id: universityId } });
  if (!university) return { ok: false, error: "That university isn't in the list." };

  const words = parseSupplementalWords(formData.get("words"));
  if ("error" in words) return { ok: false, error: words.error, field: "words" };
  if (words.value === university.supplementalWords) return { ok: true, message: "No change." };

  await prisma.university.update({
    where: { id: university.id },
    data: { supplementalWords: words.value },
  });

  // Every student page that lists it shows the new count.
  revalidatePath("/students/[id]", "page");
  return {
    ok: true,
    message: `${university.name}: ${wordsLabel(words.value).toLowerCase()}, for every student who lists it.`,
  };
}

/**
 * Record what a university answered, or clear it back to waiting
 * (`decision` = ""). Asked of the ROW's student, like the essay stage.
 *
 * `decidedAt` is the day it was recorded, not the day the letter came: it is
 * for ordering a season's results, and nobody types the letter's date.
 */
export async function setUniversityDecision(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const id = String(formData.get("id") ?? "");
  const raw = String(formData.get("decision") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile) return denied ?? { ok: false, error: "Sign in to do that." };
  if (raw !== "" && !isDecision(raw)) {
    return { ok: false, error: "Pick Admitted, Waitlisted, Deferred or Rejected — or Waiting." };
  }
  const decision = raw === "" ? null : raw;

  const row = await prisma.studentUniversity.findFirst({
    where: { id, studentId: profile.id },
    include: { university: { select: { name: true } } },
  });
  if (!row) return { ok: false, error: "That university isn't on their list any more." };
  if (row.decision === decision) return { ok: true, message: "No change." };

  await prisma.studentUniversity.update({
    where: { id: row.id },
    data: { decision, decidedAt: decision ? new Date() : null },
  });

  revalidateStudent(profile.id);
  return {
    ok: true,
    message: decision
      ? `${row.university.name}: ${DECISION_LABEL[decision].toLowerCase()}.`
      : `${row.university.name}: waiting for a decision.`,
  };
}

/**
 * Record an AP exam's score. One row per subject: a retake's score replaces
 * the one before, since the score that stands is the one anybody reads.
 */
export async function saveApScore(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const subject = String(formData.get("subject") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };
  if (!isApSubject(subject)) return { ok: false, error: "Pick an AP subject from the list.", field: "subject" };
  const score = parseApScore(formData.get("score"));
  if ("error" in score) return { ok: false, error: score.error, field: "score" };

  const key = { studentId_subject: { studentId: profile.id, subject } };
  const before = await prisma.studentApScore.findUnique({ where: key, select: { score: true } });
  await prisma.studentApScore.upsert({
    where: key,
    create: { studentId: profile.id, subject, score: score.value, updatedById: actor.id },
    update: { score: score.value, updatedById: actor.id },
  });

  revalidateStudent(profile.id);
  return {
    ok: true,
    message:
      before && before.score !== score.value
        ? `AP ${subject}: ${score.value}, replacing ${before.score}.`
        : `AP ${subject}: ${score.value}.`,
  };
}

/** Take an AP score off the student's results. */
export async function removeApScore(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const id = String(formData.get("id") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile) return denied ?? { ok: false, error: "Sign in to do that." };

  const { count } = await prisma.studentApScore.deleteMany({
    where: { id, studentId: profile.id },
  });
  if (count === 0) return { ok: false, error: "That score isn't on their results any more." };

  revalidateStudent(profile.id);
  return { ok: true, message: "AP score removed." };
}

/**
 * Put a photo on the student's Results card — an offer letter, a score report,
 * the student holding one. The newest becomes the card's cover.
 */
export async function addResultPhoto(formData: FormData): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };

  const file = formData.get("photo");
  if (!(file instanceof Blob) || file.size === 0) return { ok: false, error: "Choose a photo first." };
  if (file.size > RESULT_PHOTO_MAX_BYTES) {
    return { ok: false, error: "That photo is too large even after resizing. Try a smaller one." };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Trust the bytes, not the upload's Content-Type: they are served back.
  const mimeType = sniffImageType(bytes);
  if (!mimeType) return { ok: false, error: "That file isn't a PNG, JPEG or WebP image." };

  const count = await prisma.resultPhoto.count({ where: { studentId: profile.id } });
  if (count >= RESULT_PHOTO_LIMIT) {
    return { ok: false, error: `A card holds ${RESULT_PHOTO_LIMIT} photos. Remove one first.` };
  }
  await prisma.resultPhoto.create({
    data: { studentId: profile.id, bytes, mimeType, uploadedById: actor.id },
  });

  revalidateStudent(profile.id);
  return { ok: true, message: "Photo added." };
}

/** Take a photo off the student's Results card. */
export async function removeResultPhoto(formData: FormData): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const id = String(formData.get("id") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile) return denied ?? { ok: false, error: "Sign in to do that." };

  const { count } = await prisma.resultPhoto.deleteMany({ where: { id, studentId: profile.id } });
  if (count === 0) return { ok: false, error: "That photo isn't on their card any more." };

  revalidateStudent(profile.id);
  return { ok: true, message: "Photo removed." };
}

/**
 * Set or clear the SAT alone — from a Results card, where the rest of the
 * snapshot (IELTS, school, GPA) is not on screen and must not be cleared by a
 * form that never showed it.
 */
export async function saveSat(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await getCurrentUser();
  const studentProfileId = String(formData.get("studentProfileId") ?? "");
  const profile = await loadStudent(studentProfileId);
  const denied = await assertApplicationWrite(actor, profile);
  if (denied || !profile || !actor) return denied ?? { ok: false, error: "Sign in to do that." };

  const sat = parseSat(formData.get("sat"));
  if ("error" in sat) return { ok: false, error: sat.error, field: "sat" };

  await prisma.studentApplication.upsert({
    where: { studentId: profile.id },
    create: { studentId: profile.id, sat: sat.value, updatedById: actor.id },
    update: { sat: sat.value, updatedById: actor.id },
  });

  revalidateStudent(profile.id);
  return { ok: true, message: sat.value ? `SAT: ${sat.value}.` : "SAT cleared." };
}
