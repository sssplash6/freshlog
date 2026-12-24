import * as z from "zod";

import { cancelClass, markClassHeld, scheduleClass } from "@/lib/actions/classes";
import { classesFor } from "@/lib/api/v1/classes";
import { scopeCovers } from "@/lib/authz";
import { MAX_CLASS_DAYS_AHEAD, MAX_CLASS_MINUTES } from "@/lib/class-schedule";
import { classProgramIds } from "@/lib/classes";
import type { ToolContext } from "@/lib/mcp/context";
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
import { activeMentor, corrects, lower, withOurNames } from "@/lib/mcp/tools/sessions/shared";
import { prisma } from "@/lib/prisma";

/** Classes booked ahead, in the programs that schedule them. */

const CLASS_ID = "The class, from list_classes.";

/** The Classes page is theirs: they mentor in, or are staff of, a program that schedules classes. */
const hasClasses = async ({ user, facts }: ToolContext): Promise<boolean> =>
  (facts.isMentor || (await facts.isStaff())) && (await classProgramIds(user)).length > 0;

/** A class on this person's Classes page: their own, or any in a program they are staff of. Null for the rest, and for none. */
async function classOnTheirPage({ user, facts }: ToolContext, classId: string) {
  const row = await prisma.scheduledClass.findUnique({
    where: { id: classId },
    select: { id: true, mentorId: true, programId: true },
  });
  if (!row || !(await classProgramIds(user)).includes(row.programId)) return null;
  const mine = facts.isMentor && row.mentorId === user.id;
  return mine || scopeCovers(await facts.adminScope(), row.programId) ? { ...row, mine } : null;
}

const listClasses = defineTool({
  name: "list_classes",
  title: "List classes",
  description:
    "One month of classes: a mentor's own, and for staff every class in their programs that schedule them. The first page also has each student's minutes for the month, and for a mentor the students they can book. A booked class only reserves time; a logged session charges it. Times are Tashkent's.",
  group: "classes",
  kind: "read",
  input: z
    .object({
      month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Write the month as YYYY-MM.")
        .optional()
        .describe("YYYY-MM. Leave out for this month."),
      student_id: id("Only this student.").optional(),
      program_id: id("Only classes in this program. The students' minutes stay those of every program listed.").optional(),
      ...paging(100, 50),
    })
    .strict(),
  available: hasClasses,
  run: async ({ user }, { month, student_id, program_id, limit, offset }) => {
    const view = await classesFor(user, month ?? "");
    if (!view) return refused("None of this person's programs schedules classes.");
    const wanted = view.diary.filter(
      (c) => (!student_id || c.student.id === student_id) && (!program_id || c.program.id === program_id)
    );
    const { items, ...rest } = pageOf(wanted, { limit, offset });
    const first = offset === 0;
    return data({
      month: view.month,
      today: view.today,
      classes: items.map((c) => ({
        class_id: c.id,
        day: c.day,
        time: c.time,
        minutes: c.minutes,
        student: { student_id: c.student.id, name: c.student.name },
        program: { program_id: c.program.id, name: c.program.name },
        // The page leaves the name off a mentor's own.
        mentor: c.mentor ? { mentor_id: c.mentor.id, name: c.mentor.name } : { mentor_id: user.id, name: user.name },
        topic: c.topic,
        status: c.status === "SCHEDULED" ? "booked" : lower(c.status),
        started: c.started,
        you_can: [...(c.can.cancel ? ["cancel"] : []), ...(c.can.held ? ["mark_held"] : [])],
      })),
      ...rest,
      students: first
        ? view.students
            .filter((s) => !student_id || s.student.id === student_id)
            .map((s) => ({
              student_id: s.student.id,
              name: s.student.name,
              classes: s.classes,
              booked_minutes: s.booked,
              held_minutes: s.held,
              total_minutes: s.total,
            }))
        : undefined,
      can_book:
        first && view.book
          ? view.targets
              .filter((t) => (!student_id || t.student === student_id) && (!program_id || t.program === program_id))
              .map((t) => ({ student_id: t.student, program_id: t.program, name: t.name, about: t.hint }))
          : undefined,
    });
  },
});

const scheduleAClass = defineTool({
  name: "schedule_class",
  title: "Book a class",
  description:
    "Books a class in the mentor's own diary and reserves that much of the student's time with them. It charges nothing until a session is logged. Nobody is told, the student neither. Refused when their unreserved time is too short, past its use-by day, or when it overlaps another class of this mentor.",
  group: "classes",
  kind: "write",
  input: z
    .object({
      student_id: id("One of can_book in list_classes."),
      program_id: id("The program given beside them there."),
      day: day(`The day, at most ${MAX_CLASS_DAYS_AHEAD} days ahead.`),
      time: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write the time as HH:MM, 24 hours.")
        .describe("When it starts, HH:MM in Tashkent, 24 hours."),
      minutes: z.number().int().min(5).max(MAX_CLASS_MINUTES).describe("How long, in minutes."),
      topic: z.string().trim().max(120).optional().describe("What it is about. Shown on the Classes page."),
    })
    .strict(),
  available: async (ctx) => activeMentor(ctx) && (await hasClasses(ctx)),
  run: async ({ user }, { student_id, program_id, day, time, minutes, topic }) => {
    if (!(await classProgramIds(user)).includes(program_id)) return refused(NOT_FOUND, "program_id");
    const state = await scheduleClass(
      null,
      formOf({ studentId: student_id, programId: program_id, date: day, time, minutes, topic })
    );
    return fromActionState(withOurNames(state, { date: "day", studentId: "student_id" }));
  },
});

const cancelAClass = defineTool({
  name: "cancel_class",
  title: "Cancel a class",
  description:
    "Cancels a booked class and frees the time it reserved. It can't be brought back, only booked again. Nobody is told: let the student know. For the mentor who booked it and admins of its program.",
  group: "classes",
  kind: "destructive",
  input: z.object({ class_id: id(CLASS_ID) }).strict(),
  available: async (ctx) => (await corrects(ctx)) && (await hasClasses(ctx)),
  run: async (ctx, { class_id }) => {
    const booked = await classOnTheirPage(ctx, class_id);
    if (!booked) return refused(NOT_FOUND, "class_id");
    if (!booked.mine && !scopeCovers(await ctx.facts.writeScope(), booked.programId)) {
      return refused("Only the mentor who booked it and admins of its program can cancel a class.", "class_id");
    }
    return fromActionState(await cancelClass(null, formOf({ classId: booked.id })));
  },
});

const markHeld = defineTool({
  name: "mark_class_held",
  title: "Mark a class held",
  description:
    "Ties a class that has started to the session this mentor already logged for that student on that day, so it stops reserving time. Charges nothing itself. With no session yet, use log_session with its class_id, which does both. Only the mentor who booked it.",
  group: "classes",
  kind: "write",
  input: z.object({ class_id: id(CLASS_ID) }).strict(),
  available: async (ctx) => ctx.facts.isMentor && (await hasClasses(ctx)),
  run: async (ctx, { class_id }) => {
    const booked = await classOnTheirPage(ctx, class_id);
    if (!booked) return refused(NOT_FOUND, "class_id");
    if (!booked.mine) return refused("Only the mentor who booked it can mark a class held.", "class_id");
    return fromActionState(await markClassHeld(null, formOf({ classId: booked.id })));
  },
});

export const classes: AnyTool[] = [listClasses, scheduleAClass, cancelAClass, markHeld];
