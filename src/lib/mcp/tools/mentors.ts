import "server-only";

import * as z from "zod";

import { PAGE_SIZE } from "@/components/ui/pagination";
import { archiveMentor, restoreMentor } from "@/lib/actions/archive";
import {
  assignMentorToProgram,
  createMentor,
  createMentors,
  removeAssignment,
  updateMentor,
} from "@/lib/actions/mentors";
import { mentorListFor } from "@/lib/api/v1/mentor-list";
import { mentorCardFor, mentorEditFor } from "@/lib/api/v1/mentors";
import { programOptionsFor } from "@/lib/api/v1/programs";
import { nameOf, readerFor, type Reader } from "@/lib/api/v1/sessions";
import { canAdministerMentor, canManageMentor, canSetMentorAccess, scopeCovers } from "@/lib/authz";
import { canActAsMentor, isArchived, PROGRAM_STATUS, ROLES, USER_STATUS } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";
import type { ToolContext } from "@/lib/mcp/context";
import {
  data,
  day,
  defineTool,
  done,
  formOf,
  fromActionState,
  id,
  NOT_FOUND,
  paging,
  pageOf,
  refused,
  siteUrl,
  TURNED_AWAY,
  type AnyTool,
} from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { mentorPayTools } from "@/lib/mcp/tools/mentors/pay";
import { gateOn, programFor, readsPrograms, runsPrograms } from "@/lib/mcp/tools/programs/gate";
import { MENTOR_ACCESS } from "@/lib/mentor-access";
import { prisma } from "@/lib/prisma";
import { mentorRecordView } from "@/lib/screens/mentor-record";
import { toSessionEntries } from "@/lib/session-entries";

/** Mentors: who they are, where they teach, what they delivered, and taking them on or letting them go. */

const mentorId = id("The mentor, from list_mentors.");

const mentorWithPlaces = (mentor_id: string) =>
  prisma.user.findUnique({
    where: { id: mentor_id },
    include: { mentorAssignments: { include: { program: true, level: true, cohort: true }, orderBy: { createdAt: "asc" } } },
  });

/** The mentor and that this person may change them, or null: the one gate of the Edit form and Archive. */
async function editableMentor({ user }: ToolContext, mentor_id: string) {
  const mentor = await mentorWithPlaces(mentor_id);
  if (!mentor || !canActAsMentor(mentor) || user.role === ROLES.STUDENT) return null;
  return (await canAdministerMentor(user, mentor.id)) ? mentor : null;
}

/* ---------------------------------------------------------------- places --- */

const places = {
  program_ids: z.array(z.string().trim().min(1).max(64)).max(50).optional().describe("Whole programs, with every level and cohort in them."),
  level_ids: z.array(z.string().trim().min(1).max(64)).max(50).optional().describe("Whole levels, with every cohort in them."),
  cohort_ids: z.array(z.string().trim().min(1).max(64)).max(50).optional().describe("Single cohorts."),
};

const ACCESS = { general: MENTOR_ACCESS.GENERAL, limited: MENTOR_ACCESS.LIMITED } as const;
const access = z.enum(["general", "limited"]);
const ACCESS_WORDS = "general: every student in their programs. limited: only students linked to them by time, a session or a task.";
const accessOf = (mentor: { mentorAccess: string }) => (mentor.mentorAccess === MENTOR_ACCESS.GENERAL ? "general" : "limited");

type Places = { program_ids?: string[]; level_ids?: string[]; cohort_ids?: string[] };

const NO_SUCH_PLACE = "You don't administer a running program with that id in it. list_program_options has the ids.";

/**
 * The places as the actions take them ("p:", "l:", "c:"), held to what the
 * website's picker offers: running programs the person administers. As there, a
 * whole program or level already says everything inside it.
 */
