import * as z from "zod";

import { dismissStatus, restoreStatus } from "@/lib/actions/dismissals";
import { markChangelogSeen } from "@/lib/actions/changelog";
import { adminHomeFor, schoolOf } from "@/lib/api/v1/admin";
import { changelogFor } from "@/lib/api/v1/changelog-view";
import { mayDismiss } from "@/lib/api/v1/dismissals";
import { mentorHomeFor } from "@/lib/api/v1/mentor-home";
import { readerFor } from "@/lib/api/v1/sessions";
import { studentHomeFor } from "@/lib/api/v1/student-home";
import { toTodoRows } from "@/lib/api/v1/todo";
import { attentionFor, staffAttention } from "@/lib/attention";
import type { SearchPerson } from "@/lib/command-search";
import { SEARCH_LIMIT, SEARCH_MAX_LENGTH } from "@/lib/command-search";
import { USER_STATUS } from "@/lib/constants";
import { googleConfigured } from "@/lib/google";
import type { ToolContext } from "@/lib/mcp/context";
import { data, defineTool, done, formOf, id, NOT_FOUND, pageOf, paging, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { caseloadItem, grantItem, ownSessionItem, planItem, programItem, taskItem, toDoItem } from "@/lib/mcp/tools/home/rows";
import { prisma } from "@/lib/prisma";
import { instituteHome } from "@/lib/screens/institute-home";
import { CASELOAD_SORTS } from "@/lib/screens/mentor-home";
import { searchFor } from "@/lib/search";
import { spaceOf } from "@/lib/space";
import type { Status } from "@/lib/status";

/** The homes: what is waiting, for staff, mentors and students. And what is new, and finding a person. */

const getAdminHome = defineTool({
  name: "get_admin_home",
  title: "Admin home",
  description:
    "The programs the signed-in person is staff of, each with its students, mentors and mentoring minutes (minutes_left is negative where it is overdrawn), and to_do: up to 20 things that need them, worst first. Staff of a single institute also get its levels.",
  group: "home",
  kind: "read",
  input: z.object({ ...paging(100, 50) }).strict(),
  available: ({ facts }) => facts.isStaff(),
  run: async ({ user }, page) => {
    const reader = await readerFor(user);
    const home = await adminHomeFor(reader);
    if (home.unscoped) return data({ programs: [], to_do: [], why_empty: `${home.unscoped.label}. ${home.unscoped.explanation}` });
    // The admin's frame, whichever side they last switched to: this is the admin home.
    const space = await spaceOf(user, "admin");
    const institute = space.kind === "institute" ? await instituteHome(space.programId, (await schoolOf(reader)).students) : null;
    const { items, total, next_offset } = pageOf(home.programs, page);
    return data({
      today: home.today,
      students: home.summary.students,
      students_pending_approval: home.summary.pending,
      students_with_time_expiring: home.summary.expiring,
      minutes_left: home.summary.remaining,
      programs: items.map(programItem),
      programs_total: total,
      next_offset,
      ...(institute
        ? {
            // `null` is visitors, and whoever joined before there were levels. Without them the rows would not add up.
            levels: [...institute.levels, ...(institute.split.has(null) ? [null] : [])].map((level) => {
              const totals = institute.split.get(level?.id ?? null);
              const own = level && level.standardMinutes !== null ? level : institute.programStandard;
              return {
                level_id: level?.id ?? null,
                name: level?.name ?? "No level",
                standard_grant_minutes: level ? own.standardMinutes : null,
                standard_grant_days: level ? own.standardDays : null,
                students: totals?.students ?? 0,
                minutes_left: totals?.remaining ?? 0,
              };
            }),
          }
        : {}),
      to_do: home.todo.map(toDoItem),
      to_do_not_shown: home.todoSpilled,
    });
  },
});

const NAME_FIRST = "Finish signing up first: give your full name with complete_onboarding or in Settings.";

const getMentorHome = defineTool({
  name: "get_mentor_home",
  title: "Mentor home",
  description:
    "The signed-in mentor's students, one row for each student and program, with the minutes left with this mentor (negative when overdrawn) and the use-by day; time_to_claim, students whose time any mentor of the program may take; and to_do, what needs them. limit and offset page both lists. Whoever needs them first comes first.",
  group: "home",
  kind: "read",
  input: z
    .object({
      program_id: id("Only this program, one of programs in the answer.").optional(),
      level_id: id("Only this level, one of levels in the answer.").optional(),
      sort: z.enum(CASELOAD_SORTS).optional().describe("Order by this instead. deadline is the use-by day, seen the last session."),
      direction: z.enum(["asc", "desc"]).default("asc").describe("Which way sort runs."),
      ...paging(40, 20),
    })
    .strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user }, { program_id, level_id, sort, direction, ...page }) => {
    if (!user.name?.trim()) return refused(NAME_FIRST);
    const home = await mentorHomeFor(user, { program: program_id, level: level_id, sort, dir: sort && direction });
    // The page shows everybody when it doesn't know the tab. An answer to a narrower question must not be a wider list.
    if (program_id && home.view.program !== program_id) return refused(NOT_FOUND, "program_id");
    if (level_id && home.view.level !== level_id) return refused(NOT_FOUND, "level_id");
    const [students, claim] = [pageOf(home.students, page), pageOf(home.claim, page)];
    return data({
      minutes_left: home.summary.remaining,
      minutes_completed: home.summary.completed,
      students_with_time_expiring: home.summary.expiring,
      sessions_disputed: home.summary.disputed,
      programs: home.tabs.programs.map(({ id, name }) => ({ id, name })),
      levels: home.tabs.levels.map(({ id, name }) => ({ id, name })),
      students: students.items.map(caseloadItem),
      students_total: students.total,
      time_to_claim: claim.items.map(caseloadItem),
      time_to_claim_total: claim.total,
      next_offset: students.next_offset ?? claim.next_offset,
      to_do: home.todo.map(toDoItem),
      to_do_not_shown: home.todoSpilled,
    });
  },
});

