import * as z from "zod";

import { PAGE_SIZE } from "@/components/ui/pagination";
import { managedStudent, studentRecordFor } from "@/lib/api/v1/admin-student";
import { grantOptionsFor } from "@/lib/api/v1/grants";
import { readerFor } from "@/lib/api/v1/sessions";
import { studentInterviewsFor } from "@/lib/api/v1/student-interviews";
import { studentWorkFor } from "@/lib/api/v1/student-work";
import type { ApiPlanItem, ApiTask, StudentInterviewRow } from "@/lib/api/v1/types";
import { scopeIsEmpty, scopeProgramFilter } from "@/lib/authz";
import { STUDENT_CHANGE_GROUPS, USER_STATUS, type StudentChangeGroup } from "@/lib/constants";
import { sortEnrollments } from "@/lib/enrollments";
import type { SearchParams } from "@/lib/filters";
import { toDateInputValue } from "@/lib/format";
import { data, defineTool, id, NOT_FOUND, paging, pageOf, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { people } from "@/lib/mcp/tools/students/people";
import {
  changesPrograms,
  exchangeRow,
  nameOf,
  readsPrograms,
  readsProgramsOrMentors,
  studentToChange,
} from "@/lib/mcp/tools/students/record";
import { prisma } from "@/lib/prisma";
import { profileFrom } from "@/lib/profile";
import { peopleFromText } from "@/lib/roster-import";
import { studentChangeLog } from "@/lib/screens/student-changes";
import { SORTS, studentsRoster } from "@/lib/screens/students";

/** Students: the roster, one student's record, and joining, moving and leaving programs. */

const STATUS = { pending: "pending", not_signed_in: "not-signed-in", archived: "archived" } as const;

const page = z.number().int().min(1).max(10_000).default(1).describe("Which page, from 1.");
const studentId = id("The student, from list_students or search_people.");

const listStudents = defineTool({
  name: "list_students",
  title: "List students",
  description:
    "The roster: 25 students a page, with their programs, minutes used and left, the soonest use-by date, last session and contacts. Staff see the students of programs they read, with the hours of those programs only; a mentor sees everyone in the programs they work in. For more, ask again with page set to next_page.",
  group: "students",
  keywords: "overdrawn expiring roster",
  kind: "read",
  input: z
    .object({
      search: z.string().trim().max(100).optional().describe("Part of a name or an email."),
      program_id: id("Only students in this program; programs in the answer lists them.").optional(),
      level_id: id("Only this level.").optional(),
      cohort_id: id("Only this cohort.").optional(),
      mentor_id: id('Only students this mentor works with, or whose shared time (an hour bank, or time given to nobody yet) they could use: only_shared_time marks the second kind. "me" is the signed-in person.').optional(),
      status: z
        .enum(Object.keys(STATUS) as [keyof typeof STATUS, ...(keyof typeof STATUS)[]])
        .optional()
        .describe("pending: waiting for approval. archived: those who left, for staff. Leave out for current students."),
      time: z
        .enum(["none", "expiring", "expired"])
        .optional()
        .describe("none: no hours granted. expiring: unused hours close to their use-by date. expired: hours lost unused."),
      sort: z.enum(SORTS as [(typeof SORTS)[number], ...(typeof SORTS)[number][]]).optional().describe("student is by name, the usual order. deadline is the soonest use-by date, seen the last session, total the minutes granted."),
      direction: z.enum(["asc", "desc"]).default("asc").describe("desc: from Z, or the largest or latest first."),
      page,
    })
    .strict(),
  available: readsProgramsOrMentors,
  run: async (ctx, { search, program_id, level_id, cohort_id, mentor_id, status, time, sort, direction, page }) => {
    if (!(await readsProgramsOrMentors(ctx))) return refused(NOT_FOUND);
    const { user, facts } = ctx;
    // The page's own words, in the page's own address.
    const params: SearchParams = {
      q: search,
      program: program_id,
      level: level_id,
      cohort: cohort_id,
      mentor: mentor_id,
      status: status && STATUS[status],
      time,
      sort: sort ?? "student",
      dir: direction,
      page: String(page),
    };
    const scope = await facts.adminScope();
    // Staff see one program's side of a student who is in two, so what they
    // narrow by has to be on that side too: the level, the cohort, and what
    // the mentor does with the student.
    const inTheirs = scope === "ALL" ? {} : { programId: { in: [...scope] } };
    if (!scopeIsEmpty(scope)) {
      if (level_id && !(await prisma.programLevel.count({ where: { id: level_id, ...inTheirs } }))) return refused(NOT_FOUND, "level_id");
      if (cohort_id && !(await prisma.cohort.count({ where: { id: cohort_id, ...inTheirs } }))) return refused(NOT_FOUND, "cohort_id");
    }
    const works = { some: { mentorId: mentor_id, ...inTheirs } };
    const { programs, students, shown } = await studentsRoster(
      user,
      scope,
      params,
      // Their own work they may ask about wherever it is.
      scope === "ALL" || scopeIsEmpty(scope) || !mentor_id || mentor_id === "me" || mentor_id === user.id
        ? undefined
        : {
            OR: [
              { hourAllocations: works },
              { sessions: works },
              { assignments: works },
              // Time nobody holds yet, which the roster counts with every mentor's.
              { hourAllocations: { some: { mentorId: null, ...inTheirs } } },
            ],
          }
    );
    // An id outside the scope matches nobody, which would read as an empty program.
    if (program_id && !programs.some((p) => p.id === program_id)) return refused(NOT_FOUND, "program_id");
    // The roster counts time nobody holds with every mentor's. Unsaid, that reads
    // as "their student", and somebody archiving a mentor stops to rehome them.
    const whose = mentor_id === "me" ? user.id : mentor_id;
    const own = { some: { mentorId: whose, ...(whose === user.id || scopeIsEmpty(scope) ? {} : inTheirs) } };
    const theirs = whose
      ? new Set(
          (
            await prisma.studentProfile.findMany({
              where: { id: { in: students.map((s) => s.id) }, OR: [{ hourAllocations: own }, { sessions: own }, { assignments: own }] },
              select: { id: true },
            })
          ).map((s) => s.id)
        )
      : null;
    return data({
      students: students.map((s) => ({
        student_id: s.id,
        ...(theirs ? { only_shared_time: !theirs.has(s.id) } : {}),
        name: nameOf(s.user),
        email: s.user.email,
        telegram: s.telegramUsername,
        folder_url: s.folderUrl,
        status: s.user.status,
        programs: sortEnrollments(s.enrollments).map((e) => ({
          id: e.program.id,
          name: e.program.name,
          level: e.level?.name ?? null,
          cohort: e.cohort?.name ?? null,
          on_exchange: e.exchangeId !== null,
        })),
        minutes_completed: s.completedMinutes,
        minutes_missed: s.missedMinutes,
        minutes_remaining: s.remainingMinutes,
        minutes_expired_unused: s.forfeitedMinutes,
        next_to_expire: s.expiring && { minutes: s.expiring.minutes, use_by: toDateInputValue(s.expiring.date) },
        first_signed_in: s.user.firstSignInAt && toDateInputValue(s.user.firstSignInAt),
        last_session: s.lastSessionAt && toDateInputValue(s.lastSessionAt),
        // A student in no program has no page to open.
        url: s.enrollments.length > 0 ? siteUrl(`/students/${s.id}`) : null,
      })),
      total: shown,
      next_page: page * PAGE_SIZE < shown ? page + 1 : null,
      programs: programs.map((p) => ({ id: p.id, name: p.name })),
    });
  },
});

const getStudent = defineTool({
  name: "get_student",
  title: "Open a student's record",
  description:
    "One student: contacts, programs with their enrollment ids, hours in all and by mentor (minutes), exchanges, and what the signed-in person may do. Staff see only the programs they read; what was paid is shown to staff alone. For tasks and the plan use get_student_work, for past changes get_student_change_log.",
  group: "students",
  kind: "read",
  input: z.object({ student_id: studentId }).strict(),
  available: readsProgramsOrMentors,
  run: async ({ user }, { student_id }) => {
    const reader = await readerFor(user);
    const mentorLens = (await profileFrom(user, user.profile)) === "mentor";
    const r = await studentRecordFor(reader, student_id, { mentors: true, mentorLens });
    if (!r) return refused(NOT_FOUND, "student_id");
    const { status } = await prisma.user.findUniqueOrThrow({ where: { id: r.student.userId }, select: { status: true } });
    const archived = status === USER_STATUS.ARCHIVED;
    const enrollmentOf = new Map(r.manage?.enrollments.map((e) => [e.program.id, e]));
    return data({
      student_id: r.student.id,
      user_id: r.student.userId,
      name: r.student.name,
      email: r.student.email,
      telegram: r.student.telegram,
      folder_url: r.student.folderUrl,
      registered: r.student.registered,
      approved: r.approved,
      archived,
      seen_as: r.lens,
      programs: r.programs.map((p) => ({
        id: p.id,
        name: p.name,
        level: p.level,
        cohort: p.cohort,
        on_exchange: p.visit,
        ...(r.manage ? { enrollment_id: enrollmentOf.get(p.id)?.id ?? null } : {}),
      })),
      hours: {
        minutes_granted: r.hours.allotted,
        minutes_completed: r.hours.completed,
        minutes_missed: r.hours.missed,
        minutes_remaining: r.hours.remaining,
        minutes_expired_unused: r.hours.forfeited,
        next_to_expire: r.hours.expiring && { minutes: r.hours.expiring.minutes, use_by: r.hours.expiring.day, days_left: r.hours.expiring.daysLeft },
        ...(r.paid === null ? {} : { amount_paid_usd: r.paid }),
      },
      hours_by_mentor: r.grants.map((g) => ({
        program: { id: g.program.id, name: g.program.name },
        held_by: g.bank ? "hour_bank" : g.mentor ? "mentor" : "unassigned",
        mentor: g.mentor && { id: g.mentor.id, name: g.mentor.name },
        minutes_granted: g.allocated,
        minutes_planned: g.assigned,
        minutes_completed: g.completed,
        minutes_missed: g.missed,
        minutes_remaining: g.remaining,
        minutes_expired_unused: g.forfeited,
        use_by: g.deadline,
        expired: g.expired,
        ...(g.amountPaid === null ? {} : { amount_paid_usd: g.amountPaid }),
        can: { correct: g.can.edit && !archived, transfer: g.can.transfer, remove: g.can.remove },
      })),
      ...(r.byProgram.length > 0
        ? {
            hours_by_program: r.byProgram.map((line) => ({
              program_id: line.program.id,
              name: line.name,
              minutes_granted: line.allotted,
              minutes_completed: line.completed,
              minutes_remaining: line.remaining,
            })),
          }
        : {}),
      exchanges: r.exchanges.map(exchangeRow),
      headline: r.headline && [r.headline.figure, r.headline.rest].filter(Boolean).join(", "),
      can: {
        log_a_session: r.log.can && !archived,
        about_logging: r.log.reason,
        approve_or_reject: r.can.approve,
        grant_hours: r.can.allocate && !archived,
        rename: r.can.rename,
        change_details_and_programs: r.manage !== null,
        delete: r.manage !== null && !r.manage.hasSessions,
        send_on_exchange: r.lend && {
          from: r.lend.from.map((p) => ({ id: p.id, name: p.label })),
          to: r.lend.to.map((p) => ({ id: p.id, name: p.name })),
        },
      },
      url: siteUrl(`/students/${r.student.id}`),
    });
  },
});

const taskRow = (t: ApiTask) => ({
  id: t.id,
  title: t.title,
  note: t.note,
  program: t.program.name,
  set_by: { id: t.mentor.id, name: t.mentor.name },
  due: t.due,
  overdue: t.overdue,
  percent: t.percent,
  done: t.done,
  can: { set_progress: t.can.progress, edit: t.can.edit, delete: t.can.delete },
});

const planRow = (p: ApiPlanItem) => ({
  id: p.id,
  purpose: p.purpose,
  note: p.note,
  program: { id: p.program.id, name: p.program.name },
  mentor: p.mentor && { id: p.mentor.id, name: p.mentor.name },
  minutes_planned: p.minuteLimit,
  minutes_logged: p.loggedMinutes,
  due: p.due,
  due_note: p.dueNote,
  progress: p.progress,
  progress_set_by_hand: p.pinned,
  overdue: p.overdue,
  flags: p.flags.map((f) => f.label),
  can: { set_progress: p.can.progress, edit: p.can.edit, delete: p.can.delete },
});

const getStudentWork = defineTool({
  name: "get_student_work",
  title: "See a student's tasks and plan",
  description:
    "A student's tasks (work a mentor set them, with a due day) and plan items (minutes budgeted for a purpose, which sessions are logged against), open ones first, with their ids. Staff see the programs they read; a mentor who works with the student sees all of it. It lists the first 60 of each, as the student's page does.",
  group: "students",
  kind: "read",
  input: z
    .object({
      student_id: studentId,
      only: z.enum(["tasks", "plan_items"]).optional().describe("One of the two lists. Leave out for both."),
      ...paging(30, 30),
    })
    .strict(),
  available: readsProgramsOrMentors,
  run: async ({ user }, { student_id, only, limit, offset }) => {
    const work = await studentWorkFor(await readerFor(user), student_id);
    if (!work) return refused(NOT_FOUND, "student_id");
    const [tasks, plan] = [pageOf(work.tasks, { limit, offset }), pageOf(work.plan, { limit, offset })];
    return data({
      student: { id: work.student.id, name: work.student.name },
      ...(only === "plan_items" ? {} : { tasks: { items: tasks.items.map(taskRow), total: work.taskCount, next_offset: tasks.next_offset } }),
      ...(only === "tasks" ? {} : { plan_items: { items: plan.items.map(planRow), total: work.planCount, next_offset: plan.next_offset } }),
      may_set_tasks_in: work.canSetTaskIn.map((p) => ({ id: p.id, name: p.name })),
      url: siteUrl(`/students/${work.student.id}`),
    });
  },
});

const CHANGES_PER_PAGE = 50;
const GROUPS = Object.keys(STUDENT_CHANGE_GROUPS) as [StudentChangeGroup, ...StudentChangeGroup[]];

const getStudentChangeLog = defineTool({
  name: "get_student_change_log",
  title: "See what was changed about a student",
  description:
    "Everything changed about one student, and by whom, latest first, 50 a page: hours (before and after, in minutes), payments, use-by dates, programs and account details. Staff only, and only their own programs' changes. Hours go back to the start; the rest is recorded from 9 December 2026.",
  group: "students",
  kind: "read",
  input: z
    .object({
      student_id: studentId,
      about: z.enum(GROUPS).optional().describe("time: hours and payments. deadlines: use-by and due dates. Leave out for all."),
      page,
    })
    .strict(),
  available: readsPrograms,
  run: async ({ user, facts }, { student_id, about, page }) => {
    // `studentChangeLog` asks nobody's permission: its page does.
    const found = await managedStudent(await readerFor(user), student_id);
    if (!found) return refused(NOT_FOUND, "student_id");
    const { entries, total } = await studentChangeLog(found.profile.id, scopeProgramFilter(await facts.adminScope()), {
      group: about,
      page,
      pageSize: CHANGES_PER_PAGE,
    });
    return data({
      student: { id: found.profile.id, name: nameOf(found.profile.user) },
      changes: entries.map((e) => ({
        at: e.at,
        what: e.kind,
        by: e.by && nameOf(e.by),
        program: e.program?.name ?? null,
        held_by: e.mentor ? nameOf(e.mentor) : e.kind === "HOURS" ? (e.bank ? "the hour bank" : "unassigned time") : null,
        subject: e.subject,
        before: e.from,
        after: e.to,
      })),
      total,
      next_page: page * CHANGES_PER_PAGE < total ? page + 1 : null,
    });
  },
});

const interviewSummary = (i: StudentInterviewRow) => ({
  id: i.id,
  template: i.template.name,
  day: i.when.day,
  time: i.when.time,
  minutes: i.when.minutes,
  partner: i.partner.name,
  phase: i.phase,
  completed_on: i.completedOn,
});

const listStudentInterviews = defineTool({
  name: "list_student_interviews",
  title: "See a student's practice interviews",
  description:
    "A student's practice interviews, latest first. Give interview_id to read one in full: their answers, their notes, and the feedback they sent and received. Only for a mentor who has held time with this student or met them; running their program is not enough.",
  group: "students",
  kind: "read",
  input: z
    .object({
      student_id: studentId,
      interview_id: id("One interview from this list, to read in full.").optional(),
      ...paging(100, 50),
    })
    .strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user }, { student_id, interview_id, limit, offset }) => {
    const found = await studentInterviewsFor(user, student_id);
    if (!found) return refused(NOT_FOUND, "student_id");
    const student = { id: found.student.id, name: found.student.name };
    if (interview_id === undefined) {
      const { items, total, next_offset } = pageOf(found.interviews, { limit, offset });
      return data({ student, interviews: items.map(interviewSummary), total, next_offset });
    }
    const one = found.interviews.find((i) => i.id === interview_id);
    if (!one) return refused(NOT_FOUND, "interview_id");
    const feedback = (f: StudentInterviewRow["given"]) => f && { summary: f.summary, went_well: f.wentWell, to_improve: f.toImprove };
    return data({
      student,
      interview: {
        ...interviewSummary(one),
        answers: one.answers.map((a) => ({ question: a.question, answer: a.text })),
        student_notes: one.notes,
        feedback_sent: feedback(one.given),
        feedback_received: feedback(one.received),
      },
    });
  },
});

