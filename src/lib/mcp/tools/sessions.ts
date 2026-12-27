import * as z from "zod";

import {
  answerSession,
  deleteSession,
  editSession,
  logSession,
  restoreSession,
  voidSession,
} from "@/lib/actions/sessions";
import { logForm, logMentorsFor, logOptionsFor, onBehalfMentor } from "@/lib/api/v1/log";
import { wallTime } from "@/lib/api/v1/practice";
import { answerForm, editForm, sessionForm } from "@/lib/api/v1/session-forms";
import { readerFor, scopeFor, sessionFor, sessionsPage, storedNote } from "@/lib/api/v1/sessions";
import type { ApiSession, Attendance, LogProgram, SessionEdit, SessionsQuery, TimeKind } from "@/lib/api/v1/types";
import { scopeIsEmpty, scopeProgramFilter } from "@/lib/authz";
import { CLASS_STATUS } from "@/lib/class-schedule";
import { attendanceOf, CONFIRM_WINDOW_DAYS, MAX_SESSION_MINUTES, timeKindOf } from "@/lib/constants";
import { formatDuration, toDateInputValue } from "@/lib/format";
import { templateNames } from "@/lib/interview-template-store";
import type { ToolContext } from "@/lib/mcp/context";
import {
  data,
  day,
  defineTool,
  done,
  fromActionState,
  id,
  link,
  NOT_FOUND,
  pageOf,
  paging,
  refused,
  type AnyTool,
  type ToolResult,
} from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { withTimeLeft } from "@/lib/mcp/tools/hours/figures";
import {
  activeMentor,
  attendanceWord,
  corrects,
  kindWord,
  lower,
  takesPart,
  withOurNames,
  writes,
} from "@/lib/mcp/tools/sessions/shared";
import { prisma } from "@/lib/prisma";
import { taskOptionsForSessions } from "@/lib/queries";
import { studentMeetings } from "@/lib/screens/student-meetings";
import { MAX_TASK_LENGTH } from "@/lib/tasks";
import { programToday, programWallClock } from "@/lib/when";
import type { User } from "@/generated/prisma/client";

/** Sessions: logging, correcting, voiding and answering them. */

const SESSION_ID = "The session, from list_sessions.";

/**
 * One session as its reader may be told it. A field with nothing in it is left
 * out, and so is one this reader isn't shown: "note: null" would say that the
 * mentor wrote nothing, which may not be true.
 */
const sessionRow = (session: ApiSession) => ({
  session_id: session.id,
  day: session.day,
  minutes: session.minutes,
  attendance: lower(session.attendance),
  kind: lower(session.kind),
  state: lower(session.state),
  charged: session.charged,
  student: { student_id: session.student.id, name: session.student.name },
  mentor: { mentor_id: session.mentor.id, name: session.mentor.name },
  program: { program_id: session.program.id, name: session.program.name },
  plan_item: session.task ? { plan_item_id: session.task.id, name: session.task.purpose } : undefined,
  mentor_note: session.note ?? undefined,
  student_answer: session.answer ? lower(session.answer) : undefined,
  student_note: session.answerNote ?? undefined,
  student_rating: session.answerRating ?? undefined,
  waiting_for_students_answer: session.needsAnswer || undefined,
  // The website asks for an answer once, and for a while; the action takes one at any time.
  you_can: Object.entries({ ...session.can, answer: session.needsAnswer && session.can.answer }).flatMap(([what, may]) =>
    may ? [what] : []
  ),
});

/** The API's word for each list the tool offers. */
const LISTS = { mine: undefined, logged_by_me: "mentor", my_programs: "admin", one_student: "record" } as const;
type List = keyof typeof LISTS;

/** The list the website opens on for this person. */
async function usualList({ facts }: ToolContext): Promise<List> {
  if (facts.isStudent) return "mine";
  return (await facts.isStaff()) && !scopeIsEmpty(await facts.adminScope()) ? "my_programs" : "logged_by_me";
}

