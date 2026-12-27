import * as z from "zod";

import { submitMentorFeedback } from "@/lib/actions/feedback";
import { ratingsFor } from "@/lib/api/v1/ratings";
import { ratingsPageFor } from "@/lib/api/v1/ratings-page";
import type { RatedMentor, RatingFigures } from "@/lib/api/v1/types";
import { mentorsNamedTo } from "@/lib/authz";
import type { ToolContext } from "@/lib/mcp/context";
import { data, day, defineTool, formOf, fromActionState, id, NOT_FOUND, pageOf, paging, refused, siteUrl } from "@/lib/mcp/define";
import { prisma } from "@/lib/prisma";
import { readablePrograms } from "@/lib/screens/feedback";

const PARTS = ["summary", "written", "meetings"] as const;
const page = z.number().int().min(1).max(10000).default(1).describe("Which page of the list, 25 ratings each.");

/** Whether the Feedback page is theirs to open: an ADMIN or LEADER grant, or being a mentor. */
const readsRatings = async ({ user, facts }: ToolContext) => {
  if (facts.isMentor) return true;
  const programs = await readablePrograms(user, await facts.adminScope());
  return programs === undefined || programs.length > 0;
};

const mentorOut = (m: RatedMentor) => ({
  mentor_id: m.mentor.id,
  name: m.mentor.name,
  average: m.average,
  count: m.count,
  written: m.written,
  meetings: m.meetings,
  last_rated_on: m.lastRatedOn,
  needs_attention: m.low ? m.reasons : undefined,
});

/** One star to five, named, so nobody has to count along a list. */
const spread = (stars: readonly number[]) => Object.fromEntries(stars.map((n, i) => [`${i + 1}`, n]));

export const listRatings = defineTool({
  name: "list_ratings",
  title: "Read mentor ratings",
  description:
    "Ratings students gave mentors, 1 to 5. Admins and leaders read their programs': a summary with the weakest mentors first, written ratings with comments, or ratings of single meetings. A student is named only where the website names them; if student is null, don't guess who it was. Any other mentor reads their own, always anonymous.",
  group: "insights",
  kind: "read",
  input: z
    .object({
      part: z.enum(PARTS).default("summary").describe("Which part of the page."),
      kind: z.enum(["written", "meetings"]).optional().describe("Count only one kind of rating in the summary. Leave out for both."),
      stars_min: z.number().int().min(1).max(5).optional().describe("Only ratings of at least this many stars."),
      stars_max: z.number().int().min(1).max(5).optional().describe("Only ratings of at most this many stars."),
      mentor_id: id('Only ratings of this mentor, or "me" for the signed-in person.').optional(),
      program_id: id("Only ratings in this program.").optional(),
      search: z.string().trim().max(100).optional().describe("Words to look for in names and comments."),
      from: day("Only ratings given on or after this day.").optional(),
      to: day("Only ratings given on or before this day.").optional(),
      page,
    })
    .strict(),
  available: readsRatings,
  run: async ({ user }, { part, stars_min, stars_max, ...filters }) => {
    if (stars_min !== undefined && stars_max !== undefined && stars_min > stars_max) {
      return refused("stars_min is more than stars_max.", "stars_min");
    }
    if (filters.kind && part !== "summary") return refused("Each list is one kind already. Leave kind out.", "kind");
    const params: Record<string, string> = {
      // The website lists an admin their own meetings; this asks for the same.
      nameless: "1",
      // The two lists have a page of their own each.
      [part === "meetings" ? "meetings" : "page"]: String(filters.page),
    };
    if (stars_min !== undefined || stars_max !== undefined) params.rating = `${stars_min ?? 1}-${stars_max ?? 5}`;
    if (filters.kind) params.kind = filters.kind;
    if (filters.mentor_id) params.mentor = filters.mentor_id;
    if (filters.program_id) params.program = filters.program_id;
    if (filters.search) params.q = filters.search;
    if (filters.from) params.from = filters.from;
    if (filters.to) params.to = filters.to;

    const read = await ratingsPageFor(user, params);
    if (!read) return refused("There are no ratings for you to read.");

    if (read.kind === "own") {
      // Their page has no such filters: dates or one kind alone would say
      // which meeting a score came from, which it never does.
      const extra = (["kind", "mentor_id", "program_id", "search", "from", "to"] as const).find((name) => filters[name] !== undefined);
      if (extra) return refused("Your own ratings can only be narrowed by stars.", extra);
      if (part === "meetings") return refused("Ratings of your meetings are counted in the summary and never listed one by one.", "part");
      return data({
        whose: "own",
        average: read.average,
        count: read.count,
        written: read.written,
        meetings: read.meetings,
        stars: spread(read.stars),
        ...(part === "written"
          ? {
              ratings: read.ratings.map((r) => ({ rating_id: r.id, rating: r.rating, comment: r.comment, sent_on: r.sentOn })),
              ...pageWords(read.total, read.page, read.pageSize),
            }
          : {}),
        url: siteUrl("/feedback"),
      });
    }

    if (filters.program_id && !read.filters.programs.some((p) => p.id === filters.program_id)) return refused(NOT_FOUND, "program_id");
    if (filters.mentor_id && filters.mentor_id !== "me" && !read.filters.mentors.some((m) => m.id === filters.mentor_id)) {
      return refused("Nobody you can read ratings of goes by that id.", "mentor_id");
    }
    const person = (who: { id: string; name: string }) => ({ user_id: who.id, name: who.name });
    if (part === "written") {
      return data({
        whose: "programs",
        ratings: read.ratings.map((r) => ({
          rating_id: r.id,
          rating: r.rating,
          comment: r.comment,
          sent_on: r.sentOn,
          mentor: r.mentor && person(r.mentor),
          student: r.student && person(r.student),
        })),
        ...pageWords(read.total, read.page, read.pageSize),
      });
    }
    if (part === "meetings") {
      return data({
        whose: "programs",
        average: read.meetingAverage,
        ratings: read.meetingRatings.map((r) => ({
          session_id: r.id,
          rating: r.rating,
          note: r.note,
          meeting_on: r.day,
          mentor: person(r.mentor),
          student: r.student && person(r.student),
          program: r.program,
        })),
        ...pageWords(read.meetingTotal, read.meetingPage, read.pageSize),
      });
    }
    // Every rated mentor at once, as the page's table has them; the pages of
    // `page` are cut here, so a large school still fits an answer.
    const mentors = pageOf([...read.attention, ...read.mentors], { limit: read.pageSize, offset: (read.page - 1) * read.pageSize });
    return data({
      whose: "programs",
      average: read.average,
      count: read.count,
      counts: read.basis,
      written_count: read.written,
      meetings_count: read.meetings,
      stars: spread(read.stars),
      mentors: mentors.items.map(mentorOut),
      ...pageWords(mentors.total, read.page, read.pageSize),
      programs: read.programScores.map((p) => ({
        program_id: p.program.id,
        name: p.program.name,
        average: p.average,
        count: p.count,
        written: p.written satisfies RatingFigures,
        meetings: p.meetings satisfies RatingFigures,
      })),
      url: siteUrl("/feedback"),
    });
  },
});

