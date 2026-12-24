import * as z from "zod";

import {
  deleteStudentTask,
  setProgramTask,
  setStudentTask,
  setStudentTaskProgress,
  updateStudentTask,
} from "@/lib/actions/student-tasks";
import { readerFor } from "@/lib/api/v1/sessions";
import { studentWorkFor } from "@/lib/api/v1/student-work";
import type { ApiTask } from "@/lib/api/v1/types";
import { programTaskForm, taskCreateForm, taskEditForm, taskProgressForm } from "@/lib/api/v1/work-forms";
import { USER_STATUS } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";
import { data, day, defineTool, formOf, fromActionState, id, NOT_FOUND, refused, type AnyTool } from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { corrects, takesPart, writes } from "@/lib/mcp/tools/sessions/shared";
import { programOf } from "@/lib/mcp/tools/work/program-of";
import { taskToRead } from "@/lib/mcp/tools/work/readable";
import { prisma } from "@/lib/prisma";
import { programTaskReach } from "@/lib/program-task";
import { MAX_TASK_NOTE, MAX_TASK_TITLE } from "@/lib/student-tasks";

/** Tasks a student is set: work with a due day, moved along by the student. */

const TASK_ID = "The task: from get_student_work for staff and mentors, from get_student_home for the student.";
const NOT_YOURS = "That task isn't yours to change: only whoever set it and its program's admins can.";

const title = z.string().trim().min(1).max(MAX_TASK_TITLE).describe("What the student has to do, in a few words.");
const note = z.string().trim().max(MAX_TASK_NOTE).describe("Details. The student reads this.");

const taskRow = (task: ApiTask) => ({
  task_id: task.id,
  title: task.title,
  note: task.note,
  student: { student_id: task.student.id, name: task.student.name },
  program: { program_id: task.program.id, name: task.program.name },
  set_by: { id: task.mentor.id, name: task.mentor.name },
  due: task.due,
  days_left: task.daysLeft,
  overdue: task.overdue,
  percent: task.percent,
  done: task.done,
  completed_at: task.completedAt,
  you_can: Object.entries(task.can).flatMap(([what, may]) => (may ? [what] : [])),
});

const getTask = defineTool({
  name: "get_task",
  title: "Read a student's task",
  description:
    "One task a student was set: the work, its due day, how far along it is, who set it, and what this person may do to it.",
  group: "tasks",
  kind: "read",
  input: z.object({ task_id: id(TASK_ID) }).strict(),
  available: takesPart,
  run: async ({ user }, { task_id }) => {
    const task = await taskToRead(await readerFor(user), task_id);
    return task ? data(taskRow(task)) : refused(NOT_FOUND, "task_id");
  },
});

const setATask = defineTool({
  name: "set_student_task",
  title: "Set a student a task",
  description:
    "Puts a task with a due day on one student's list, in this person's name. Notifies the student and emails them and all their mentors, except those who turned task emails off. For a mentor working in the program and the program's admins.",
  group: "tasks",
  keywords: "homework assignment deadline",
  kind: "write",
  openWorld: true,
  input: z
    .object({
      student_id: id("The student."),
      program_id: id("Which program the work is for. Needed when they are in more than one of this person's.").optional(),
      title,
      due: day("Today or later, in Tashkent."),
      note: note.optional(),
    })
    .strict(),
  available: corrects,
  run: async ({ user }, { student_id, program_id, title, due, note }) => {
    // The student's page, which is where the website's form is, and the programs its menu offers.
    const work = await studentWorkFor(await readerFor(user), student_id);
    if (!work) return refused(NOT_FOUND, "student_id");
    const programs = work.canSetTaskIn;
    if (programs.length === 0) return refused("This person can't set this student a task: they don't work in the student's program.", "student_id");
    const program = program_id
      ? programs.find((p) => p.id === program_id)
      : programs.length === 1
        ? programs[0]
        : undefined;
    if (!program) {
      if (program_id) return refused(NOT_FOUND, "program_id");
      return refused(
        `${work.student.name} is in more than one program. Say which: ${programs.map((p) => `${p.name} (${p.id})`).join(", ")}.`,
        "program_id"
      );
    }
    // An email can't be taken back, so nobody is sent one before they are
    // approved or after they have left, as with a task for a whole program.
    const account = await prisma.user.findUniqueOrThrow({ where: { id: work.student.userId }, select: { status: true } });
    if (account.status !== USER_STATUS.ACTIVE) {
      return refused(
        `${work.student.name} ${account.status === USER_STATUS.PENDING ? "isn't approved yet" : "isn't an active student"}, so nothing was set.`,
        "student_id"
      );
    }
    const form = taskCreateForm({ studentProfileId: student_id, programId: program.id, title, due, note });
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", form.field);
    return fromActionState(await setStudentTask(null, form));
  },
});