const listSessions = defineTool({
  name: "list_sessions",
  title: "List sessions",
  description:
    "Logged sessions, latest first, with minutes totalled over the whole filter and not only this page. Completed minutes were attended and in the plan; missed ones were still charged. Fields left out of a row are empty or not this person's to read.",
  group: "sessions",
  kind: "read",
  input: z
    .object({
      list: z
        .enum(["mine", "logged_by_me", "my_programs", "one_student"])
        .optional()
        .describe(
          "mine: a student's own. logged_by_me: a mentor's own; for a mentor who is also staff, only in the programs they are staff of. my_programs: every session in the programs they are staff of. one_student: one student's whole record, with student_id. Leave out for the one the website opens on."
        ),
      student_id: id("Only this student.").optional(),
      mentor_id: id("Only sessions this mentor held.").optional(),
      program_id: id("Only this program.").optional(),
      plan_item_id: id("Only sessions toward this plan item.").optional(),
      period: z
        .enum(["week", "30d", "90d", "year"])
        .optional()
        .describe("week is Monday to today; the others are the last 30 or 90 days, or year. from and to win over it."),
      from: day("The first day.").optional(),
      to: day("The last day, included.").optional(),
      attendance: attendanceWord.optional().describe("Only sessions that went this way."),
      kind: kindWord.optional().describe("plan: counted against the student's time. extra: on top of it."),
      status: z.enum(["active", "voided"]).optional().describe("Leave out for both."),
      answer: z
        .enum(["needed", "disputed"])
        .optional()
        .describe("needed: the student is still asked whether it happened. disputed: they said something was wrong."),
      search: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("Part of a note, a plan item or a student's name; on my_programs a mentor's name too."),
      limit: z.number().int().min(1).max(50).default(20).describe("How many to return, 1 to 50."),
      cursor: z.string().max(300).optional().describe("The next_cursor of the answer before, to read on from it."),
    })
    .strict(),
  available: takesPart,
  run: async (ctx, { list: asked, ...given }) => {
    const list = asked ?? (given.student_id && !ctx.facts.isStudent ? "one_student" : await usualList(ctx));
    // What a list doesn't take is refused: the loader would leave it out, and the
    // answer would read as filtered when it wasn't.
    const missing = (field: string) => refused(`The list "${list}" can't be narrowed by this. Leave it out, or ask for another list.`, field);
    if (given.search && (list === "mine" || list === "one_student")) return missing("search");
    if (given.student_id && list === "mine") return missing("student_id");
    if (given.mentor_id && list === "logged_by_me") return missing("mentor_id");
    if (list === "one_student" && !given.student_id) return refused("Say which student.", "student_id");

    const reader = await readerFor(ctx.user);
    const query: SessionsQuery = {
      as: LISTS[list],
      student: given.student_id,
      mentor: given.mentor_id,
      program: given.program_id,
      assignment: given.plan_item_id,
      period: given.period,
      from: given.from,
      to: given.to,
      attendance: given.attendance,
      kind: given.kind,
      status: given.status,
      answer: given.answer,
      q: given.search,
      limit: String(given.limit),
      cursor: given.cursor,
    };
    // Without an `as` a mentor's own list would answer for "mine".
    const scope = list === "mine" && !ctx.facts.isStudent ? null : await scopeFor(reader, query);
    if (!scope) {
      return list === "one_student"
        ? refused(NOT_FOUND, "student_id")
        : refused(`This person has no list "${list}".`, "list");
    }
    const page = await sessionsPage(reader, query);
    if ("refused" in page) return refused(page.refused, page.field);
    return data({
      list,
      sessions: page.items.map(sessionRow),
      next_cursor: page.nextCursor,
      totals: {
        sessions: page.totals.count,
        completed_minutes: page.totals.charged - page.totals.missed,
        missed_minutes: page.totals.missed,
        extra_minutes: page.totals.extra,
        voided_minutes: page.totals.voided,
      },
      disputed: page.counts.disputed,
      voided: page.counts.voided,
    });
  },
});

const getSession = defineTool({
  name: "get_session",
  title: "Read a session",
  description:
    "One logged session, as this person may see it. For somebody who may edit it, plan_item_choices lists the plan items it can be moved to with edit_session.",
  group: "sessions",
  kind: "read",
  input: z.object({ session_id: id(SESSION_ID) }).strict(),
  available: takesPart,
  run: async ({ user }, { session_id }) => {
    const session = await sessionFor(await readerFor(user), session_id);
    if (!session) return refused(NOT_FOUND, "session_id");
    return data({
      ...sessionRow(session),
      plan_item_choices: session.can.edit ? await planItemsFor(session) : undefined,
    });
  },
});

