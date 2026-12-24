import * as z from "zod";

import { ratingIn } from "@/lib/analytics-rating";
import {
  byDay,
  byMonth,
  drawnByProgram,
  grantOf,
  hoursOf,
  meetingsOf,
  rankBy,
  select,
  totals,
  yearOf,
  yearsOf,
  type Totals,
} from "@/lib/analytics-math";
import { heroCompare, periodLabel, periodOf, type View } from "@/lib/analytics-view";
import { ROLES } from "@/lib/constants";
import { data, day, defineTool, NOT_FOUND, paging, refused, siteUrl } from "@/lib/mcp/define";
import { profileFrom } from "@/lib/profile";
import { analyticsView } from "@/lib/screens/analytics";
import { programWallClock } from "@/lib/when";

/** Who `/analytics` opens for. Students are turned away: mentors' workloads are not theirs to read. */
const READERS = new Set<string>([ROLES.ADMIN, ROLES.DEPT_LEADER, ROLES.SALES, ROLES.MENTOR]);

/** Longer than our own ids: a mentor or a cohort of the Admissions Program app carries that app's. */
const analyticsId = (what: string) => z.string().min(1).max(300).describe(what);

/** Hours in minutes, missed time apart from them, as every figure of the page says them. */
const figures = (t: Totals) => ({
  hours_minutes: t.hours,
  in_plan_minutes: t.completed,
  extra_minutes: t.extra,
  missed_minutes: t.noShow,
  sessions: meetingsOf(t),
  missed_sessions: t.noShows,
  students: t.students,
});

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (iso: string) => Number(iso.replaceAll("-", ""));

