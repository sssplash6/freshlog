import "server-only";

import * as z from "zod";

import { archiveStudent, restoreStudent } from "@/lib/actions/archive";
import {
  approveStudent,
  createStudents,
  deleteStudent,
  enrollStudent,
  moveStudent,
  rejectStudent,
  setStudentEmail,
  setStudentFolder,
  setStudentName,
  setStudentTelegram,
  unenrollStudent,
} from "@/lib/actions/students";
import { NAME_MAX } from "@/lib/actions/shared";
import { addStudentsForm } from "@/lib/api/v1/add-students";
import { readerFor } from "@/lib/api/v1/sessions";
import { canAdministerStudent, canManageStudent, mentorReaches, scopeCovers } from "@/lib/authz";
import { canActAsMentor, USER_STATUS } from "@/lib/constants";
import { enrollmentLabel } from "@/lib/enrollments";
import type { ToolContext } from "@/lib/mcp/context";
import {
  actionRedirect,
  defineTool,
  done,
  formOf,
  fromActionState,
  id,
  NOT_FOUND,
  refused,
  type AnyTool,
  type ToolResult,
} from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { changeHours } from "@/lib/mcp/tools/hours/figures";
import { changesPrograms, nameOf, programsRead, READ_ONLY, readsProgramsOrMentors, studentToChange } from "@/lib/mcp/tools/students/record";
import { prisma } from "@/lib/prisma";
import type { Program, User } from "@/generated/prisma/client";

/** Joining, moving and leaving programs, and a student's own details. Each tool is the website's own action. */

const studentId = id("The student, from list_students.");
const levelId = id("Where the program has levels, from list_program_options.");
const cohortId = id("Where the program or level has cohorts, from list_program_options.");
const folderUrl = z.string().trim().max(2000).describe("A link to their folder, https.");

/* ---------------------------------------------------------------- joining --- */

/** A program this person may add students to; null alike for one that isn't theirs and one that isn't there. */
async function programToAddTo({ facts }: ToolContext, programId: string): Promise<Program | null> {
  if (!scopeCovers(await facts.writeScope(), programId)) return null;
  return prisma.program.findUnique({ where: { id: programId } });
}

const addStudents = defineTool({
  name: "add_students",
  title: "Add students to a program",
  description:
    "Adds students to one program and emails each new one a sign-in link. They get the program's usual hours, if it has any. Rows with a bad email or a one-word name are skipped and named in the answer: pass that on. Someone already a student elsewhere is enrolled here too. Check the rows with the person first.",
  group: "students",
  // It lets somebody new in, so it is asked about first.
  kind: "destructive",
  openWorld: true,
  input: z
    .object({
      program_id: id("The program, from list_program_options."),
      level_id: levelId.optional(),
      cohort_id: cohortId.optional(),
      people: z
        .array(
          z
            .object({
              email: z.string().trim().min(1).max(254).describe("The address they will sign in with."),
              first_name: z.string().trim().max(NAME_MAX).describe("First name."),
              last_name: z.string().trim().max(NAME_MAX).describe("Last name."),
              folder_url: folderUrl.optional(),
            })
            .strict()
        )
        .min(1)
        .max(300)
        .describe("Up to 300 people."),
    })
    .strict(),
  available: changesPrograms,
  run: async (ctx, { program_id, level_id, cohort_id, people: rows }) => {
    const program = await programToAddTo(ctx, program_id);
    if (!program) return refused(NOT_FOUND, "program_id");
    const form = await addStudentsForm(program, {
      level: level_id,
      cohort: cohort_id,
      rows: rows.map((r) => ({ email: r.email, firstName: r.first_name, lastName: r.last_name, folderUrl: r.folder_url })),
    });
    if (form instanceof FormData) return fromActionState(await createStudents(null, form));
    if ("classHours" in form) return refused(`${program.name} keeps hours by class, so it has groups and not students. Use add_class_groups.`, "program_id");
    if ("field" in form && form.field === "level") return refused(`Say which level of ${program.name}: list_program_options has them.`, "level_id");
    if ("field" in form && form.field === "cohort") return refused(`Say which cohort of ${program.name}: list_program_options has them.`, "cohort_id");
    return refused("Those rows can't be read. Send an email, a first name and a last name for each person.", "people");
  },
});

