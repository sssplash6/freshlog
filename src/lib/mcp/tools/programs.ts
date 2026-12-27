import "server-only";

import * as z from "zod";

import { mentorProgramsOf } from "@/app/programs/mentor-programs";
import { programCohorts, programLevels } from "@/app/programs/reads";
import { PAGE_SIZE } from "@/components/ui/pagination";
import { STUDENT_SORTS } from "@/components/students-table";
import { ADMISSIONS_PERIODS } from "@/lib/admissions-math";
import { admissionsCohorts, canSeeAdmissionsPrograms } from "@/lib/admissions-programs";
import { programRows, schoolOf } from "@/lib/api/v1/admin";
import { allocatePickerFor, programDetailFor, programOptionsFor } from "@/lib/api/v1/programs";
import { toRosterRow } from "@/lib/api/v1/roster";
import { readerFor } from "@/lib/api/v1/sessions";
import { apdashPublicUrl } from "@/lib/apdash-client";
import { isArchived } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";
import type { ToolContext } from "@/lib/mcp/context";
import { data, defineTool, id, NOT_FOUND, pageOf, paging, refused, siteUrl, TURNED_AWAY, type AnyTool } from "@/lib/mcp/define";
import { programFor, readsPrograms, runsPrograms } from "@/lib/mcp/tools/programs/gate";
import { programSetup } from "@/lib/mcp/tools/programs/setup";
import { prisma } from "@/lib/prisma";
import { parseCategories } from "@/lib/result-kinds";
import { programRoster } from "@/lib/screens/program";

/** Programs, their levels and cohorts: who is in them, what they hold, and how they are set up. */

const programId = id("The program, from list_programs.");

const listPrograms = defineTool({
  name: "list_programs",
  title: "List programs",
  description:
    "The programs the signed-in person is staff of, by name, each with its students, mentors, levels and hours. Times are in minutes. can_change is false where they may only look. A mentor's own programs are in list_my_mentor_programs.",
  group: "programs",
  kind: "read",
  input: z
    .object({
      status: z.enum(["running", "archived", "all"]).default("running").describe("Which programs: running ones, archived ones, or all."),
      ...paging(100, 50),
    })
    .strict(),
  available: readsPrograms,
  run: async (ctx, { status, limit, offset }) => {
    if (!(await readsPrograms(ctx))) return refused(TURNED_AWAY);
    const reader = await readerFor(ctx.user);
    const rows = programRows(reader, await schoolOf(reader)).filter((row) => status === "all" || row.archived === (status === "archived"));
    const { items, total, next_offset } = pageOf(rows, { limit, offset });
    const levels = await prisma.programLevel.groupBy({
      by: ["programId"],
      where: { programId: { in: items.map((row) => row.program.id) } },
      _count: true,
    });
    return data({
      programs: items.map((row) => ({
        program_id: row.program.id,
        name: row.program.name,
        archived: row.archived,
        can_change: row.can.write,
        students: row.students,
        students_waiting_for_approval: row.pending,
        students_with_time_running_out: row.expiring,
        mentors: row.mentors,
        levels: levels.find((l) => l.programId === row.program.id)?._count ?? 0,
        granted_minutes: row.allotted,
        used_minutes: row.used,
        expired_minutes: row.forfeited,
        remaining_minutes: row.remaining,
      })),
      total,
      next_offset,
    });
  },
});

const listMyMentorPrograms = defineTool({
  name: "list_my_mentor_programs",
  title: "List the programs I mentor in",
  description:
    "The programs the signed-in person mentors in, each with how many students they have there and the minutes completed and remaining with them.",
  group: "programs",
  kind: "read",
  input: z.object({ ...paging(100, 50) }).strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user, facts }, page) => {
    if (!facts.isMentor) return refused(TURNED_AWAY);
    const { items, total, next_offset } = pageOf(await mentorProgramsOf(user.id), page);
    return data({
      programs: items.map((row) => ({
        program_id: row.id,
        name: row.name,
        cohort: row.cohort,
        students: row.students,
        completed_minutes: row.completed,
        remaining_minutes: row.remaining,
      })),
      total,
      next_offset,
    });
  },
});

