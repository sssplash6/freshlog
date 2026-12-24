import "server-only";

import { managedStudent, type ManagedStudent } from "@/lib/api/v1/admin-student";
import { readerFor, type Reader } from "@/lib/api/v1/sessions";
import type { ApiExchange } from "@/lib/api/v1/types";
import { canManageStudent, mentorReaches, scopeCovers, scopeIsEmpty } from "@/lib/authz";
import { canActAsMentor } from "@/lib/constants";
import type { ToolContext } from "@/lib/mcp/context";
import { NOT_FOUND, refused, type ToolResult } from "@/lib/mcp/define";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

/** Whose student this is, asked before anything of theirs is read. Shared by the student, hours and exchange tools. */

/** Whether they read any program as staff, and whether they may change one. `available` for the tools below. */
export const readsPrograms = async ({ facts }: ToolContext) => !scopeIsEmpty(await facts.adminScope());
export const changesPrograms = async ({ facts }: ToolContext) => !scopeIsEmpty(await facts.writeScope());
export const readsProgramsOrMentors = async (ctx: ToolContext) => ctx.facts.isMentor || (await readsPrograms(ctx));

/** Somebody with a Leader or Sales grant reads the record, so telling them "not found" would be untrue. */
export const READ_ONLY = "You can see this student, but your access doesn't let you change their record.";

/** One answer for a program that isn't theirs, isn't the person's to change, and isn't there. */
export const NOT_THEIR_PROGRAM = "They aren't in a program with that id that you may change. get_student lists their programs.";

export type StudentToChange = { reader: Reader; profile: ManagedStudent; name: string };

/** The student as the website's page of them lets this person change them, or the refusal to answer with. */
export async function studentToChange(user: User, studentId: string): Promise<StudentToChange | { refusal: ToolResult }> {
  const reader = await readerFor(user);
  const found = await managedStudent(reader, studentId);
  if (!found) return { refusal: refused(NOT_FOUND, "student_id") };
  if (!found.writes) return { refusal: refused(READ_ONLY, "student_id") };
  return { reader, profile: found.profile, name: nameOf(found.profile.user) };
}

/** Whether the student's page opens for this person, as `get_student` asks it. */
export async function opensRecord(user: User, studentId: string): Promise<boolean> {
  const profile = await prisma.studentProfile.findUnique({
    where: { id: studentId },
    select: { id: true, enrollments: { select: { programId: true } } },
  });
  if (!profile) return false;
  return (await canManageStudent(user, profile)) || (canActAsMentor(user) && (await mentorReaches(user, profile)));
}

export const nameOf = (person: { name: string | null; email: string }) => person.name ?? person.email;

/** The program, when the student is in it and this person may change it. */
export const programToChange = ({ reader, profile }: StudentToChange, programId: string) =>
  profile.enrollments.find((e) => e.programId === programId && scopeCovers(reader.write, e.programId))?.program;

/** Their programs this person reads: the only ones whose hours an answer may name. */
export const programsRead = ({ reader, profile }: StudentToChange) =>
  profile.enrollments.map((e) => e.programId).filter((programId) => scopeCovers(reader.read, programId));

/** One exchange as a tool answers it, field by field. */
export const exchangeRow = (e: ApiExchange) => ({
  id: e.id,
  ...(e.student ? { student: { id: e.student.id, name: e.student.name } } : {}),
  from: { id: e.from.id, name: e.from.name },
  to: { id: e.to.id, name: e.to.name },
  open: e.open,
  minutes_promised: e.cap,
  use_by: e.useBy,
  ran_out: e.ranOut,
  minutes_allocated: e.allocated,
  minutes_unallocated: e.unallocated,
  held_by: e.holders,
  minutes_completed: e.completed,
  minutes_missed: e.missed,
  minutes_remaining: e.remaining,
  minutes_forfeited: e.forfeited,
  minutes_extra: e.extra,
  sessions: e.sessions,
  sent_by: e.sentBy,
  note: e.note,
  called_off_by: e.returnedBy,
  call_off_note: e.returnNote,
  can_call_off: e.canReturn && e.sessions === 0,
});