const listCallsToConfirm = defineTool({
  name: "list_calls_to_confirm",
  title: "List Google Meet calls to confirm",
  description:
    "The Google Meet calls of the last 14 days the signed-in mentor hosted that Freshlog could not log by itself, latest first. Nothing is charged until the mentor confirms one, by logging it with log_session and the values here, or at url. For a call that was no session, hide the row with set_to_do_hidden, type MEETING_TO_LOG and the call_id.",
  group: "home",
  kind: "read",
  input: z.object({ ...paging(50, 20) }).strict(),
  // Without Google set up there are no calls to list, for anybody.
  available: ({ facts }) => facts.isMentor && googleConfigured(),
  run: async ({ user }, page) => {
    const rows = await toTodoRows((await attentionFor(user, "mentor")).toConfirm ?? []);
    const { items, total, next_offset } = pageOf(rows, page);
    return data({
      calls: items.map((row) => ({
        call_id: row.subject?.id ?? null,
        student: row.subject?.name ?? null,
        student_id: row.log?.studentProfileId ?? null,
        program: row.program && { id: row.program.id, name: row.program.name },
        day: row.log?.day ?? null,
        minutes: row.log?.minutes ?? null,
        attendance: row.log?.attendance ?? null,
        url: row.href && siteUrl(row.href),
      })),
      total,
      next_offset,
    });
  },
});