async function targetsOf(
  reader: Reader,
  { program_ids = [], level_ids = [], cohort_ids = [] }: Places
): Promise<{ targets: string[] } | { field: string }> {
  const programs = await programOptionsFor(reader);
  const levels = programs.flatMap((p) => p.levels.map((l) => ({ id: l.id, within: [p.id] })));
  const cohorts = programs.flatMap((p) => [
    ...p.cohorts.map((c) => ({ id: c.id, within: [p.id] })),
    ...p.levels.flatMap((l) => l.cohorts.map((c) => ({ id: c.id, within: [p.id, l.id] }))),
  ]);
  if (!program_ids.every((x) => programs.some((p) => p.id === x))) return { field: "program_ids" };
  if (!level_ids.every((x) => levels.some((l) => l.id === x))) return { field: "level_ids" };
  if (!cohort_ids.every((x) => cohorts.some((c) => c.id === x))) return { field: "cohort_ids" };
  const whole = new Set([...program_ids, ...level_ids]);
  const outside = (list: { id: string; within: string[] }[], ids: string[]) =>
    list.filter((x) => ids.includes(x.id) && !x.within.some((at) => whole.has(at))).map((x) => x.id);
  return {
    targets: [
      ...[...new Set(program_ids)].map((x) => `p:${x}`),
      ...outside(levels, level_ids).map((x) => `l:${x}`),
      ...outside(cohorts, cohort_ids).map((x) => `c:${x}`),
    ],
  };
}

/** A pairing as one of those. */
const targetOf = (a: { programId: string; levelId: string | null; cohortId: string | null }) =>
  a.cohortId ? `c:${a.cohortId}` : a.levelId ? `l:${a.levelId}` : `p:${a.programId}`;

/** Where a pairing puts them, in words. */
const placeOf = (a: { program: { name: string }; level: { name: string } | null; cohort: { name: string } | null }) =>
  [a.program.name, a.level?.name, a.cohort?.name].filter(Boolean).join(" / ");

/* ----------------------------------------------------------------- reads --- */

const listMentors = defineTool({
  name: "list_mentors",
  title: "List mentors",
  description:
    "The mentors in the programs the signed-in person is staff of, 25 at a time, those in no program first: where each teaches, whether students can book them, how many students hold time with them, and their rating from written feedback. Archived mentors only if status asks. For more, ask again with page set to next_page.",
  group: "mentors",
  kind: "read",
  input: z
    .object({
      search: z.string().trim().max(100).optional().describe("Part of a name or an email."),
      program_id: id("Only mentors in this program, from list_programs.").optional(),
      status: z.enum(["unassigned", "archived"]).optional().describe("unassigned: in no program yet. archived: has left."),
      missing_booking_link: z.boolean().optional().describe("true: only mentors with a program they have no booking link for."),
      page: z.number().int().min(1).max(10_000).default(1).describe("Which page, from 1."),
    })
    .strict(),
  available: readsPrograms,
  run: async (ctx, { search, program_id, status, missing_booking_link, page }) => {
    if (!(await readsPrograms(ctx))) return refused(TURNED_AWAY);
    if (program_id) {
      // The filter alone would tell which of their mentors also work in somebody else's program.
      const found = await programFor(ctx, program_id, "read");
      if ("refusal" in found) return found.refusal;
    }
    const list = await mentorListFor(await readerFor(ctx.user), {
      q: search,
      program: program_id,
      status,
      link: missing_booking_link ? "missing" : undefined,
      page: String(page),
    });
    return data({
      mentors: list.rows.map((row) => ({
        mentor_id: row.mentor.id,
        name: row.mentor.name,
        email: row.mentor.email,
        in_no_program: row.unassigned,
        also_admin: row.admin,
        teaches: row.programs.map((p) => ({ program_id: p.program.id, place: p.label })),
        places: row.pairings,
        places_with_booking_link: row.pairingsWithLink,
        students_with_time: row.students,
        rating: row.rating && { average: Number(row.rating.average.toFixed(2)), count: row.rating.count },
      })),
      total: list.total,
      next_page: page * PAGE_SIZE < list.total ? page + 1 : null,
    });
  },
});