const getGrantOptions = defineTool({
  name: "get_grant_options",
  title: "See how hours may be granted",
  description:
    "Read this before giving a student hours: their programs you may grant in, what each one asks for (what was paid, whether past hours count towards a new hour bank), what is left in an hour bank, the usual grant on joining, the mentors you may choose, and the open plan items hours can go to.",
  group: "hours",
  kind: "read",
  input: z
    .object({
      student_id: studentId,
      mentor_search: z.string().trim().max(100).optional().describe("Only mentors whose name has this in it."),
      ...paging(200, 100),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, mentor_search, limit, offset }) => {
    const who = await studentToChange(user, student_id);
    if ("refusal" in who) return who.refusal;
    const options = await grantOptionsFor(who.reader, who.profile);
    const wanted = mentor_search?.toLowerCase();
    const mentors = pageOf(
      wanted ? options.mentors.filter((m) => m.mentor.name.toLowerCase().includes(wanted)) : options.mentors,
      { limit, offset }
    );
    return data({
      student: { id: who.profile.id, name: who.name },
      programs: options.programs.map((p) => ({
        id: p.id,
        name: p.name,
        asks_what_was_paid: p.tracksPayment,
        hour_bank_allowed: p.bankAllowed,
        hour_bank: p.bank && { minutes_left: p.bank.left, use_by: p.bank.deadline },
        asks_about_past_hours: p.askPast,
        usual_grant: p.standard,
      })),
      open_plan_items: options.openPlan.map((item) => ({
        id: item.id,
        program_id: item.programId,
        mentor_id: item.mentorId,
        purpose: item.purpose,
        minutes_logged: item.logged,
        minutes_planned: item.limit,
      })),
      mentors: mentors.items.map((m) => ({ id: m.mentor.id, name: m.mentor.name, program_ids: m.programIds })),
      mentors_total: mentors.total,
      next_offset: mentors.next_offset,
      today: options.today,
    });
  },
});