const listProgramOptions = defineTool({
  name: "list_program_options",
  title: "List programs to place people in",
  description:
    "The running programs the signed-in person administers, with the ids of their levels and cohorts: what a student or a mentor can be placed in. An archived program takes nobody new and is left out.",
  group: "programs",
  kind: "read",
  input: z.object({ ...paging(100, 50) }).strict(),
  available: runsPrograms,
  run: async (ctx, page) => {
    if (!(await runsPrograms(ctx))) return refused(TURNED_AWAY);
    const { items, total, next_offset } = pageOf(await programOptionsFor(await readerFor(ctx.user)), page);
    const cohort = (c: { id: string; name: string }) => ({ cohort_id: c.id, name: c.name });
    return data({
      programs: items.map((p) => ({
        program_id: p.id,
        name: p.name,
        logs_hours_as_classes: p.classHours,
        levels: p.levels.map((l) => ({ level_id: l.id, name: l.name, cohorts: l.cohorts.map(cohort) })),
        cohorts: p.cohorts.map(cohort),
      })),
      total,
      next_offset,
    });
  },
});

const getProgram = defineTool({
  name: "get_program",
  title: "Get a program",
  description:
    "One program: its totals, levels and cohorts, who mentors in it and where, who administers it, open exchanges, and its latest sessions. Times are in minutes. Its settings are there only for its admins. Its students are in list_program_students. pairing_id is what remove_mentor_from_program takes.",
  group: "programs",
  kind: "read",
  input: z
    .object({
      program_id: programId,
      include_assignable_mentors: z
        .boolean()
        .default(false)
        .describe("true adds every mentor who could be assigned to it and isn't yet. Its admins only."),
    })
    .strict(),
  available: readsPrograms,
  run: async (ctx, { program_id, include_assignable_mentors }) => {
    const found = await programFor(ctx, program_id, include_assignable_mentors ? "write" : "read");
    if ("refusal" in found) return found.refusal;
    const { program, writes } = found;
    const [detail, cohortRows] = await Promise.all([
      programDetailFor(await readerFor(ctx.user), program),
      programCohorts(program.id),
    ]);
    const counts = new Map(cohortRows.map((c) => [c.id, c._count]));
    const cohort = (c: { id: string; name: string }) => ({
      cohort_id: c.id,
      name: c.name,
      students: counts.get(c.id)?.enrollments ?? 0,
      mentors: counts.get(c.id)?.mentorAssignments ?? 0,
    });
    return data({
      program_id: program.id,
      name: detail.program.name,
      archived: detail.program.archived,
      can_change: writes,
      url: siteUrl(`/programs/${program.id}`),
      totals: {
        students: detail.totals.students,
        granted_minutes: detail.totals.allotted,
        completed_minutes: detail.totals.completed,
        missed_minutes: detail.totals.missed,
        remaining_minutes: detail.totals.remaining,
        expired_minutes: detail.totals.forfeited,
      },
      levels: detail.levels.map((l) => ({
        level_id: l.id,
        name: l.name,
        students: l.students,
        mentors: l.mentors,
        // What the page says of a level to everybody who opens it: its own, or the program's.
        joining_hours: l.standard ?? detail.program.standard,
        ...(writes ? { has_own_joining_hours: l.standard !== null } : {}),
        cohorts: l.cohorts.map(cohort),
      })),
      cohorts: detail.cohorts.map(cohort),
      mentors: detail.mentors.map((m) => ({
        pairing_id: m.pairingId,
        mentor_id: m.mentor.id,
        name: m.mentor.name,
        teaches: m.scope,
        students_with_time: m.students,
      })),
      staff: detail.admins.map((a) => ({ user_id: a.person.id, name: a.person.name, access: a.level })),
      exchanges: detail.exchanges.map((e) => ({
        exchange_id: e.id,
        student_id: e.student?.id ?? null,
        student: e.student?.name ?? null,
        from: e.from.name,
        to: e.to.name,
        agreed_minutes: e.cap,
        use_by: e.useBy,
        ran_out: e.ranOut,
        granted_minutes: e.allocated,
        still_to_grant_minutes: e.unallocated,
        with: e.holders,
        completed_minutes: e.completed,
        missed_minutes: e.missed,
        remaining_minutes: e.remaining,
        expired_minutes: e.forfeited,
        extra_minutes: e.extra,
        sent_by: e.sentBy,
        note: e.note,
      })),
      latest_sessions: detail.recent.map((s) => ({
        session_id: s.id,
        day: s.day,
        student_id: s.student.id,
        student: s.student.name,
        mentor_id: s.mentor.id,
        mentor: s.mentor.name,
        minutes: s.minutes,
        attendance: s.attendance,
        task: s.task?.purpose ?? null,
      })),
      ...(writes
        ? {
            settings: {
              tracks_payment: detail.program.tracksPayment,
              hour_bank: detail.program.hourBank,
              class_hours: detail.program.classHours,
              tracks_applications: detail.program.tracksAdmissions,
              schedules_classes: detail.program.schedulesClasses,
              joining_hours: detail.program.standard,
              records_results: parseCategories(program.resultCategories),
              students_report_results: parseCategories(program.studentResultCategories),
            },
            cannot_be_deleted_because: detail.can.deleteBlocked,
          }
        : {}),
      ...(ctx.facts.platformAdmin
        ? { shown_as_institute: detail.program.institute !== null, institute_name: program.spaceName }
        : {}),
      ...(include_assignable_mentors
        ? { assignable_mentors: detail.eligibleMentors.map((m) => ({ mentor_id: m.id, name: m.name })) }
        : {}),
    });
  },
});

