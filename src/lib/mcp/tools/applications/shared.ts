import type { ActionState } from "@/lib/actions/shared";
import { AP_SUBJECTS } from "@/lib/applications";
import { applicationAccess, canManageStudent, mentorReaches } from "@/lib/authz";
import { canActAsMentor } from "@/lib/constants";
import type { ToolContext } from "@/lib/mcp/context";
import { fromActionState, NOT_FOUND, refused, type ToolResult } from "@/lib/mcp/define";
import { prisma } from "@/lib/prisma";
import { applicationRecord } from "@/lib/screens/student-application";
import type { User } from "@/generated/prisma/client";

/** What the application, notes and results tools ask before they read or change anything. */

/** Staff of a program, or a mentor: the two kinds of person who open a student's page. */
export const opensStudents = async ({ facts }: ToolContext): Promise<boolean> => facts.isMentor || (await facts.isStaff());

/**
 * The student, for somebody `/students/[id]` opens for: staff of one of their
 * programs, or a mentor who reaches them. Null for everybody else, and for a
 * student who does not exist.
 */
export async function openStudent(user: User, studentId: string) {
  const profile = await prisma.studentProfile.findUnique({
    where: { id: studentId },
    select: {
      id: true,
      user: { select: { name: true, email: true } },
      enrollments: { select: { programId: true, exchangeId: true, program: { select: { name: true } } } },
    },
  });
  if (!profile) return null;
  const manages = await canManageStudent(user, profile);
  // The actions behind these tools don't ask for the reach, and the page does:
  // a mentor no longer opens a student who was archived.
  if (!manages && !(canActAsMentor(user) && (await mentorReaches(user, profile)))) return null;
  return { ...profile, manages };
}

type Opened = {
  student: NonNullable<Awaited<ReturnType<typeof openStudent>>>;
  access: { read: boolean; write: boolean };
  record: Awaited<ReturnType<typeof applicationRecord>>;
};

/**
 * A student's application for somebody who may read it, or change it when
 * `change` is asked for; otherwise the refusal to answer with.
 */
export async function openApplication(
  user: User,
  studentId: string,
  { change }: { change: boolean }
): Promise<Opened | { no: ToolResult }> {
  const student = await openStudent(user, studentId);
  if (!student) return { no: refused(NOT_FOUND, "student_id") };
  const access = await applicationAccess(user, student);
  if (!access.read) return { no: refused("There is no application you can see for this student.", "student_id") };
  if (change && !access.write) return { no: refused("You can't change that student's application.", "student_id") };
  return { student, access, record: await applicationRecord(user, student, access) };
}

/** What the actions call their fields, and what these tools call them. */
const ARGUMENT: Record<string, string> = {
  programId: "program_id",
  newName: "new_name",
  words: "supplemental_words",
  subject: "ap_subject",
  attendanceYear: "attendance_year",
  entryYear: "entry_year",
};

/** `fromActionState`, with a refusal naming the tool's own argument. */
export function answerOf(state: ActionState, fallback?: string): ToolResult {
  return fromActionState(state && !state.ok && state.field ? { ...state, field: ARGUMENT[state.field] ?? state.field } : state, fallback);
}

/** An answer's words with a sentence more, when it worked. */
export function adding(result: ToolResult, more: string | false | null | undefined): ToolResult {
  const [first, ...rest] = result.content;
  if (result.isError || !more || first?.type !== "text") return result;
  return { ...result, content: [{ type: "text", text: `${first.text} ${more}` }, ...rest] };
}

/** The whole list, once it is needed: forty names are too many to carry in every tool's description. */
export const PICK_AP = `Pick one of these: ${AP_SUBJECTS.join(", ")}.`;