export const getHoursAnalytics = defineTool({
  name: "get_hours_analytics",
  title: "Read hours analytics",
  description:
    "Minutes mentors spent with students, for the school, one program or one mentor, over a year, a month or chosen days, against the period before. hours_minutes is in-plan plus extra; missed time is counted apart. Somebody whose whole work is one institute gets its levels as programs unless whole_school is true. No student is named; a mentor's rating comes only to staff who may read it.",
  group: "insights",
  keywords: "statistics report numbers",
  kind: "read",
  // The Admissions Program app is asked for its cohorts.
  openWorld: true,
  input: z
    .object({
      year: z.number().int().min(2001).max(2100).optional().describe("The year. Leave out for this one."),
      month: z.number().int().min(1).max(12).optional().describe("Only this month of the year, 1 to 12."),
      from: day("Chosen days instead of a year or month: the first one. Needs to.").optional(),
      to: day("The last chosen day. Needs from.").optional(),
      program_id: analyticsId("Only this program or level: an id from programs in an earlier answer.").optional(),
      mentor_id: analyticsId('Only this mentor: an id from mentors in an earlier answer, or "me" for the signed-in person.').optional(),
      whole_school: z.boolean().default(false).describe("For people of one institute only: read the whole school instead."),
      search: z.string().trim().max(100).optional().describe("Only mentors whose name has this in it. Places stay those of the full list."),
      ...paging(100, 20),
    })
    .strict(),
  available: ({ user }) => READERS.has(user.role),
  run: async ({ user }, { year, month, from, to, program_id, mentor_id, whole_school, search, limit, offset }) => {
    const clock = programWallClock(new Date());
    const today = { year: clock.getUTCFullYear(), month: clock.getUTCMonth(), day: clock.getUTCDate() };
    if ((from === undefined) !== (to === undefined)) return refused("Chosen days need both from and to.", from === undefined ? "from" : "to");
    if (from && to && from > to) return refused("The first day is after the last.", "from");
    if (from && (year !== undefined || month !== undefined)) return refused("Send chosen days, or a year and month, not both.", "from");
    if (year !== undefined && year > today.year) return refused(`The latest year is ${today.year}.`, "year");

    const lens = await profileFrom(user, user.profile);
    const { asMentor, space, inInstitute, frame, data: read, ratings } = await analyticsView(user, lens, whole_school);
    const program = program_id === undefined ? null : read.programs.findIndex((p) => p.id === program_id);
    const asked = mentor_id === "me" ? user.id : mentor_id;
    const mentor = asked === undefined ? null : read.mentors.findIndex((m) => m.id === asked);
    if (program === -1) return refused(NOT_FOUND, "program_id");
    if (mentor === -1) return refused(mentor_id === "me" ? "You have no sessions on record here." : NOT_FOUND, "mentor_id");

    const view: View = {
      year: to ? yearOf(keyOf(to)) : (year ?? today.year),
      month: month === undefined ? null : month - 1,
      from: from ? keyOf(from) : null,
      to: to ? keyOf(to) : null,
      program,
      mentor,
    };
    const scope = { program, mentor };
    const yearRows = select(read.rows, { year: view.year, ...scope });
    const rows = select(read.rows, { ...periodOf(view), ...scope });
    const sums = totals(rows);
    const before = heroCompare(read.rows, view, today, rows, sums.hours);
    // A cohort of the Admissions Program app holds no grant here.
    const grant = grantOf(read.rows.filter((r) => !read.programs[r[0]]?.group), read.programs, program);
    const named = (index: number) => ({ mentor_id: read.mentors[index].id, name: read.mentors[index].name });

    return data({
      about: {
        frame: inInstitute ? "institute" : "school",
        institute: space.kind === "institute" ? space.name : undefined,
        programs_are: frame.kind === "institute" ? "levels" : "programs",
        program: program === null ? undefined : read.programs[program].name,
        mentor: mentor === null ? undefined : read.mentors[mentor].name,
        period: periodLabel(view, today),
        years_with_sessions: yearsOf(read.rows, today.year),
      },
      totals: { ...figures(sums), mentors: mentor === null ? sums.mentors : undefined },
      // The same stretch one step back, cut at today while the period still runs.
      compared_with: { period: before.against, hours_minutes: before.before, hours_minutes_now: before.now },
      // A stock and not the period's: all time, and nobody's once one mentor is in view.
      grant_to_date:
        mentor !== null || (grant.granted === 0 && grant.drawn === 0)
          ? undefined
          : {
              granted_minutes: grant.granted,
              used_minutes: grant.drawn,
              expired_minutes: grant.forfeited,
              remaining_minutes: grant.remaining,
            },
      months: byMonth(yearRows)
        .map((t, i) => ({ month: `${view.year}-${pad(i + 1)}`, hours_minutes: hoursOf(t), missed_minutes: t.noShow, sessions: meetingsOf(t) }))
        .filter((m) => m.sessions > 0),
      days:
        view.month === null
          ? undefined
          : byDay(yearRows, view.year, view.month)
              .map((t, i) => ({
                day: `${view.year}-${pad(view.month! + 1)}-${pad(i + 1)}`,
                hours_minutes: hoursOf(t),
                missed_minutes: t.noShow,
                sessions: meetingsOf(t),
              }))
              .filter((d) => d.sessions > 0),
      ...(mentor === null
        ? mentorsIn()
        : { mentor: oneMentor(mentor) }),
      ...(program === null ? { programs: programsIn() } : {}),
      url: siteUrl(inInstitute || !whole_school ? "/analytics" : "/analytics?frame=school"),
    });

    /** Busiest first, as the page's cards are; one with nothing logged says so with a zero. */
    function programsIn() {
      const ranked = new Map(rankBy(rows, yearRows, 0).map((r) => [r.index, r]));
      const drawn = drawnByProgram(read.rows, read.programs.length);
      return read.programs
        .map((p, i) => ({ p, i, t: ranked.get(i) }))
        .filter(({ p, t }) => t || (mentor === null && !p.archived))
        .sort((a, b) => (b.t?.hours ?? 0) - (a.t?.hours ?? 0))
        .map(({ p, i, t }) => ({
          program_id: p.id,
          name: p.name,
          archived: p.archived || undefined,
          from_app: p.group,
          hours_minutes: t?.hours ?? 0,
          missed_minutes: t?.noShow ?? 0,
          sessions: t ? meetingsOf(t) : 0,
          students: mentor === null ? (p.students ?? t?.students ?? 0) : (t?.students ?? 0),
          ...(mentor === null
            ? {
                mentors: t?.mentors ?? 0,
                granted_minutes: p.granted || undefined,
                used_or_expired_to_date_minutes: p.granted ? drawn[i] + p.forfeited : undefined,
              }
            : {}),
        }));
    }

    function mentorsIn() {
      const needle = search?.toLowerCase() ?? "";
      const found = rankBy(rows, rows, 1)
        .map((t, n) => ({ t, rank: n + 1 }))
        .filter(({ t }) => read.mentors[t.index].name.toLowerCase().includes(needle));
      const page = found.slice(offset, offset + limit);
      const end = offset + page.length;
      return {
        mentors: page.map(({ t, rank }) => ({ ...named(t.index), rank: asMentor ? undefined : rank, ...figures(t) })),
        mentors_total: found.length,
        next_offset: page.length > 0 && end < found.length ? end : null,
      };
    }

    /** Where they stand and how they are rated: both only where the page would say so. */
    function oneMentor(index: number) {
      const inScope = rankBy(select(read.rows, { ...periodOf(view), program }), [], 1);
      const at = inScope.findIndex((r) => r.index === index);
      const worked = select(read.rows, { year: view.year, mentor: index }).length > 0;
      const rating = worked && ratings && ratings.withheld !== index ? ratingIn(ratings, view) : null;
      return {
        ...named(index),
        rank: asMentor || !worked || at < 0 ? undefined : { place: at + 1, of: inScope.length },
        rating: rating ? { average: rating.average, count: rating.count } : undefined,
      };
    }
  },
});