const listProgramStudents = defineTool({
  name: "list_program_students",
  title: "List a program's students",
  description:
    "The students of one program, 25 at a time, with their hours in that program only and the ids other tools take. Times are in minutes. Archived students are left out unless status asks for them. For more, ask again with page set to next_page.",
  group: "programs",
  kind: "read",
  input: z
    .object({
      program_id: programId,
      search: z.string().trim().max(100).optional().describe("Part of a name or an email."),
      level_id: id("Only this level, from get_program.").optional(),
      cohort_id: id("Only this cohort, from get_program.").optional(),
      status: z
        .enum(["pending", "not-signed-in", "archived"])
        .optional()
        .describe("pending: waiting for approval. not-signed-in: approved, but has never set up their account. archived: has left."),
      time: z
        .enum(["none", "expiring", "expired"])
        .optional()
        .describe("none: no time granted or left. expiring: time runs out soon. expired: time ran out unused."),
      sort: z.enum(STUDENT_SORTS).default("student").describe("What to order by. deadline is when time runs out, seen the last session."),
      direction: z.enum(["asc", "desc"]).default("asc").describe("Which way round."),
      page: z.number().int().min(1).max(10_000).default(1).describe("Which page, from 1."),
    })
    .strict(),
  available: readsPrograms,
  run: async (ctx, { program_id, search, level_id, cohort_id, status, time, sort, direction, page }) => {
    const found = await programFor(ctx, program_id, "read");
    if ("refusal" in found) return found.refusal;
    const now = new Date();
    const [levels, cohorts] = await Promise.all([programLevels(program_id), programCohorts(program_id)]);
    // The page answers either with an empty roster, which reads as a program with nobody in it.
    if (level_id && !levels.some((l) => l.id === level_id)) return refused("That level isn't in this program.", "level_id");
    if (cohort_id && !cohorts.some((c) => c.id === cohort_id)) return refused("That cohort isn't in this program.", "cohort_id");
    const query = { q: search, level: level_id, cohort: cohort_id, status, time, sort, dir: direction, page: String(page) };
    const { students, total, cohortOf } = await programRoster(ctx.user.id, program_id, query, now, { levels, cohorts });
    return data({
      program: found.program.name,
      students: students.map((s) => {
        const row = toRosterRow(s, now);
        return {
          student_id: row.student.id,
          name: row.student.name,
          email: s.user.email,
          telegram: row.telegram,
          folder_url: row.folderUrl,
          cohort: cohortOf?.(s) ?? null,
          approved: row.approved,
          archived: isArchived(s.user),
          account_set_up: row.signedIn,
          on_exchange: row.onExchange,
          first_signed_in: s.user.firstSignInAt ? toDateInputValue(s.user.firstSignInAt) : null,
          granted_minutes: s.allottedMinutes,
          completed_minutes: row.completed,
          remaining_minutes: row.remaining,
          expired_minutes: row.forfeited,
          next_to_expire: row.expiring && { minutes: row.expiring.minutes, use_by: row.expiring.day, days_left: row.expiring.daysLeft },
          last_session: row.lastSession,
        };
      }),
      total,
      next_page: page * PAGE_SIZE < total ? page + 1 : null,
    });
  },
});