const addClassGroups = defineTool({
  name: "add_class_groups",
  title: "Add class groups to a program",
  description:
    "Adds groups to a program that keeps its hours by class: each is a class that holds hours like a student does, with nobody to sign in as it. Each gets the program's usual hours, if it has any. Names already in the program are skipped and named. Nobody is told.",
  group: "students",
  kind: "write",
  input: z
    .object({
      program_id: id("A program with class hours, from list_program_options."),
      level_id: levelId.optional(),
      cohort_id: cohortId.optional(),
      groups: z
        .array(
          z
            .object({
              name: z.string().trim().min(1).max(NAME_MAX).describe("The group's name."),
              folder_url: folderUrl.optional(),
            })
            .strict()
        )
        .min(1)
        .max(100)
        .describe("Up to 100 groups."),
    })
    .strict(),
  available: changesPrograms,
  run: async (ctx, { program_id, level_id, cohort_id, groups }) => {
    const program = await programToAddTo(ctx, program_id);
    if (!program) return refused(NOT_FOUND, "program_id");
    if (!program.classHours) return refused(`${program.name} has students and not groups. Use add_students.`, "program_id");
    return fromActionState(
      await createStudents(
        null,
        formOf({
          programId: program.id,
          levelId: level_id,
          cohortId: cohort_id,
          groupName: groups.map((g) => g.name),
          // One for each name, blank or not: the action pairs them by position.
          folderUrl: groups.map((g) => g.folder_url ?? ""),
        })
      )
    );
  },
});

const approve = defineTool({
  name: "approve_student",
  title: "Approve a sign-up",
  description:
    "Lets in a student who signed up themselves and is waiting. Their account works from now, they are emailed a welcome, and each of their programs gives its usual hours, whose use-by date counts from today.",
  group: "students",
  // It lets somebody new in, so it is asked about first.
  kind: "destructive",
  openWorld: true,
  idempotent: true,
  input: z.object({ student_id: studentId }).strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    // The page draws Approve for a sign-up that is waiting and for nobody else.
    const { status } = await prisma.user.findUniqueOrThrow({ where: { id: who.profile.userId }, select: { status: true } });
    if (status === USER_STATUS.ARCHIVED) {
      return refused(`${who.name} is archived, not waiting for approval. set_student_archived with archived false brings them back.`, "student_id");
    }
    if (status !== USER_STATUS.PENDING) return done(`${who.name} is approved already. Nothing was changed.`);
    return changeHours({ id: who.profile.id, name: who.name }, programsRead(who), () =>
      approveStudent(null, formOf({ studentProfileId: who.profile.id }))
    );
  },
});

const reject = defineTool({
  name: "reject_student",
  title: "Reject a sign-up",
  description:
    "Turns away someone who signed up and is waiting for approval: their account and everything on it is deleted for good. They are not told. Only for a sign-up nobody has approved.",
  group: "students",
  kind: "destructive",
  input: z.object({ student_id: studentId }).strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    return fromActionState(await rejectStudent(null, formOf({ studentProfileId: who.profile.id })));
  },
});

const remove = defineTool({
  name: "delete_student",
  title: "Delete a student",
  description:
    "Deletes a student added by mistake, for good: the account, hours, plan, tasks, ratings and voided sessions, in every program. Refused once a session was logged, or if they are in a program you don't administer. They are not told. For a student who has left, use set_student_archived: it keeps everything.",
  group: "students",
  kind: "destructive",
  input: z.object({ student_id: studentId }).strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    return actionRedirect(() => deleteStudent(null, formOf({ studentProfileId: who.profile.id })), {
      to: ["/programs/", "/students"],
      worked: () => done(`${who.name} (${who.profile.user.email}) was deleted.`),
    });
  },
});

const setArchived = defineTool({
  name: "set_student_archived",
  title: "Archive or restore a student",
  description:
    "archived true: for a student who has left. They can't sign in, and leave the roster, the totals and their mentors' lists; hours and history are kept. archived false brings them back as they were. You must administer every program they are in. Nobody is told.",
  group: "students",
  keywords: "left quit graduated",
  kind: "destructive",
  input: z
    .object({
      student_id: studentId,
      archived: z.boolean().describe("true: archive. false: restore."),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, archived }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    const form = formOf({ studentProfileId: who.profile.id });
    return fromActionState(await (archived ? archiveStudent(null, form) : restoreStudent(null, form)));
  },
});

/* ---------------------------------------------------------------- details --- */

/** A name is the one detail a mentor who reaches the student may put right, so this asks both ways in. */
async function studentToRename(user: User, studentId: string) {
  const profile = await prisma.studentProfile.findUnique({
    where: { id: studentId },
    select: { id: true, user: { select: { name: true, email: true } }, enrollments: { select: { programId: true } } },
  });
  if (!profile) return { refusal: refused(NOT_FOUND, "student_id") };
  if (await canAdministerStudent(user, profile)) return { profile };
  if (canActAsMentor(user) && (await mentorReaches(user, profile))) return { profile };
  return { refusal: refused((await canManageStudent(user, profile)) ? READ_ONLY : NOT_FOUND, "student_id") };
}