/** What the website's Agenda item menu offers a session: the items of its own mentor, for its own student and program. */
async function planItemsFor(session: ApiSession) {
  const options = await taskOptionsForSessions([
    { id: session.id, studentId: session.student.id, programId: session.program.id, mentorId: session.mentor.id },
  ]);
  return (options[session.id] ?? []).map(({ value, label }) => ({ plan_item_id: value, name: label }));
}

const listLogMentors = defineTool({
  name: "list_log_mentors",
  title: "List mentors to log for",
  description:
    "The mentors an admin can log a session for: those working in the programs they administer. Pass one's mentor_id to get_log_options and log_session.",
  group: "sessions",
  kind: "read",
  input: z
    .object({ program_id: id("Only mentors in this program.").optional(), ...paging(200, 100) })
    .strict(),
  available: writes,
  run: async ({ user }, { program_id, limit, offset }) => {
    const mentors = await logMentorsFor(await readerFor(user), program_id);
    const { items, ...rest } = pageOf(mentors, { limit, offset });
    return data({ mentors: items.map((m) => ({ mentor_id: m.id, name: m.name })), ...rest });
  },
});

type Whose = { mentor: User; onBehalf?: { programIds: readonly string[] | undefined } };

/**
 * Whose session is being logged. An admin always names the mentor, themselves
 * included, as the website's form makes them: left to default, somebody else's
 * meeting went down under the admin's own name.
 */
async function whoseSession(ctx: ToolContext, mentorId: string | undefined): Promise<Whose | { refusal: ToolResult }> {
  const { user, facts } = ctx;
  if (mentorId === undefined && (await writes(ctx))) {
    const own = facts.isMentor ? ` If they held it themselves, send their own id, ${user.id}.` : "";
    return { refusal: refused(`Say which mentor held the session: list_log_mentors has them.${own}`, "mentor_id") };
  }
  if (mentorId === undefined || mentorId === user.id) {
    return activeMentor(ctx) ? { mentor: user } : { refusal: refused(NOT_FOUND, "mentor_id") };
  }
  const reader = await readerFor(user);
  const mentor = await onBehalfMentor(reader, mentorId);
  if (!mentor) return { refusal: refused(NOT_FOUND, "mentor_id") };
  return { mentor, onBehalf: { programIds: scopeProgramFilter(reader.write) } };
}

const getLogOptions = defineTool({
  name: "get_log_options",
  title: "Who a session can be logged for",
  description:
    "The students a mentor can log a session for, and per program what time they have left, its use-by day and the plan items a session can go toward. time is ready, none (nothing granted yet), overdrawn or expired; for the last two log_session asks before charging. Read it before log_session.",
  group: "sessions",
  kind: "read",
  input: z
    .object({
      mentor_id: id("Whose students. Needed from an admin, from list_log_mentors; a mentor leaves it out.").optional(),
      student_id: id("Only this student.").optional(),
      program_id: id("Only students in this program.").optional(),
      search: z.string().trim().min(1).max(100).optional().describe("Part of the student's name."),
      ...paging(50, 25),
    })
    .strict(),
  available: corrects,
  run: async (ctx, { mentor_id, student_id, program_id, search, limit, offset }) => {
    const whose = await whoseSession(ctx, mentor_id);
    if ("refusal" in whose) return whose.refusal;
    const options = await logOptionsFor(whose.mentor, new Date(), whose.onBehalf);
    const wanted = search?.toLowerCase();
    const students = options.students
      .filter((s) => !student_id || s.id === student_id)
      .filter((s) => !program_id || s.programs.some((p) => p.program.id === program_id))
      .filter((s) => !wanted || s.name.toLowerCase().includes(wanted));
    const lastLength = new Map(options.recent.map((r) => [`${r.studentProfileId}:${r.programId}`, r.minutes]));
    const { items, ...rest } = pageOf(students, { limit, offset });
    return data({
      today: options.today,
      mentor: { mentor_id: whose.mentor.id, name: whose.mentor.name ?? whose.mentor.email },
      students: items.map((s) => ({
        student_id: s.id,
        name: s.name,
        programs: s.programs.map((p) => ({
          program_id: p.program.id,
          name: p.program.name,
          time: p.state,
          minutes_left: p.remaining,
          minutes_granted: p.allocated,
          use_by: p.useBy,
          last_session_minutes: lastLength.get(`${s.id}:${p.program.id}`),
          plan_items: p.goals.map((g) => ({ plan_item_id: g.id, name: g.label })),
        })),
      })),
      ...rest,
      usual_plan_item_names: options.planPresets,
    });
  },
});