const parseStudentList = defineTool({
  name: "parse_student_list",
  title: "Read a pasted list of people",
  description:
    "Turns a pasted list (from a spreadsheet, a CSV or an email) into rows of email, first and last name and folder link, for add_students. Saves nothing. Show the person the rows and any gaps before adding them. An Excel file can only be read on the website, at excel_url.",
  group: "students",
  kind: "read",
  input: z
    .object({
      text: z.string().min(1).max(100_000).describe("The list as pasted, one person a line. A header row helps."),
      ...paging(200, 100),
    })
    .strict(),
  available: changesPrograms,
  run: async (_ctx, { text, limit, offset }) => {
    const { items, total, next_offset } = pageOf(peopleFromText(text), { limit, offset });
    if (total === 0) return refused("No people found in that text. Put one per line, with their email address.", "text");
    return data({
      people: items.map((p) => ({ email: p.email, first_name: p.first, last_name: p.last, folder_url: p.folderUrl })),
      total,
      next_offset,
      excel_url: siteUrl("/programs?for=students"),
    });
  },
});

export const students: AnyTool[] = [
  listStudents,
  getStudent,
  getStudentWork,
  getStudentChangeLog,
  listStudentInterviews,
  getGrantOptions,
  parseStudentList,
  ...people,
];