const setName = defineTool({
  name: "set_student_name",
  title: "Correct a student's name",
  description:
    "Changes a student's name everywhere it is shown. For an admin of one of their programs or a mentor who works with them. Nobody is told, but the change log keeps the old name.",
  group: "students",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: studentId,
      name: z.string().trim().min(1).max(NAME_MAX).describe("First and last name."),
    })
    .strict(),
  available: readsProgramsOrMentors,
  run: async ({ user }, { student_id, name }) => {
    const who = await studentToRename(user, student_id);
    if (!who.profile) return who.refusal;
    const was = nameOf(who.profile.user);
    const answer = fromActionState(await setStudentName(null, formOf({ studentProfileId: who.profile.id, name })));
    return answer.isError ? answer : { ...answer, content: [...answer.content, { type: "text", text: `Before: ${was}.` }] };
  },
});

const setEmail = defineTool({
  name: "set_student_email",
  title: "Change a student's sign-in email",
  description:
    "Changes the address a student signs in with: whoever has the new address can sign in as them, and the old one stops working, AI connections included. Their weekly summary email is turned on. If they had only a placeholder address, the new one is sent a welcome. An empty sign-up made with the new address is deleted.",
  group: "students",
  kind: "destructive",
  openWorld: true,
  input: z
    .object({
      student_id: studentId,
      email: z.string().trim().min(3).max(254).describe("The new address."),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, email }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    const was = who.profile.user.email;
    return withLines(fromActionState(await setStudentEmail(null, formOf({ studentProfileId: who.profile.id, email }))), [`Before: ${was}.`]);
  },
});

const updateContact = defineTool({
  name: "update_student_contact",
  title: "Change a student's Telegram or folder",
  description:
    "Changes the Telegram handle staff and mentors reach a student on, or the link to their folder, or both. What is left out stays as it is. Nobody is told.",
  group: "students",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: studentId,
      telegram: z.string().trim().min(1).max(100).optional().describe("Their Telegram username. It can be changed but not removed."),
      folder_url: folderUrl.min(1).nullable().optional().describe("A link to their folder, https. null removes it."),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, telegram, folder_url }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    if (telegram === undefined && folder_url === undefined) return refused("Say what to change: telegram, folder_url or both.");
    const studentProfileId = who.profile.id;
    const answers: ToolResult[] = [];
    if (telegram !== undefined) {
      answers.push(fromActionState(await setStudentTelegram(null, formOf({ studentProfileId, telegramUsername: telegram }))));
    }
    // "" and not null: a blank link is what removes it.
    if (folder_url !== undefined && !answers[0]?.isError) {
      answers.push(fromActionState(await setStudentFolder(null, formOf({ studentProfileId, folderUrl: folder_url ?? "" }))));
    }
    const words = answers.flatMap((a) => a.content.map((part) => (part.type === "text" ? part.text : "")));
    if (answers.at(-1)!.isError) {
      // The first was saved when only the second was refused. That is not "refused", and the person has to hear both.
      return answers.length > 1 ? done(`${words[0]} The folder link was not saved: ${words.slice(1).join(" ")}`) : refused(words.join("\n"));
    }
    const now = await prisma.studentProfile.findUniqueOrThrow({ where: { id: studentProfileId }, select: { telegramUsername: true, folderUrl: true } });
    return withLines(
      done(words.join("\n")),
      whatChanged([
        ["Telegram", who.profile.telegramUsername, now.telegramUsername],
        ["Folder", who.profile.folderUrl, now.folderUrl],
      ])
    );
  },
});

/* --------------------------------------------------------------- programs --- */

const enroll = defineTool({
  name: "enroll_student",
  title: "Add a program to a student",
  description:
    "Enrolls an existing student in one more program you administer; their other programs and hours stay as they are. They get the new program's usual hours, if it has any, and are told. To change program instead, use move_student.",
  group: "students",
  kind: "write",
  input: z
    .object({
      student_id: studentId,
      program_id: id("The program to add, from list_program_options."),
      level_id: levelId.optional(),
      cohort_id: cohortId.optional(),
    })
    .strict(),
  available: changesPrograms,
  run: async (ctx, { student_id, program_id, level_id, cohort_id }) => {
    const who = await studentToChange(ctx.user, student_id);
    if ("refusal" in who) return who.refusal;
    const program = await programToAddTo(ctx, program_id);
    if (!program) return refused(NOT_FOUND, "program_id");
    return changeHours({ id: who.profile.id, name: who.name }, [program.id], () =>
      enrollStudent(null, formOf({ studentProfileId: who.profile.id, programId: program.id, levelId: level_id, cohortId: cohort_id }))
    );
  },
});