const listAllocationCandidates = defineTool({
  name: "list_allocation_candidates",
  title: "List who can be granted time",
  description:
    "A program's students in the order the Allocate time page has them: who has time, who has used it all, and who is overdrawn or lost time, with what each holds in this program. Read warning to the person before granting to somebody who has one. The program's admins only.",
  group: "programs",
  kind: "read",
  input: z.object({ program_id: programId, ...paging(200, 100) }).strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, limit, offset }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    const picker = await allocatePickerFor(found.program);
    const { items, total, next_offset } = pageOf(picker.rows, { limit, offset });
    return data({
      program: picker.program.name,
      students: items.map((row) => ({
        student_id: row.student.id,
        name: row.student.name,
        holds: row.hint,
        group: row.group,
        warning: row.warning && `${row.warning.lead} ${row.warning.rest}`,
      })),
      total,
      next_offset,
    });
  },
});

/** The Admissions programs page's gate, and that the link to the other app is there. */
const seesAdmissions = async (ctx: ToolContext) =>
  (await readsPrograms(ctx)) && apdashPublicUrl() !== null && (await canSeeAdmissionsPrograms(ctx.user));

const getAdmissionsPrograms = defineTool({
  name: "get_admissions_programs",
  title: "Admissions Program cohorts",
  description:
    "The cohorts of the separate Admissions Program app and the minutes their mentors fulfilled in a period, or one cohort's mentors with cohort_id. Read from that app, where they are changed. also_in_freshlog_minutes is the part Freshlog's own figures already hold: don't add it twice.",
  group: "programs",
  kind: "read",
  openWorld: true,
  input: z
    .object({
      period: z.enum(ADMISSIONS_PERIODS).default("all").describe("all: since the start. 90 or 30: the last so many days. week: this week."),
      cohort_id: id("One cohort, from this tool's list, for its mentors.").optional(),
      ...paging(200, 100),
    })
    .strict(),
  available: seesAdmissions,
  run: async (ctx, { period, cohort_id, limit, offset }) => {
    if (!(await seesAdmissions(ctx))) return refused(TURNED_AWAY);
    const { window, cohorts } = await admissionsCohorts(period);
    // Never zeroes: nobody knows what the hours are.
    if (!cohorts) return refused("The Admissions Program app didn't answer, so its hours can't be shown right now. Try again in a few minutes.");
    const cohortOf = (c: (typeof cohorts)[number]) => ({
      cohort_id: c.id,
      name: c.name,
      archived: c.archived,
      weeks: c.weekCount,
      students: c.students,
      mentors: c.mentors,
      fulfilled_minutes: c.minutes,
      also_in_freshlog_minutes: c.alsoInFreshlog,
    });
    const about = { from: window.from, to: window.to, url: siteUrl("/programs/admissions") };
    if (!cohort_id) {
      const { items, total, next_offset } = pageOf(cohorts, { limit, offset });
      return data({ ...about, cohorts: items.map(cohortOf), total, next_offset });
    }
    const cohort = cohorts.find((c) => c.id === cohort_id);
    if (!cohort) return refused(NOT_FOUND, "cohort_id");
    const { items, total, next_offset } = pageOf(cohort.byMentor, { limit, offset });
    return data({
      ...about,
      cohort: cohortOf(cohort),
      mentors: items.map((m) => ({
        name: m.name,
        still_on_cohort: m.seated,
        classes: m.classes,
        consultations: m.consultations,
        fulfilled_minutes: m.minutes,
      })),
      total,
      next_offset,
    });
  },
});

export const programs: AnyTool[] = [
  listPrograms,
  getProgram,
  listProgramStudents,
  listAllocationCandidates,
  listProgramOptions,
  listMyMentorPrograms,
  getAdmissionsPrograms,
  ...programSetup,
];