/** Why the website stops to ask before charging this student's time; null when it doesn't. */
function spentTime(name: string, program: LogProgram): string | null {
  if (program.state === "expired") {
    return `${name}'s time in ${program.program.name} expired${program.useBy ? ` on ${program.useBy}` : ""}.`;
  }
  if (program.state === "overdrawn") {
    return `${name}'s time in ${program.program.name} is overdrawn by ${formatDuration(-(program.remaining ?? 0))}, and this would add to it.`;
  }
  return null;
}

/** The mentor's own booked class a session is to mark held, or why it can't. */
async function classToHold(mentor: User, classId: string, studentId: string, programId: string): Promise<ToolResult | null> {
  const row = await prisma.scheduledClass.findUnique({
    where: { id: classId },
    select: { mentorId: true, studentId: true, programId: true, status: true, startsAt: true },
  });
  if (!row || row.mentorId !== mentor.id) return refused(NOT_FOUND, "class_id");
  if (row.studentId !== studentId || row.programId !== programId) {
    return refused("That class is with another student or in another program.", "class_id");
  }
  if (row.status !== CLASS_STATUS.SCHEDULED) return refused("That class is already closed.", "class_id");
  if (row.startsAt.getTime() > programWallClock(new Date()).getTime()) return refused("It hasn't started yet.", "class_id");
  return null;
}

const logASession = defineTool({
  name: "log_session",
  title: "Log a session",
  description:
    "Records a meeting that has happened. In the plan it is charged to the student's time, even when they were absent; extra and rescheduled ones charge nothing. Tells the student, the program's admins, and the mentor when an admin logs it for them. void_session takes it back.",
  group: "sessions",
  kind: "write",
  input: z
    .object({
      student_id: id("The student, from get_log_options."),
      program_id: id("The program it was for. Needed when the student is in more than one of the mentor's.").optional(),
      day: day("The day it was held, today or earlier in Tashkent."),
      minutes: z.number().int().min(1).max(MAX_SESSION_MINUTES).describe("How long it took, in whole minutes."),
      attendance: attendanceWord
        .default("attended")
        .describe("late and absent are charged like attended. rescheduled charges nothing."),
      kind: kindWord.default("plan").describe("plan: counts against the student's time. extra: on top of it, charges nothing."),
      note: z.string().optional().describe("What was covered and what is next. The mentor and staff read it, the student doesn't."),
      plan_item_id: id("The plan item worked on, from get_log_options. Optional: leave it out when the person names none, and don't ask for one.").optional(),
      new_plan_item: z
        .string()
        .trim()
        .min(1)
        .max(MAX_TASK_LENGTH)
        .optional()
        .describe("Instead of plan_item_id: names the work and adds it to the student's plan, unless an open item has that name."),
      mentor_id: id("Who held it. Needed from an admin, from list_log_mentors; a mentor leaves it out.").optional(),
      class_id: id("The mentor's own booked class this delivers, from list_classes: it is marked held.").optional(),
      charge_spent_time: z
        .boolean()
        .default(false)
        .describe("true once the person has agreed to charge time that is already overdrawn or expired. The tool says when to ask."),
    })
    .strict(),
  available: corrects,
  run: async (ctx, input) => {
    const { student_id, attendance, kind, class_id } = input;
    if (input.plan_item_id && input.new_plan_item) {
      return refused("Send plan_item_id or new_plan_item, not both.", "new_plan_item");
    }
    const whose = await whoseSession(ctx, input.mentor_id);
    if ("refusal" in whose) return whose.refusal;

    // The picker's own list, so somebody it doesn't offer reads like nobody at all.
    const { students } = await logOptionsFor(whose.mentor, new Date(), whose.onBehalf);
    const student = students.find((s) => s.id === student_id);
    if (!student) return refused(NOT_FOUND, "student_id");
    const program = input.program_id
      ? student.programs.find((p) => p.program.id === input.program_id)
      : student.programs.length === 1
        ? student.programs[0]
        : undefined;
    if (!program) {
      if (input.program_id) return refused(NOT_FOUND, "program_id");
      const names = student.programs.map((p) => `${p.program.name} (${p.program.id})`).join(", ");
      return refused(`${student.name} is in more than one program. Say which one this was for: ${names}.`, "program_id");
    }

    const charges = kind === "plan" && attendance !== "rescheduled";
    const spent = charges && !input.charge_spent_time ? spentTime(student.name, program) : null;
    if (spent) {
      return refused(
        `Nothing was logged. ${spent} Ask the person: charge_spent_time true counts it anyway, kind extra charges nothing.`,
        "charge_spent_time"
      );
    }
    if (class_id) {
      const wrong = await classToHold(ctx.user, class_id, student_id, program.program.id);
      if (wrong) return wrong;
      if (whose.mentor.id !== ctx.user.id) return refused(NOT_FOUND, "class_id");
    }

    const form = logForm(
      {
        studentProfileId: student_id,
        programId: program.program.id,
        day: input.day,
        minutes: input.minutes,
        attendance: attendance.toUpperCase(),
        kind: kind.toUpperCase(),
        note: input.note,
        assignmentId: input.plan_item_id,
        newPlanItem: input.new_plan_item,
        mentor: whose.onBehalf ? whose.mentor.id : undefined,
      },
      Boolean(whose.onBehalf)
    );
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", form.field);
    if (class_id) form.set("classId", class_id);

    const state = await logSession(null, form);
    if (!state?.ok || !state.receipt) {
      return fromActionState(
        withOurNames(state, {
          studentProfileId: "student_id",
          programId: "program_id",
          assignmentId: input.new_plan_item ? "new_plan_item" : "plan_item_id",
          mentorId: "mentor_id",
          date: "day",
        })
      );
    }
    const held =
      class_id !== undefined &&
      (await prisma.scheduledClass.count({ where: { id: class_id, sessionId: state.receipt.id } })) === 1;
    const aboutClass = !class_id
      ? ""
      : held
        ? " The class is marked held."
        : " The class is still booked: only a session charged to the plan marks one held.";
    return done(`${state.message ?? state.receipt.headline}${aboutClass}`, { session_id: state.receipt.id });
  },
});