const getStudentHome = defineTool({
  name: "get_student_home",
  title: "Student home",
  description:
    "The signed-in student's own hours: minutes given, used and left, whose time each part is, its use-by day, and how to book: booking_url opens the mentor's own calendar, where the student books in a browser; without one, mentor_email. Also what to check, sessions waiting for their answer, the latest three meetings, and their open tasks and agenda, or with finished true the finished ones.",
  group: "home",
  kind: "read",
  input: z
    .object({
      finished: z.boolean().default(false).describe("true lists the finished tasks and agenda items instead of the open ones."),
      ...paging(50, 20),
    })
    .strict(),
  available: ({ facts }) => facts.isStudent,
  run: async ({ user }, { finished, ...page }) => {
    const home = await studentHomeFor(user);
    if (!home || home === "onboarding") return refused("Finish signing up first, with complete_onboarding or on the website.");
    const mentorIds = home.grants.flatMap((grant) => (grant.mentor ? [grant.mentor.id] : []));
    const left = new Set(
      (await prisma.user.findMany({ where: { id: { in: mentorIds }, status: USER_STATUS.ARCHIVED }, select: { id: true } })).map((m) => m.id)
    );
    // Both lists turn their pages together, as in get_mentor_home. The other half is counted, so it is known to be there.
    const [openTasks, doneTasks] = [home.tasks.filter((task) => !task.done), home.tasks.filter((task) => task.done)];
    const [openPlan, donePlan] = [home.plan.filter((item) => item.progress !== "DONE"), home.plan.filter((item) => item.progress === "DONE")];
    const [tasks, agenda] = [pageOf(finished ? doneTasks : openTasks, page), pageOf(finished ? donePlan : openPlan, page)];
    return data({
      today: home.today,
      minutes: {
        given: home.hours.allotted,
        completed: home.hours.completed,
        missed: home.hours.missed,
        left: home.hours.remaining,
        expired: home.hours.forfeited,
        extra_on_top: home.hours.extra,
      },
      next_to_expire: home.expiring && { minutes: home.expiring.minutes, use_by: home.expiring.day, days_left: home.expiring.daysLeft },
      time: home.grants.map((grant) => grantItem(grant, left)),
      to_check: home.todo.map(toDoItem),
      sessions_waiting_for_your_answer: home.toConfirm,
      [finished ? "finished_tasks" : "open_tasks"]: tasks.items.map(taskItem),
      open_tasks_total: openTasks.length,
      tasks_done: doneTasks.length,
      [finished ? "finished_agenda" : "agenda"]: agenda.items.map(planItem),
      agenda_total: openPlan.length,
      agenda_done: donePlan.length,
      next_offset: tasks.next_offset ?? agenda.next_offset,
      meetings_held: home.meetings.count,
      latest_meetings: home.meetings.latest.map((meeting) =>
        meeting.kind === "session"
          ? ownSessionItem(meeting.session)
          : {
              kind: "practice_interview",
              interview_id: meeting.id,
              interview: meeting.template,
              day: meeting.when.day,
              time: meeting.when.time,
              minutes: meeting.when.minutes,
              partner: meeting.partner.name,
              phase: meeting.phase,
            }
      ),
    });
  },
});

/** The row as one of this person's lists shows it now, or null. The student's own list can hide nothing, so it is not asked. */
async function listedRow({ user, facts }: ToolContext, type: string, subjectId: string): Promise<Status | null> {
  const lists = await Promise.all([
    facts.isMentor ? attentionFor(user, "mentor") : null,
    (await facts.isStaff()) ? staffAttention(user) : null,
  ]);
  const rows = lists.flatMap((list) => (list ? [...list.statuses, ...(list.toConfirm ?? [])] : []));
  return rows.find((row) => row.type === type && (row.subject?.id ?? "") === subjectId) ?? null;
}

