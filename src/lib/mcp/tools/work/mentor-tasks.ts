import * as z from "zod";

import { deleteMentorTask, setMentorTask, setMentorTaskDone } from "@/lib/actions/mentor-tasks";
import { mentorShareFor, mentorTasksFor } from "@/lib/api/v1/mentor-tasks";
import { mentorTaskForm, programMentorTasksFor } from "@/lib/api/v1/program-mentor-tasks";
import { scopeCovers } from "@/lib/authz";
import {
  data,
  day,
  defineTool,
  formOf,
  fromActionState,
  id,
  NOT_FOUND,
  pageOf,
  paging,
  refused,
  type AnyTool,
} from "@/lib/mcp/define";
import { writes } from "@/lib/mcp/tools/sessions/shared";
import { programOf } from "@/lib/mcp/tools/work/program-of";
import { MAX_MENTOR_TASK_NOTE, MAX_MENTOR_TASK_TITLE } from "@/lib/mentor-tasks";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";

/** Tasks a program's admins set its mentors. Each mentor finishes a share of their own. */

const people = (rows: readonly { id: string; name: string }[]) => rows.map(({ id, name }) => ({ student_id: id, name }));

const listMine = defineTool({
  name: "list_my_mentor_tasks",
  title: "List my tasks as a mentor",
  description:
    "What program admins have asked this mentor to do: open ones by due day, then those finished in the last 14 days. share_id is this mentor's own share, for set_mentor_task_done.",
  group: "tasks",
  kind: "read",
  input: z.object({}).strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user }) => {
    const mine = await mentorTasksFor(user);
    if (!mine) return refused("This person isn't a mentor.");
    return data({
      today: mine.today,
      tasks: mine.items.map((task) => ({
        share_id: task.id,
        title: task.title,
        note: task.note,
        program: task.program.name,
        set_by: task.from.name,
        about_students: people(task.about),
        due: task.due,
        days_left: task.daysLeft,
        overdue: task.overdue,
        done: task.done,
        completed_at: task.completedAt,
      })),
    });
  },
});

const setDone = defineTool({
  name: "set_mentor_task_done",
  title: "Finish or reopen my mentor task",
  description:
    "Marks this mentor's own share of a task done, or open again. The other mentors' shares don't change. Finishing tells the admin who set it; reopening tells nobody.",
  group: "tasks",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      share_id: id("Their share, from list_my_mentor_tasks."),
      done: z.boolean().describe("true: finished. false: open again."),
    })
    .strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user }, { share_id, done }) => {
    if (!(await mentorShareFor(user, share_id))) return refused(NOT_FOUND, "share_id");
    return fromActionState(
      await setMentorTaskDone(null, formOf({ assigneeId: share_id, intent: done ? "done" : "reopen" }))
    );
  },
});

const listProgramTasks = defineTool({
  name: "list_program_mentor_tasks",
  title: "List a program's mentor tasks",
  description:
    "What a program's admins have asked its mentors to do, open ones first by due day, with who has finished their share. people adds the mentors and students a new task can name.",
  group: "tasks",
  kind: "read",
  input: z
    .object({
      program_id: id("The program."),
      show: z.enum(["all", "open", "done"]).default("all").describe("done: every mentor on it has finished."),
      people: z.boolean().default(false).describe("true adds the program's mentors and students, for create_mentor_task."),
      ...paging(100, 25),
    })
    .strict(),
  available: ({ facts }) => facts.isStaff(),
  run: async (ctx, { program_id, show, people: withPeople, limit, offset }) => {
    const found = await programOf(ctx, program_id, "read");
    if ("refusal" in found) return found.refusal;
    const all = await programMentorTasksFor(program_id, found.program.canWrite);
    const wanted = all.items.filter((task) => show === "all" || task.done === (show === "done"));
    const { items, ...rest } = pageOf(wanted, { limit, offset });
    return data({
      program: found.program.name,
      today: all.today,
      can_change: all.can.write,
      tasks: items.map((task) => ({
        mentor_task_id: task.id,
        title: task.title,
        note: task.note,
        due: task.due,
        days_left: task.daysLeft,
        overdue: task.overdue,
        done: task.done,
        set_by: task.createdBy.name,
        mentors: task.assignees.map(({ mentor, done }) => ({ mentor_id: mentor.id, name: mentor.name, done })),
        about_students: people(task.about),
      })),
      ...rest,
      ...(withPeople
        ? { mentors: all.team.map(({ id, name }) => ({ mentor_id: id, name })), students: people(all.students) }
        : {}),
    });
  },
});

const createTask = defineTool({
  name: "create_mentor_task",
  title: "Set mentors a task",
  description:
    "Asks one or more of a program's mentors to do something by a day; each finishes their own share. Notifies those mentors. It can't be edited afterwards, only deleted and set again. Admins of the program only.",
  group: "tasks",
  kind: "write",
  input: z
    .object({
      program_id: id("The program."),
      title: z.string().trim().min(1).max(MAX_MENTOR_TASK_TITLE).describe("What they have to do, in a few words."),
      due: day("Today or later, in Tashkent."),
      mentor_ids: z
        .array(id("A mentor."))
        .min(1)
        .max(300)
        .describe("Who does it, all from this program: list_program_mentor_tasks with people true has them."),
      student_ids: z.array(id("A student.")).max(500).optional().describe("Whom it is about, all in this program. Leave out for nobody in particular."),
      note: z.string().trim().max(MAX_MENTOR_TASK_NOTE).optional().describe("Details. The mentors read this."),
    })
    .strict(),
  available: writes,
  run: async (ctx, { program_id, title, due, mentor_ids, student_ids, note }) => {
    const found = await programOf(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    if (due < programToday()) return refused("Pick today or a later day.", "due");
    const form = await mentorTaskForm(program_id, { title, due, note, mentors: mentor_ids, about: student_ids });
    if (!(form instanceof FormData)) {
      if (form.field === "mentors") return refused("Not all of these are mentors in this program.", "mentor_ids");
      if (form.field === "about") return refused("Not all of these are students in this program.", "student_ids");
      return refused("That isn't a valid value.", form.field);
    }
    return fromActionState(await setMentorTask(null, form));
  },
});

const deleteTask = defineTool({
  name: "delete_mentor_task",
  title: "Withdraw a mentor task",
  description:
    "Takes a task away from every mentor it was set, with the record of who had finished. Can't be undone, and the mentors aren't told. Admins of its program only.",
  group: "tasks",
  kind: "destructive",
  input: z.object({ mentor_task_id: id("The task, from list_program_mentor_tasks.") }).strict(),
  available: writes,
  run: async ({ facts }, { mentor_task_id }) => {
    const task = await prisma.mentorTask.findUnique({ where: { id: mentor_task_id }, select: { id: true, programId: true } });
    if (!task || !scopeCovers(await facts.adminScope(), task.programId)) return refused(NOT_FOUND, "mentor_task_id");
    if (!scopeCovers(await facts.writeScope(), task.programId)) {
      return refused("Only an admin of its program can delete a mentor task.", "mentor_task_id");
    }
    return fromActionState(await deleteMentorTask(null, formOf({ taskId: task.id })));
  },
});

export const mentorTasks: AnyTool[] = [listMine, setDone, listProgramTasks, createTask, deleteTask];