function pageWords(total: number, at: number, size: number) {
  return { total, page: at, next_page: at * size < total ? at + 1 : null };
}

/** The student's own profile, with the mentors they may rate and which of those would read their name. */
async function rater({ user }: ToolContext) {
  const profile = await prisma.studentProfile.findUnique({
    where: { userId: user.id },
    select: { id: true, enrollments: { select: { programId: true } } },
  });
  if (!profile) return null;
  const { mentors, given } = await ratingsFor(profile.id);
  const named = await mentorsNamedTo(
    await prisma.user.findMany({ where: { id: { in: mentors.map((m) => m.id) } }, select: { id: true, platformAdmin: true } }),
    profile.enrollments.map((e) => e.programId)
  );
  return { mentors: mentors.map((m) => ({ ...m, seesName: named.has(m.id) })), given };
}

const students = ({ facts }: ToolContext) => facts.isStudent;

export const listMyMentorReports = defineTool({
  name: "list_my_mentor_reports",
  title: "List my reports on mentors",
  description:
    "What the signed-in student has said about their mentors, latest first, and the mentors they can rate. sees_my_name marks a mentor who would read a rating with the student's name on it, because they are an admin of the student's program; to every other mentor it is anonymous.",
  group: "insights",
  kind: "read",
  input: z.object({ ...paging(50, 20) }).strict(),
  available: students,
  run: async (ctx, at) => {
    const own = await rater(ctx);
    if (!own) return refused("Finish signing up on the website first.");
    const { items, total, next_offset } = pageOf(own.given, at);
    return data({
      can_rate: own.mentors.map((m) => ({ mentor_id: m.id, name: m.name, sees_my_name: m.seesName })),
      reports: items.map((r) => ({ mentor: r.mentor.name, rating: r.rating, comment: r.comment, sent_on: r.sentOn })),
      total,
      next_offset,
      url: siteUrl("/student/feedback"),
    });
  },
});

export const rateMentor = defineTool({
  name: "rate_mentor",
  title: "Rate or report a mentor",
  description:
    "Sends the signed-in student's rating of one of their mentors, 1 to 5, with an optional comment (Report a mentor on the website). It can't be changed or taken back. The admins of the student's programs are told the score and can read who wrote it; the mentor reads it without a name, unless sees_my_name is true for them in list_my_mentor_reports. Confirm the words with the student first.",
  group: "insights",
  // Nobody can change it or take it back.
  kind: "destructive",
  openWorld: true,
  input: z
    .object({
      mentor_id: id("The mentor, from can_rate in list_my_mentor_reports."),
      rating: z.number().int().min(1).max(5).describe("1 to 5, 5 the best."),
      comment: z.string().trim().min(1).max(4000).optional().describe("Optional: what they want to say."),
      told_mentor_sees_name: z
        .boolean()
        .default(false)
        .describe("Only for a mentor with sees_my_name: true once the student was told the mentor will see who wrote this and still wants it sent."),
    })
    .strict(),
  available: students,
  run: async (ctx, { mentor_id, rating, comment, told_mentor_sees_name }) => {
    const mentor = (await rater(ctx))?.mentors.find((m) => m.id === mentor_id);
    if (!mentor) return refused("Pick one of your mentors.", "mentor_id");
    // The form says this before anything is sent, so it is said here before too.
    if (mentor.seesName && !told_mentor_sees_name) {
      return refused(
        `${mentor.name} is an admin of the student's program, so they will see who wrote this. Tell the student, and send it with told_mentor_sees_name only if they still want to.`,
        "told_mentor_sees_name"
      );
    }
    return fromActionState(
      await submitMentorFeedback(
        null,
        formOf({ mentorId: mentor.id, rating, comment, toldNamed: mentor.seesName ? mentor.id : undefined })
      )
    );
  },
});