/** How many sessions the record lists before the ledger, as its page does. */
const RECENT = 10;

const getMentorRecord = defineTool({
  name: "get_mentor_record",
  title: "Get a mentor's record",
  description:
    "What a mentor delivered: time in a period (90 days unless asked), every hour ever granted with them and where it went, by program and by student, their last 10 sessions of the period, and their rating. Minutes. For the mentor themself, or staff of a program they teach in, who see only their own programs' part.",
  group: "mentors",
  kind: "read",
  input: z
    .object({
      mentor_id: id("The mentor, from list_mentors. Leave out for one's own record.").optional(),
      period: z.enum(["30d", "90d", "all"]).default("90d").describe("The last 30 or 90 days, or all time. Ignored when from or to is given."),
      from: day("The first day to count, instead of period.").optional(),
      to: day("The last day to count.").optional(),
      ...paging(100, 50),
    })
    .strict(),
  available: async (ctx) => ctx.facts.isMentor || (await readsPrograms(ctx)),
  run: async ({ user }, { mentor_id = user.id, period, from, to, limit, offset }) => {
    const mentor = await prisma.user.findUnique({ where: { id: mentor_id } });
    if (!mentor || !canActAsMentor(mentor)) return refused(NOT_FOUND, "mentor_id");
    const self = mentor.id === user.id;
    const manages = user.role !== ROLES.STUDENT && (await canManageMentor(user, mentor.id));
    if (!self && !manages) return refused(NOT_FOUND, "mentor_id");

    const query = from || to ? { period: "custom", from, to } : period === "90d" ? {} : { period };
    const view = await mentorRecordView({ viewer: user, mentor, isSelf: self, edits: false, query, now: new Date() });
    // Soonest use-by first, as the page has them.
    const holders = [...view.students].sort((a, b) => (a.deadline?.getTime() ?? 0) - (b.deadline?.getTime() ?? 0));
    const { items, total, next_offset } = pageOf(holders, { limit, offset });
    // A mentor is never told what a student said of them, or how they rated a meeting.
    const recent = toSessionEntries(view.sessions.slice(0, RECENT), { feedback: !self });
    return data({
      mentor_id: mentor.id,
      name: nameOf(mentor),
      email: mentor.email,
      registered: toDateInputValue(mentor.createdAt),
      archived: isArchived(mentor),
      url: siteUrl(`/mentors/${mentor.id}`),
      teaches: view.pairings.map((a) => ({
        pairing_id: a.id,
        program_id: a.programId,
        place: placeOf(a),
        has_booking_link: Boolean(a.calendlyUrl),
      })),
      in_period: {
        period: view.win.label,
        completed_minutes: view.period.completed,
        meetings: view.period.held,
        students: view.period.students,
        missed_minutes: view.period.missed,
        missed_meetings: view.period.missedMeetings,
        extra_minutes: view.period.extra,
      },
      ever_granted: {
        students: view.granted.students,
        granted_minutes: view.granted.allotted,
        completed_minutes: view.granted.completed,
        missed_minutes: view.granted.missed,
        expired_minutes: view.granted.expired,
        remaining_minutes: view.granted.remaining,
        // Their work that spent none of these grants.
        besides: {
          completed_from_hour_banks_minutes: view.granted.outside.bankCompleted,
          missed_from_hour_banks_minutes: view.granted.outside.bankMissed,
          extra_minutes: view.granted.outside.extra,
        },
      },
      by_program_ever: [
        ...view.ledger.map((row) => ({
          program_id: row.id,
          name: row.name,
          students: row.students,
          completed_minutes: row.completedAll,
          missed_minutes: row.missedAll,
          expired_minutes: row.forfeited,
          extra_minutes: row.extraAll,
          remaining_minutes: row.remaining,
          granted_minutes: row.allocated,
        })),
        ...view.idle.map((row) => ({ program_id: row.id, name: row.name, students: 0, granted_minutes: 0 })),
      ],
      students: items.map((s) => ({
        student_id: s.student.id,
        name: nameOf(s.student.user),
        email: s.student.user.email,
        program: s.program.name,
        waiting_for_approval: s.student.user.status === USER_STATUS.PENDING,
        granted_minutes: s.allocated,
        completed_minutes: s.completed,
        missed_minutes: s.missed,
        expired_minutes: s.forfeited,
        remaining_minutes: s.remaining,
        use_by: s.deadline ? toDateInputValue(s.deadline) : null,
      })),
      students_total: total,
      next_offset,
      latest_sessions: recent.map((s) => ({
        session_id: s.id,
        day: toDateInputValue(s.date),
        student: s.student ? (s.student.name ?? s.student.email) : null,
        minutes: s.minutes,
        attended: s.attended,
        late: s.late,
        status: s.status,
        extra: !s.withinPlan,
        task: s.task?.purpose ?? null,
        note: s.note,
        student_answer: s.studentAnswer,
        ...(self ? {} : { student_rating: s.studentRating }),
        student_note: s.studentNote,
      })),
      sessions_in_period: view.sessions.length,
      ratings_readable: view.ratingsReadable,
      rating: view.standing && { average: Number(view.standing.average.toFixed(2)), count: view.standing.total },
    });
  },
});