const setToDoHidden = defineTool({
  name: "set_to_do_hidden",
  title: "Hide a to-do row, or show it again",
  description:
    "Hides one row of the signed-in person's own to_do, for good, or puts a hidden one back. It only stops the reminder: what the row is about does not change, and everybody else still sees it. No list of hidden rows exists, so keep the type and subject_id to undo it.",
  group: "home",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      type: z.string().trim().min(1).max(60).describe("The row's type, from get_mentor_home, get_admin_home or list_calls_to_confirm."),
      subject_id: id("The row's subject.id. Leave out when it has no subject.").optional(),
      hidden: z.boolean().describe("true hides the row, false shows it again."),
    })
    .strict(),
  available: ({ user }) => mayDismiss(user),
  run: async (ctx, { type, subject_id, hidden }) => {
    const subjectId = subject_id ?? "";
    const already = await prisma.statusDismissal.findUnique({
      where: { userId_type_subjectId: { userId: ctx.user.id, type, subjectId } },
      select: { type: true },
    });
    if (!hidden) {
      if (!already) return refused("You haven't hidden a row with that type and subject.");
      await restoreStatus(formOf({ type, subjectId }));
      return done("Shown again, as long as what it says is still true.", { type, subject_id: subject_id ?? null, hidden });
    }
    if (!already) {
      const row = await listedRow(ctx, type, subjectId);
      if (!row) return refused("There's no such row on your list now. Read the home again for its rows.");
      if (row.count != null && !row.subject) {
        return refused("That row stands for several people, and hiding it would hide none of them. Open its url and deal with them there.");
      }
      await dismissStatus(formOf({ type, subjectId }));
    }
    return done("Hidden from your list.", { type, subject_id: subject_id ?? null, hidden });
  },
});

const person = (hit: SearchPerson) => ({ user_id: hit.userId, name: hit.name ?? hit.email, email: hit.email, programs: hit.programs });

const searchPeople = defineTool({
  name: "search_people",
  title: "Find a student or a mentor",
  description: `Finds people by part of a name or an email, and gives the ids other tools take: student_id for a student, mentor_id for a mentor. Staff find the students and mentors of their programs; a mentor finds the students they can work with. The best ${SEARCH_LIMIT} of each: for more, type more of the name.`,
  group: "home",
  keywords: "find look up person",
  kind: "read",
  input: z.object({ query: z.string().trim().min(1).max(SEARCH_MAX_LENGTH).describe("Part of a name or an email.") }).strict(),
  available: async ({ facts }) => facts.isMentor || (await facts.isStaff()),
  run: async ({ user, facts }, { query }) => {
    // A mentor no program has taken on finds nobody. Staff sign-ups keep that same status after they are
    // given access to a program, so for them the access counts and not the status.
    const found = user.status === USER_STATUS.ACTIVE || (await facts.isStaff()) ? await searchFor(user, query) : null;
    if (!found) return data({ students: [], mentors: [] }, "You are in no program yet, so there is nobody to find.");
    return data({
      students: found.students.map((hit) => ({ student_id: hit.id, ...person(hit), url: siteUrl(`/students/${hit.id}`) })),
      mentors: found.mentors.map((hit) => ({ mentor_id: hit.id, ...person(hit), url: siteUrl(`/mentors/${hit.id}`) })),
    });
  },
});

const getChangelog = defineTool({
  name: "get_changelog",
  title: "What's new on Freshlog",
  description:
    "What was added to Freshlog and fixed in it, by day, latest first. unseen marks a day with something the signed-in person hasn't read. Reading it here does not mark it read.",
  group: "home",
  kind: "read",
  input: z.object({ ...paging(10, 5) }).strict(),
  available: () => true,
  run: async ({ user, facts }, page) => {
    const { week, days } = await changelogFor(user);
    const { items, total, next_offset } = pageOf(days, page);
    return data({
      past_seven_days: { added: week.added, ...(facts.isStudent ? {} : { fixed: week.fixed }) },
      days: items.map(({ day, unseen, new: added, fixed }) => ({ day, unseen, added, fixed })),
      days_total: total,
      next_offset,
      url: siteUrl("/changelog"),
    });
  },
});

const markSeen = defineTool({
  name: "mark_changelog_seen",
  title: "Mark what's new as read",
  description: "Marks everything in get_changelog read for the signed-in person, which clears the dot beside What's new. It can't be undone. Nobody is told.",
  group: "home",
  kind: "write",
  idempotent: true,
  input: z.object({}).strict(),
  available: () => true,
  run: async () => {
    await markChangelogSeen();
    return done("Marked read.");
  },
});

export const home: AnyTool[] = [
  getAdminHome,
  getMentorHome,
  listCallsToConfirm,
  getStudentHome,
  setToDoHidden,
  searchPeople,
  getChangelog,
  markSeen,
];