const countRecipients = defineTool({
  name: "count_program_task_recipients",
  title: "Count who a program task reaches",
  description:
    "How many students set_program_task would give a task to now: every approved student in the program, exchange visitors included. Read it first and tell the person the number.",
  group: "tasks",
  kind: "read",
  input: z.object({ program_id: id("The program.") }).strict(),
  available: writes,
  run: async (ctx, { program_id }) => {
    const found = await programOf(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    return data({ program: found.program.name, students: await programTaskReach(program_id) });
  },
});

const setAProgramTask = defineTool({
  name: "set_program_task",
  title: "Set everyone in a program a task",
  keywords: "homework whole program",
  description:
    "Gives every approved student in a program the same task and emails each of them, except those who turned task emails off. Can't be undone: emails are sent at once, and the tasks can only be deleted one student at a time. Use it when the person has agreed to the number from count_program_task_recipients. Admins only.",
  group: "tasks",
  // Nothing takes back a mail to a whole program.
  kind: "destructive",
  openWorld: true,
  input: z
    .object({
      program_id: id("The program."),
      expected_students: z
        .number()
        .int()
        .min(1)
        .describe("The number the person agreed to. Nothing is set when the program has another number by now."),
      title,
      due: day("Today or later, in Tashkent."),
      note: note.optional(),
    })
    .strict(),
  available: writes,
  run: async (ctx, { program_id, expected_students, title, due, note }) => {
    const found = await programOf(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    const students = await programTaskReach(program_id);
    if (students !== expected_students && students > 0) {
      return refused(
        `Nothing was set. It would reach ${students} student${students === 1 ? "" : "s"}, not ${expected_students}. Check that number with the person first.`,
        "expected_students"
      );
    }
    const form = programTaskForm(program_id, { title, due, note });
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", form.field);
    return fromActionState(await setProgramTask(null, form));
  },
});

const updateATask = defineTool({
  name: "update_student_task",
  title: "Change a student's task",
  description:
    "Changes a task's title, due day or note. What is left out stays. Tells the student what changed. A task set for a whole program changes for this one student. For whoever set it and its program's admins.",
  group: "tasks",
  keywords: "homework extend deadline",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      task_id: id(TASK_ID),
      title: title.optional(),
      due: day("A new day must be today or later, in Tashkent.").optional(),
      note: note.nullable().optional().describe("Details. The student reads this. null clears it."),
    })
    .strict(),
  available: corrects,
  run: async ({ user }, { task_id, ...edit }) => {
    const task = await taskToRead(await readerFor(user), task_id);
    if (!task) return refused(NOT_FOUND, "task_id");
    if (!task.can.edit) return refused(NOT_YOURS, "task_id");
    const form = taskEditForm(task, edit);
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", form.field);
    const answer = fromActionState(await updateStudentTask(null, form));
    const now = await prisma.studentTask.findUnique({ where: { id: task.id }, select: { title: true, dueOn: true, note: true } });
    if (!now) return answer;
    return withLines(
      answer,
      whatChanged([
        ["Title", task.title, now.title],
        ["Due", task.due, toDateInputValue(now.dueOn)],
        ["Note", task.note, now.note],
      ])
    );
  },
});

const deleteATask = defineTool({
  name: "delete_student_task",
  title: "Withdraw a student's task",
  description:
    "Takes a task off a student's list, done or not. Can't be undone. Tells the student they no longer need to do it. For whoever set it and its program's admins.",
  group: "tasks",
  kind: "destructive",
  input: z.object({ task_id: id(TASK_ID) }).strict(),
  available: corrects,
  run: async ({ user }, { task_id }) => {
    const task = await taskToRead(await readerFor(user), task_id);
    if (!task) return refused(NOT_FOUND, "task_id");
    if (!task.can.delete) return refused(NOT_YOURS, "task_id");
    return fromActionState(await deleteStudentTask(null, formOf({ taskId: task.id })));
  },
});

const setProgress = defineTool({
  name: "set_task_progress",
  title: "Say how far a task is",
  description:
    "Records how far a student's task is. For the student, whoever set it and its program's admins. A student finishing or reopening one tells whoever set it; anybody else's change tells the student.",
  group: "tasks",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      task_id: id(TASK_ID),
      progress: z
        .enum(["0", "25", "50", "75", "done", "not_done"])
        .describe("Percent, or done. A percent on a finished task reopens it; not_done reopens it at 75."),
    })
    .strict(),
  available: async (ctx) => ctx.facts.isStudent || (await corrects(ctx)),
  run: async ({ user }, { task_id, progress }) => {
    const task = await taskToRead(await readerFor(user), task_id);
    if (!task) return refused(NOT_FOUND, "task_id");
    if (!task.can.progress) return refused(NOT_YOURS, "task_id");
    const form = taskProgressForm(
      task.id,
      progress === "done" ? { done: true } : progress === "not_done" ? { reopen: true } : { percent: Number(progress) }
    );
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", "progress");
    const was = task.done ? "done" : `${task.percent}%`;
    return withLines(fromActionState(await setStudentTaskProgress(null, form)), [`Before: ${was}.`]);
  },
});

export const studentTasks: AnyTool[] = [
  getTask,
  setATask,
  updateATask,
  setProgress,
  deleteATask,
  countRecipients,
  setAProgramTask,
];