const getMentorCard = defineTool({
  name: "get_mentor_card",
  title: "How to reach a mentor",
  description:
    "Where a mentor teaches and how to reach them there: their booking page, or their email. For a student, only mentors of their own program, level or cohort, and a booking page only where they still hold time with that mentor. For a mentor, only colleagues in a program they share.",
  group: "mentors",
  kind: "read",
  input: z.object({ mentor_id: id("The mentor's id, from another tool's answer.") }).strict(),
  available: ({ facts }) => facts.isStudent || facts.isMentor,
  run: async ({ user, facts }, { mentor_id }) => {
    const mentor = await prisma.user.findUnique({ where: { id: mentor_id }, select: { status: true } });
    // Somebody who has left is not offered for booking.
    if (!mentor || isArchived(mentor)) return refused(NOT_FOUND, "mentor_id");
    const card = await mentorCardFor(user, mentor_id);
    if (!card) return refused(NOT_FOUND, "mentor_id");
    return data({
      mentor_id: card.mentor.id,
      name: card.mentor.name,
      teaches: card.pairings.map((p) => ({
        program_id: p.program.id,
        place: p.label,
        // The page gives one or the other, and the address only where there is nothing to book.
        ...(p.bookingUrl ? { booking_page: p.bookingUrl } : { email: card.mentor.email }),
      })),
      ...(facts.isStudent ? { rate_them_at: siteUrl(`/student/feedback?mentor=${card.mentor.id}`) } : {}),
    });
  },
});

const getMentorEditState = defineTool({
  name: "get_mentor_edit_state",
  title: "Read what a mentor's edit form has",
  description:
    "A mentor's name, email and the places they teach in the signed-in person's programs, as update_mentor takes them, their access, and whether this person may change it or the name and email. For admins of a program the mentor teaches in. list_program_options has the places to choose from.",
  group: "mentors",
  kind: "read",
  input: z.object({ mentor_id: mentorId }).strict(),
  available: runsPrograms,
  run: async (ctx, { mentor_id }) => {
    const [mentor, reader] = await Promise.all([editableMentor(ctx, mentor_id), readerFor(ctx.user)]);
    const edit = mentor && (await mentorEditFor(reader, mentor_id));
    if (!mentor || !edit) return refused(NOT_FOUND, "mentor_id");
    const mine = mentor.mentorAssignments.filter((a) => scopeCovers(reader.write, a.programId));
    const running = mine.filter((a) => a.program.status !== PROGRAM_STATUS.ARCHIVED);
    return data({
      mentor_id: mentor.id,
      name: edit.name,
      email: edit.email,
      can_change_name_and_email: edit.canEditDetails,
      access: accessOf(mentor),
      can_change_access: await canSetMentorAccess(ctx.user, mentor.mentorAssignments),
      archived: isArchived(mentor),
      program_ids: running.filter((a) => !a.levelId && !a.cohortId).map((a) => a.programId),
      level_ids: running.flatMap((a) => (a.levelId && !a.cohortId ? [a.levelId] : [])),
      cohort_ids: running.flatMap((a) => (a.cohortId ? [a.cohortId] : [])),
      teaches: mine.map((a) => ({
        pairing_id: a.id,
        place: placeOf(a),
        program_archived: a.program.status === PROGRAM_STATUS.ARCHIVED,
        has_booking_link: Boolean(a.calendlyUrl),
      })),
    });
  },
});