/** One of the student's enrollments that this person sees on their page. A program outside their scope is not told apart from none. */
async function enrollmentToChange(user: User, enrollmentId: string) {
  const row = await prisma.studentEnrollment.findUnique({ where: { id: enrollmentId }, select: { studentId: true, programId: true } });
  if (!row) return { refusal: refused(NOT_FOUND, "enrollment_id") };
  const reader = await readerFor(user);
  if (!scopeCovers(reader.read, row.programId)) return { refusal: refused(NOT_FOUND, "enrollment_id") };
  const who = await studentToChange(user, row.studentId);
  if ("refusal" in who) return who;
  const enrollment = who.profile.enrollments.find((e) => e.id === enrollmentId);
  if (!enrollment) return { refusal: refused(NOT_FOUND, "enrollment_id") };
  if (!scopeCovers(reader.write, enrollment.programId)) return { refusal: refused(`You can see ${enrollment.program.name}, but not change who is in it.`, "enrollment_id") };
  return { ...who, enrollment };
}

const enrollmentId = id("The enrollment to change: enrollment_id beside the program in get_student.");

const move = defineTool({
  name: "move_student",
  title: "Move a student to another program, level or cohort",
  description:
    "Moves one enrollment to another program, or to another level or cohort of the same one. You must administer both programs. Unused hours go to the new program, which also gives its usual hours; sessions already logged stay with the old one. The student is told, and so are the mentors whose hours moved. Moving back does not undo it exactly.",
  group: "students",
  kind: "destructive",
  input: z
    .object({
      enrollment_id: enrollmentId,
      program_id: id("The program to move to, from list_program_options. Leave out to stay in this one.").optional(),
      level_id: levelId.optional(),
      cohort_id: cohortId.optional(),
    })
    .strict(),
  available: changesPrograms,
  run: async (ctx, { enrollment_id, program_id, level_id, cohort_id }) => {
    const who = await enrollmentToChange(ctx.user, enrollment_id);
    if ("refusal" in who) return who.refusal;
    const { profile, enrollment: from, name } = who;
    const staying = program_id === undefined || program_id === from.programId;
    if (staying && level_id === undefined && cohort_id === undefined) return refused("Say where to: a program, a level or a cohort.");
    const program = staying ? from.program : await programToAddTo(ctx, program_id);
    if (!program) return refused(NOT_FOUND, "program_id");
    // The action reads a level or cohort left out as none, so inside one program what was not mentioned is sent as it is.
    const level = level_id ?? (staying ? from.levelId : undefined);
    const cohort = cohort_id ?? (staying && level === from.levelId ? from.cohortId : undefined);
    return changeHours({ id: profile.id, name }, [...new Set([from.programId, program.id])], () =>
      moveStudent(null, formOf({ studentProfileId: profile.id, enrollmentId: from.id, programId: program.id, levelId: level, cohortId: cohort }))
    );
  },
});

const unenroll = defineTool({
  name: "unenroll_student",
  title: "Take a student off a program",
  description:
    "Takes a student off one of their programs and deletes the plan items and tasks they had there. Only where nothing happened yet: refused if they hold hours or have sessions there, or if it is their only program. The student is told. It can't be undone; they can be enrolled again.",
  group: "students",
  kind: "destructive",
  input: z.object({ enrollment_id: enrollmentId }).strict(),
  available: changesPrograms,
  run: async ({ user }, { enrollment_id }) => {
    const who = await enrollmentToChange(user, enrollment_id);
    if ("refusal" in who) return who.refusal;
    // The page offers this only beside another program of theirs the reader can see.
    if (programsRead(who).length < 2) {
      return refused(`${enrollmentLabel(who.enrollment)} is the only program of theirs you can see, so they can't be taken off it here. Move them, or archive them if they have left.`, "enrollment_id");
    }
    return fromActionState(await unenrollStudent(null, formOf({ enrollmentId: who.enrollment.id })));
  },
});

export const people: AnyTool[] = [
  addStudents,
  addClassGroups,
  approve,
  reject,
  remove,
  setArchived,
  setName,
  setEmail,
  updateContact,
  enroll,
  move,
  unenroll,
];