const editASession = defineTool({
  name: "edit_session",
  title: "Correct a session",
  description:
    "Corrects a logged session: its length, day, attendance, kind, note or plan item. What is left out stays. The student's time moves by the difference. Tells the student, the program's admins and the mentor. The student and mentor can't be changed: void it and log another. Only its own mentor or an admin of its program.",
  group: "sessions",
  keywords: "fix wrong session",
  kind: "write",
  input: z
    .object({
      session_id: id(SESSION_ID),
      day: day("The day it was held, today or earlier in Tashkent.").optional(),
      minutes: z.number().int().min(1).max(MAX_SESSION_MINUTES).optional().describe("How long it took, in whole minutes."),
      attendance: attendanceWord.optional().describe("rescheduled gives the time back; the others charge it."),
      kind: kindWord.optional().describe("plan: counts against the student's time. extra: charges nothing."),
      note: z.string().nullable().optional().describe("The mentor's note, replaced whole. null clears it."),
      plan_item_id: id("One of plan_item_choices from get_session. It can be swapped, not taken off.").optional(),
    })
    .strict(),
  available: corrects,
  run: async ({ user }, { session_id, plan_item_id, ...given }) => {
    const session = await sessionFor(await readerFor(user), session_id);
    if (!session) return refused(NOT_FOUND, "session_id");
    if (plan_item_id && plan_item_id !== session.task?.id && session.can.edit) {
      const choices = await planItemsFor(session);
      if (!choices.some((choice) => choice.plan_item_id === plan_item_id)) {
        return refused("That isn't one of this session's plan_item_choices. get_session lists them.", "plan_item_id");
      }
    }
    const edit: SessionEdit = {
      day: given.day,
      minutes: given.minutes,
      attendance: given.attendance?.toUpperCase() as Attendance | undefined,
      kind: given.kind?.toUpperCase() as TimeKind | undefined,
      note: given.note,
      assignmentId: plan_item_id,
    };
    // The action tells everybody about a correction even when nothing in it is
    // new. The website only sends one when a field is touched.
    const note = await storedNote(session.id);
    const changed =
      (edit.day ?? session.day) !== session.day ||
      (edit.minutes ?? session.minutes) !== session.minutes ||
      (edit.attendance ?? session.attendance) !== session.attendance ||
      (edit.kind ?? session.kind) !== session.kind ||
      (edit.note !== undefined && (edit.note?.trim() || null) !== note) ||
      (edit.assignmentId ?? session.task?.id) !== session.task?.id;
    if (session.can.edit && !changed) return done("Nothing changed, and nobody was told.");
    const answer = await withTimeLeft(session, async () => fromActionState(await editSession(null, editForm(session, edit, note))));
    const now = answer.isError ? null : await sessionFor(await readerFor(user), session_id);
    if (!now) return answer;
    return withLines(
      answer,
      whatChanged([
        ["Day", session.day, now.day],
        ["Minutes", session.minutes, now.minutes],
        ["Attendance", lower(session.attendance), lower(now.attendance)],
        ["Kind", lower(session.kind), lower(now.kind)],
        ["Plan item", session.task?.purpose, now.task?.purpose],
        ["Note", note, await storedNote(session.id)],
      ])
    );
  },
});