/* ---------------------------------------------------------------- writes --- */

const registerMentors = defineTool({
  name: "register_mentors",
  title: "Register mentors",
  description:
    "Registers one or more mentors into the same programs, levels or cohorts, at least one of which is needed. They can sign in with Google at once and find a notice on Freshlog; no email is sent. A student with that address becomes a mentor as well. With several, one that can't be taken is skipped and named. Admins of every place only.",
  group: "mentors",
  // It lets somebody new in, so it is asked about first.
  kind: "destructive",
  input: z
    .object({
      mentors: z
        .array(
          z
            .object({
              email: z.string().trim().min(3).max(254).describe("The Google address they sign in with."),
              first_name: z.string().trim().min(1).max(80).describe("First name."),
              last_name: z.string().trim().min(1).max(80).describe("Last name."),
            })
            .strict()
        )
        .min(1)
        .max(200)
        .describe("Who to register, up to 200."),
      access: access.describe(`What they may see. ${ACCESS_WORDS} Ask the person if they didn't say: never choose for them.`),
      ...places,
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { mentors, access, ...where }) => {
    if (!(await runsPrograms(ctx))) return refused(TURNED_AWAY);
    const placed = await targetsOf(await readerFor(ctx.user), where);
    if ("field" in placed) return refused(NO_SUCH_PLACE, placed.field);
    const people = {
      targets: placed.targets,
      access: ACCESS[access],
      email: mentors.map((m) => m.email),
      firstName: mentors.map((m) => m.first_name),
      lastName: mentors.map((m) => m.last_name),
    };
    const state = await (mentors.length === 1 ? createMentor : createMentors)(null, formOf(people));
    if (!state?.ok) return fromActionState(state);
    // The action gives no ids. An address it skipped may be somebody else's record, so only those here now, in these places.
    const at = placed.targets.map((t) => t.slice(2));
    const made = await prisma.user.findMany({
      where: {
        email: { in: mentors.map((m) => m.email.toLowerCase()) },
        mentorAssignments: { some: { OR: [{ programId: { in: at }, levelId: null, cohortId: null }, { levelId: { in: at } }, { cohortId: { in: at } }] } },
      },
      select: { id: true, name: true, email: true },
    });
    return done(state.message ?? "Registered.", { mentors: made.map((m) => ({ mentor_id: m.id, name: nameOf(m) })) });
  },
});

const updateAMentor = defineTool({
  name: "update_mentor",
  title: "Edit a mentor",
  description:
    "Changes where a mentor teaches, whether they have general or limited access (admins of all their programs only), or their name and sign-in email (platform admins only). program_ids, level_ids and cohort_ids together replace every place in your running programs: one left off is removed with its booking link, so to add a place send the ones they have as well (get_mentor_edit_state). Give none of the three to keep them. A new place notifies the mentor; a new email ends their AI app connections.",
  group: "mentors",
  kind: "destructive",
  idempotent: true,
  input: z
    .object({
      mentor_id: mentorId,
      name: z.string().trim().min(1).max(80).optional().describe("First and last name. Leave out to keep."),
      email: z.string().trim().min(3).max(254).optional().describe("The Google address they sign in with. Leave out to keep."),
      access: access.optional().describe(`${ACCESS_WORDS} It holds in every program they work in. Leave out to keep.`),
      ...places,
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { mentor_id, name, email, access, ...where }) => {
    const [mentor, reader] = await Promise.all([editableMentor(ctx, mentor_id), readerFor(ctx.user)]);
    const edit = mentor && (await mentorEditFor(reader, mentor_id));
    if (!mentor || !edit) return refused(NOT_FOUND, "mentor_id");
    const mine = mentor.mentorAssignments.filter((a) => scopeCovers(reader.write, a.programId));
    let targets = mine.map(targetOf);
    if (where.program_ids || where.level_ids || where.cohort_ids) {
      const placed = await targetsOf(reader, where);
      if ("field" in placed) return refused(NO_SUCH_PLACE, placed.field);
      // The picker does not draw an archived program, and sends a pairing there back as it was.
      const undrawn = mine.filter((a) => a.program.status === PROGRAM_STATUS.ARCHIVED).map(targetOf);
      targets = [...placed.targets, ...undrawn];
    } else if (name === undefined && email === undefined && access === undefined) {
      return refused("Say what to change.");
    }
    const answer = fromActionState(
      await updateMentor(null, formOf({ mentorId: mentor.id, name: name ?? edit.name, email: email ?? edit.email, access: access && ACCESS[access], targets }))
    );
    const after = answer.isError ? null : await mentorWithPlaces(mentor_id);
    return after ? withLines(answer, ...mentorChanges(mentor, after, (a) => scopeCovers(reader.write, a.programId))) : answer;
  },
});

type EditableMentor = NonNullable<Awaited<ReturnType<typeof mentorWithPlaces>>>;
type Place = EditableMentor["mentorAssignments"][number];

/** What an edit did: every place added or taken away among those this person runs, and who the mentor is now. */
function mentorChanges(before: EditableMentor, after: EditableMentor, mine: (place: Place) => boolean): [string[], Record<string, unknown>] {
  const missing = (from: EditableMentor, among: EditableMentor) =>
    from.mentorAssignments.filter((a) => mine(a) && !among.mentorAssignments.some((b) => b.id === a.id));
  const [gone, added] = [missing(before, after), missing(after, before)];
  const lines = [
    ...whatChanged([
      ["Name", before.name, after.name],
      ["Sign-in email", before.email, after.email],
      ["Access", accessOf(before), accessOf(after)],
    ]),
    ...(before.email === after.email ? [] : ["Their AI app connections have ended."]),
    ...(added.length > 0 ? [`Added: ${added.map(placeOf).join(", ")}. They were told.`] : []),
    ...(gone.length > 0
      ? [`Taken away: ${gone.map((a) => `${placeOf(a)}${a.calendlyUrl ? " (with its booking link)" : ""}`).join(", ")}. They were not told.`]
      : []),
    ...(after.mentorAssignments.length === 0 && before.mentorAssignments.length > 0 ? ["They are in no program now."] : []),
  ];
  return [lines, { places_added: added.map(placeOf), places_removed: gone.map(placeOf) }];
}

const assignMentor = defineTool({
  name: "assign_mentor_to_program",
  title: "Assign a mentor to a program",
  description:
    "Adds a mentor to a program, or to one level or cohort of it, so they can meet its students. Its admins only; get_program with include_assignable_mentors lists who can be. For a mentor already in the program, use update_mentor. The mentor gets a notice on Freshlog.",
  group: "mentors",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      program_id: id("The program, from list_programs."),
      mentor_id: id("The mentor, from get_program or list_mentors."),
      level_id: id("Only this level, from get_program. Leave out for the whole program.").optional(),
      cohort_id: id("Only this cohort, from get_program.").optional(),
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, mentor_id, level_id, cohort_id }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    const mentor = await prisma.user.findUnique({
      where: { id: mentor_id },
      include: { mentorAssignments: { where: { programId: program_id }, select: { levelId: true, cohortId: true } } },
    });
    if (!mentor || !canActAsMentor(mentor) || isArchived(mentor)) return refused(NOT_FOUND, "mentor_id");
    // The form offers nobody who is in the program. The place they already have is the action's to say.
    const same = { levelId: cohort_id ? null : (level_id ?? null), cohortId: cohort_id ?? null };
    const held = mentor.mentorAssignments;
    if (held.length > 0 && !held.some((a) => a.levelId === same.levelId && a.cohortId === same.cohortId)) {
      return refused(`${nameOf(mentor)} already teaches in ${found.program.name}. Change where with update_mentor.`, "mentor_id");
    }
    return fromActionState(
      await assignMentorToProgram(null, formOf({ programId: program_id, mentorId: mentor_id, levelId: level_id, cohortId: cohort_id }))
    );
  },
});

