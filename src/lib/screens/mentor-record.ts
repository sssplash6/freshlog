import "server-only";

import { adminScope, scopeProgramFilter } from "@/lib/authz";
import { SESSION_STATUS } from "@/lib/constants";
import { meetingRatingsWhere, readParam, type SearchParams } from "@/lib/filters";
import { mentorStandings } from "@/lib/mentor-standing";
import { mentorWindow } from "@/lib/mentor-window";
import { prisma } from "@/lib/prisma";
import { readablePrograms } from "@/lib/screens/feedback";
import { mentorAssignments, mentorOverview, mentorPrograms, programOptions } from "@/lib/queries";
import type { User } from "@/generated/prisma/client";

/**
 * A mentor's record, read once for the website (`app/mentors/[id]/page.tsx`)
 * and the freshlog app (`/api/v1/mentors/:id`): moved here from the page,
 * unchanged, so the two can't tell a mentor's time differently. The page's
 * comments came with the code they explain.
 */
export async function mentorRecordView({
  viewer,
  mentor,
  isSelf,
  edits,
  query,
  now,
}: {
  viewer: User;
  mentor: { id: string };
  isSelf: boolean;
  /** The reader may change the mentor: the page's Edit fold reads the program picker. */
  edits: boolean;
  query: SearchParams;
  now: Date;
}) {
  /**
   * Which programs this reader may see of this mentor's.
   *
   * `undefined` means every one, which is both a platform admin and the mentor
   * reading their own record — their own work is not somebody's grant to
   * narrow. For a scoped admin it is their grants, and every figure below is
   * summed from rows that carry it.
   */
  const scope = isSelf ? null : await adminScope(viewer);
  const programIds = scope ? scopeProgramFilter(scope) : undefined;
  // Ratings are narrower than the rest of the page: a LEADER's and an ADMIN's
  // to read (owner decision 5, `readablePrograms`), so a SALES grant opens the
  // mentor's time and students but reads no score. Empty when they have no
  // program whose ratings they may read.
  const ratingPrograms = scope ? await readablePrograms(viewer, scope) : undefined;

  const inReach = (programId: string) =>
    !programIds || programIds.includes(programId);

  const win = mentorWindow(query, now);
  // The date fields open for a typed range, and for the Custom tab before
  // anything is typed — an empty pair of fields is how it asks for one.
  const choosingDates = win.kind === "custom" || readParam(query, "period") === "custom";

  const [allPairings, overview, feedback, meetingRatings, pickerPrograms] = await Promise.all([
    mentorAssignments(mentor.id),
    mentorOverview(mentor.id, { from: win.from, to: win.to }),
    prisma.mentorFeedback.aggregate({
      where: {
        mentorId: mentor.id,
        ...(ratingPrograms
          ? { student: { enrollments: { some: { programId: { in: [...ratingPrograms] } } } } }
          : {}),
      },
      _avg: { rating: true },
      _sum: { rating: true },
      _count: true,
    }),
    // The meetings students rated, through the same reach: a session names its
    // program, so the scope asks the row. A number only — the page links on to
    // /feedback for the ratings themselves.
    prisma.session.aggregate({
      where: meetingRatingsWhere({}, { programIds: ratingPrograms, mentorId: mentor.id }, now),
      _sum: { studentRating: true },
      _count: true,
    }),
    // The picker is built from the READER's programs, which is what makes an
    // unticked box safe to read as a removal: a pairing in a program they do
    // not hold draws no row, and `updateMentor` refuses to delete what drew no
    // row. Only fetched when there is an Edit fold to put it in.
    edits ? programOptions(programIds) : Promise.resolve([]),
  ]);

  /**
   * Everything narrowed to the reader's programs, in one place.
   *
   * `mentorOverview` has no scope argument — it takes a single `programId` or
   * none — so the narrowing happens here, over the rows it returns. The totals
   * are then summed from those same rows rather than re-derived from the
   * database: a scoped admin's "delivered" is genuinely a different number from
   * a platform admin's, and summing the rows the table already shows is what
   * keeps the figure and the table agreeing.
   */
  const pairings = allPairings.filter((a) => inReach(a.programId));
  const byProgram = overview.byProgram.filter((row) => inReach(row.id));
  // A balance row and a session each name their own program now, so the
  // narrowing asks the row rather than the student — who may study in a program
  // this reader does not hold.
  const students = overview.students.filter((s) => inReach(s.program.id));
  const sessions = overview.sessions.filter((s) => inReach(s.programId));
  // Every program the header names gets a row, even one with nothing in it
  // yet. The header listed "efde" and the table did not, so the two halves of
  // the page disagreed about where this mentor works.
  const listed = new Set(byProgram.map((row) => row.id));
  const idle = [
    ...new Map(
      pairings
        .filter((a) => !listed.has(a.programId))
        .map((a) => [a.programId, { id: a.programId, name: a.program.name, colorIndex: a.program.colorIndex }])
    ).values(),
  ];
  const sum = (pick: (row: (typeof byProgram)[number]) => number) =>
    byProgram.reduce((total, row) => total + pick(row), 0);
  // The program table is the Students ledger summed by program — every
  // session ever logged against these grants, whatever the window above. Its
  // Completed and Missed were the window's while its Total and Remaining were
  // the ledger's, so under "30 days" a row read 2h completed of 40h with 10h
  // remaining and could not be made to add up.
  const ledger = byProgram.map((row) => {
    const held = students.filter((s) => s.program.id === row.id);
    const total = (pick: (s: (typeof held)[number]) => number) =>
      held.reduce((sum, s) => sum + pick(s), 0);
    // The bank's meetings are this mentor's work too, and spend none of the
    // grants summed above — left out, a program they only ever met students in
    // through a bank read "0 min" under a headline that counted those hours.
    return {
      ...row,
      completedAll: total((s) => s.completed) + row.bankCompleted,
      missedAll: total((s) => s.missed) + row.bankMissed,
    };
  });
  /**
   * The Time tile's two readings (2 December 2026), both summed from the rows
   * in reach above so they agree with the tables under them.
   *
   * `period` is what happened in the range the reader chose. Missed meetings
   * are counted apart from the ones that were held, as their minutes are from
   * Completed: a count that folded them in would be the total-with-missed the
   * page no longer shows anywhere. A meeting is classed exactly as
   * `mentorOverview` classes its minutes — out of plan is extra, whoever came.
   *
   * `granted` is every hour students were ever granted with this mentor and
   * where it went, whatever the range: a balance is what is owed after every
   * session ever logged. `outside` is the mentor's work that spent none of
   * those grants — meetings drawn from a student's hour bank, and time given
   * out of plan — so the bar can add up to the grants and still not hide it.
   */
  const active = sessions.filter((s) => s.status === SESSION_STATUS.ACTIVE);
  const missedMeetings = active.filter((s) => s.withinPlan && !s.attended);
  const heldMeetings = active.filter((s) => !s.withinPlan || s.attended);
  const period = {
    completed: sum((r) => r.delivered),
    missed: sum((r) => r.missed),
    extra: sum((r) => r.extra),
    held: heldMeetings.length,
    missedMeetings: missedMeetings.length,
    students: new Set(heldMeetings.map((s) => s.studentId)).size,
  };
  const grant = (pick: (s: (typeof students)[number]) => number) =>
    students.reduce((total, s) => total + pick(s), 0);
  const granted = {
    allotted: grant((s) => s.allocated),
    completed: grant((s) => s.completed),
    missed: grant((s) => s.missed),
    expired: grant((s) => s.forfeited),
    // Net, as the program page's Remaining is: a student who is over draws
    // against the others, so the parts still add up to `allotted`.
    remaining: grant((s) => s.remaining),
    // People, not grants: one student holding time in two programs is one.
    students: new Set(students.map((s) => s.student.id)).size,
    outside: {
      bankCompleted: ledger.reduce((total, r) => total + r.bankCompleted, 0),
      bankMissed: ledger.reduce((total, r) => total + r.bankMissed, 0),
      extra: ledger.reduce((total, r) => total + r.extraAll, 0),
    },
  };
  const programMissed = ledger.some((r) => r.missedAll > 0);
  const programExtra = ledger.some((r) => r.extraAll > 0);
  const programExpired = ledger.some((r) => r.forfeited > 0);
  // Both kinds pooled, by the Feedback page's own arithmetic, so the score
  // here and the one /feedback shows for this mentor are the same number. It
  // counted the written form alone, and a mentor rated only in meetings read
  // "No ratings written so far". Null when nobody in reach has rated them.
  const [standing = null] = mentorStandings(
    [{ mentorId: mentor.id, sum: feedback._sum.rating ?? 0, count: feedback._count, last: null, lowestRecent: null }],
    [
      {
        mentorId: mentor.id,
        sum: meetingRatings._sum.studentRating ?? 0,
        count: meetingRatings._count,
        last: null,
        lowestRecent: null,
      },
    ]
  );
  // Readable when there is a score to read, or when one of those programs is
  // one this mentor touches (assigned, holding hours, or a session logged): a
  // LEADER of another program who is only SALES in this mentor's reads no
  // rating of theirs, unless a student of the program they lead wrote one.
  const ratingsReadable =
    ratingPrograms === undefined ||
    standing !== null ||
    (ratingPrograms.length > 0 &&
      (await mentorPrograms(mentor.id)).some((p) => ratingPrograms.includes(p.id)));
  return {
    programIds,
    inReach,
    win,
    choosingDates,
    pairings,
    byProgram,
    students,
    sessions,
    listed,
    idle,
    sum,
    period,
    granted,
    ledger,
    programMissed,
    programExtra,
    programExpired,
    allPairings,
    overview,
    feedback,
    standing,
    ratingsReadable,
    pickerPrograms,
  };
}