const voidASession = defineTool({
  name: "void_session",
  title: "Void a session",
  description:
    "Takes a session out of the count: the row stays, marked voided, and its time goes back to the student. Tells the student, the program's admins and the mentor. restore_session undoes it. Only its own mentor or an admin of its program.",
  group: "sessions",
  keywords: "undo cancel wrong session",
  kind: "destructive",
  input: z.object({ session_id: id(SESSION_ID) }).strict(),
  available: corrects,
  run: async ({ user }, { session_id }) => {
    const session = await sessionFor(await readerFor(user), session_id);
    if (!session) return refused(NOT_FOUND, "session_id");
    return withTimeLeft(session, async () => fromActionState(await voidSession(null, sessionForm(session.id))));
  },
});

const restoreASession = defineTool({
  name: "restore_session",
  title: "Restore a voided session",
  description:
    "Puts a voided session back, which charges its time again. Tells the student, the program's admins and the mentor. Refused once the student has left the program. Only its own mentor or an admin of its program.",
  group: "sessions",
  kind: "write",
  idempotent: true,
  input: z.object({ session_id: id("The voided session, from list_sessions with status voided.") }).strict(),
  available: corrects,
  run: async ({ user }, { session_id }) => {
    const session = await sessionFor(await readerFor(user), session_id);
    if (!session) return refused(NOT_FOUND, "session_id");
    return withTimeLeft(session, async () => fromActionState(await restoreSession(null, sessionForm(session.id))));
  },
});

const deleteASession = defineTool({
  name: "delete_session",
  title: "Delete a session",
  description:
    "Erases a session for good, its note and the student's answer with it; its time goes back. Can't be undone. For a duplicate or one logged on the wrong student: otherwise use void_session, which keeps the record. Admins of its program only. Tells the student, the mentor and the other admins.",
  group: "sessions",
  kind: "destructive",
  input: z.object({ session_id: id(SESSION_ID) }).strict(),
  available: writes,
  run: async ({ user }, { session_id }) => {
    const session = await sessionFor(await readerFor(user), session_id);
    if (!session) return refused(NOT_FOUND, "session_id");
    return withTimeLeft(session, async () => fromActionState(await deleteSession(null, sessionForm(session.id))));
  },
});