const removeMentor = defineTool({
  name: "remove_mentor_from_program",
  title: "Take a mentor off a program",
  description:
    "Removes one of a mentor's places in a program: the whole program, a level or a cohort. Its booking link is lost. Hours students hold with them and past sessions stay. Admins of that program only. The mentor is not told.",
  group: "mentors",
  kind: "destructive",
  input: z.object({ pairing_id: id("The mentor's place, the pairing_id in get_program or get_mentor_record.") }).strict(),
  available: runsPrograms,
  run: async (ctx, { pairing_id }) => {
    const pairing = await prisma.mentorAssignment.findUnique({
      where: { id: pairing_id },
      include: { mentor: true, program: true, level: true, cohort: true },
    });
    const refusal = await gateOn(ctx, pairing, "pairing_id");
    if (refusal || !pairing) return refusal ?? refused(NOT_FOUND, "pairing_id");
    const state = await removeAssignment(null, formOf({ assignmentId: pairing_id }));
    return state?.ok
      ? done(`${nameOf(pairing.mentor)} is no longer in ${placeOf(pairing)}.${pairing.calendlyUrl ? " Its booking link went with it." : ""}`)
      : fromActionState(state);
  },
});

const archiveAMentor = defineTool({
  name: "archive_mentor",
  title: "Archive a mentor",
  description:
    "Archives a mentor who has left: they can't sign in, are signed out of the phone app and their AI apps, and leave every list. Their programs, hours and sessions are kept, and restore_mentor brings them back. Hours students still hold with them stay with them: transfer_hours moves those first. An hour bank is no mentor's, and stays usable. Admins of every program they are in only; for a mentor who is also an admin, platform admins only. They are not told.",
  group: "mentors",
  kind: "destructive",
  idempotent: true,
  input: z.object({ mentor_id: mentorId }).strict(),
  available: runsPrograms,
  run: async (ctx, { mentor_id }) =>
    (await editableMentor(ctx, mentor_id))
      ? fromActionState(await archiveMentor(null, formOf({ mentorId: mentor_id })))
      : refused(NOT_FOUND, "mentor_id"),
});

const restoreAMentor = defineTool({
  name: "restore_mentor",
  title: "Restore an archived mentor",
  description:
    "Brings an archived mentor back: they can sign in again and are in the programs they were in. list_mentors with status archived finds them. Admins of every program they are in only; for a mentor who is also an admin, platform admins only. They are not told.",
  group: "mentors",
  kind: "write",
  idempotent: true,
  input: z.object({ mentor_id: mentorId }).strict(),
  available: runsPrograms,
  run: async (ctx, { mentor_id }) =>
    (await editableMentor(ctx, mentor_id))
      ? fromActionState(await restoreMentor(null, formOf({ mentorId: mentor_id })))
      : refused(NOT_FOUND, "mentor_id"),
});

export const mentors: AnyTool[] = [
  listMentors,
  getMentorRecord,
  getMentorCard,
  getMentorEditState,
  registerMentors,
  updateAMentor,
  assignMentor,
  removeMentor,
  archiveAMentor,
  restoreAMentor,
  ...mentorPayTools,
];