const answerASession = defineTool({
  name: "answer_session",
  title: "Say whether a session happened",
  description: `A student's answer to a session their mentor logged, asked for ${CONFIRM_WINDOW_DAYS} days and given once. It moves no time by itself. confirmed tells the mentor, the rating included; disputed tells the mentor and the program's admins, with the note. Use the student's own words and rating, never invented ones.`,
  group: "sessions",
  // Given once: nothing takes back a dispute, or a rating.
  kind: "destructive",
  input: z
    .object({
      session_id: id("One of the student's own sessions that waits for an answer."),
      answer: z.enum(["confirmed", "disputed"]).describe("confirmed: it happened as logged. disputed: something is wrong."),
      note: z
        .string()
        .trim()
        .max(1000)
        .optional()
        .describe("What was wrong, needed when disputed. Optional when confirmed."),
      rating: z.number().int().min(1).max(5).optional().describe("How it went, 1 to 5 stars. Only with confirmed."),
    })
    .strict(),
  available: ({ facts }) => facts.isStudent,
  run: async ({ user }, { session_id, answer, note, rating }) => {
    const session = await sessionFor(await readerFor(user), session_id);
    if (!session) return refused(NOT_FOUND, "session_id");
    if (answer === "disputed" && rating !== undefined) return refused("A disputed session isn't rated. Leave it out.", "rating");
    if (session.can.answer && !session.needsAnswer) {
      return refused(
        session.answer
          ? `This session was already answered: ${lower(session.answer)}. To change that, the student writes to their mentor or their program's admins.`
          : `Freshlog doesn't ask about this session: only about one charged to the plan, for ${CONFIRM_WINDOW_DAYS} days.`,
        "session_id"
      );
    }
    return fromActionState(
      await answerSession(
        null,
        answerForm(session.id, { answer: answer === "disputed" ? "DISPUTED" : "CONFIRMED", note, rating })
      )
    );
  },
});

const listMyMeetings = defineTool({
  name: "list_my_meetings",
  title: "List my meetings",
  description:
    "A student's own Meetings page: practice interviews coming up, then their logged sessions and past practice interviews as one history, latest first. Practice interviews take no time from the plan. needs_answer marks a session to confirm or dispute with answer_session. Times are Tashkent's. Meetings booked on a mentor's calendar aren't here.",
  group: "sessions",
  keywords: "past upcoming sessions history",
  kind: "read",
  input: z.object({ ...paging(50, 20) }).strict(),
  available: ({ facts }) => facts.isStudent,
  run: async ({ user }, { limit, offset }) => {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, telegramUsername: true },
    });
    // The page sends an unfinished account to set itself up first.
    if (!profile || !user.name?.trim() || !profile.telegramUsername) {
      return { ...link("/onboarding", "Their account isn't set up yet. They finish it here first."), isError: true };
    }
    const now = new Date();
    const [{ interviews, held, needsAnswer, log }, templateName] = await Promise.all([
      studentMeetings(user.id, profile.id, now),
      templateNames(),
    ]);
    const sessions = new Map(held.map((s) => [s.id, s]));
    const { items, ...rest } = pageOf(log, { limit, offset });
    return data({
      today: programToday(now),
      coming_up: interviews.map((i) => ({
        interview_id: i.id,
        day: toDateInputValue(i.slot.startsAt),
        time: wallTime(i.slot.startsAt),
        minutes: i.slot.minutes,
        template: templateName(i.template),
        with: (i.hostId === user.id ? i.guest : i.host).name,
      })),
      past: items.map((item) => {
        if (item.kind === "interview") {
          const { interview } = item;
          return {
            type: "practice_interview",
            interview_id: interview.id,
            day: toDateInputValue(interview.startsAt),
            time: wallTime(interview.startsAt),
            minutes: interview.minutes,
            template: templateName(interview.template),
            with: interview.partner.name,
            state: interview.phase,
          };
        }
        const { session } = item;
        const { program, mentor } = sessions.get(session.id)!;
        return {
          type: "session",
          session_id: session.id,
          day: toDateInputValue(session.date),
          minutes: session.minutes,
          attendance: lower(attendanceOf(session)),
          kind: lower(timeKindOf(session)),
          state: lower(session.status),
          mentor: mentor.name ?? mentor.email,
          program: program.name,
          plan_item: session.task?.purpose,
          my_answer: session.studentAnswer ? lower(session.studentAnswer) : undefined,
          my_note: session.studentNote ?? undefined,
          my_rating: session.studentRating ?? undefined,
          needs_answer: needsAnswer.has(session.id) || undefined,
        };
      }),
      ...rest,
    });
  },
});

export const sessions: AnyTool[] = [
  listSessions,
  getSession,
  listMyMeetings,
  listLogMentors,
  getLogOptions,
  logASession,
  editASession,
  voidASession,
  restoreASession,
  deleteASession,
  answerASession,
];
