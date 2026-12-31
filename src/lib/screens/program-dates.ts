import "server-only";

import { EXCHANGE_STATUS, canActAsMentor, isArchived } from "@/lib/constants";
import {
  archivedMentor,
  LATELY_DAYS,
  SOON_DAYS,
  dateGroupOf,
  isNear,
  studentsWord,
  type DatedGrant,
  type DateGroup,
} from "@/lib/grant-dates";
import { toDateInputValue } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { daysAway } from "@/lib/when";
import type { StudentWithHours } from "@/lib/queries";

/**
 * A program's use-by dates (`/programs/[id]/dates`), read out of the roster.
 *
 * Every figure here is `studentsWithHours`'s own, grant by grant, so the hours
 * listed as ended ARE the "expired unused" on the program's card, taken apart:
 * the same students (enrolled here, not archived) and the same arithmetic.
 * Nothing in this file counts minutes.
 */

/**
 * How many students have hours that end soon, and how many that ended lately;
 * `near` when some of the first end today or tomorrow. The page's filters count
 * the same students.
 */
export function datesDue(rows: readonly StudentWithHours[], programId: string, now: Date) {
  const due = { soon: 0, ended: 0, near: false };
  for (const row of rows) {
    const open = (row.byProgram.get(programId)?.grants ?? []).filter((g) => g.unused > 0);
    const groups = new Set(open.map((g) => dateGroupOf(g.deadline, now)));
    if (groups.has("soon")) due.soon += 1;
    if (groups.has("ended")) due.ended += 1;
    if (open.some((g) => isNear(daysAway(g.deadline, now)))) due.near = true;
  }
  return due;
}

/**
 * That, as the small line under "Move use-by dates" on the program's page: two
 * facts, each with its own days, so that neither reads as a part of the other.
 * None of them when there is nothing to do.
 */
export function dueFacts(due: { soon: number; ended: number; near: boolean }) {
  const facts: { text: string; near: boolean }[] = [];
  if (due.soon > 0) facts.push({ text: `${studentsWord(due.soon)} ${due.soon === 1 ? "ends" : "end"} in ${SOON_DAYS} days`, near: due.near });
  if (due.ended > 0) {
    facts.push(
      due.soon > 0
        ? { text: `${due.ended} ended in the last ${LATELY_DAYS}`, near: false }
        : { text: `${studentsWord(due.ended)} ended in the last ${LATELY_DAYS} days`, near: false }
    );
  }
  return facts;
}

type Person = { id: string; name: string | null; email: string; avatarUpdatedAt: Date | null };

export type DateRow = DatedGrant & {
  /** The list it stands in; null when its date is far off or nothing is unused. */
  group: DateGroup | null;
  student: Person;
  /** Whose hours, when they are a mentor's. */
  mentor: { id: string; name: string } | null;
  /** Unused minutes; zero or less when there is nothing to move. */
  unused: number;
};

/** A row the page lists. */
export type ListedDate = DateRow & { group: DateGroup };

/**
 * Every grant these students hold in this program, with what decides whether
 * its date may move. `rows` is `studentsWithHours` narrowed to this program.
 */
export async function dateRows(
  rows: readonly StudentWithHours[],
  programId: string,
  now: Date
): Promise<DateRow[]> {
  const held = rows.flatMap((row) => {
    const here = row.byProgram.get(programId);
    return here ? [{ row, grants: here.grants }] : [];
  });
  const mentorIds = held.flatMap((h) => h.grants.flatMap((g) => g.mentorId ?? []));
  const exchangeIds = held.flatMap((h) => h.row.enrollments.flatMap((e) => e.exchangeId ?? []));
  const [mentors, exchanges] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(mentorIds)] } } }),
    prisma.programExchange.findMany({
      where: { id: { in: exchangeIds }, toProgramId: programId, status: EXCHANGE_STATUS.OPEN },
      select: { studentId: true, deadline: true },
    }),
  ]);
  const mentorById = new Map(mentors.map((m) => [m.id, m]));
  const exchangeEnds = new Map(exchanges.map((e) => [e.studentId, e.deadline]));

  return held.flatMap(({ row, grants }) => {
    const bankEnds = grants.find((g) => g.isBank)?.deadline ?? null;
    return grants.map((g): DateRow => {
      const mentor = g.mentorId ? mentorById.get(g.mentorId) : undefined;
      const mentorName = mentor ? (mentor.name ?? mentor.email) : null;
      return {
        id: g.id,
        studentId: row.id,
        kind: g.isBank ? "bank" : g.mentorId ? "mentor" : "pool",
        deadline: g.deadline,
        studentArchived: isArchived(row.user),
        mentorRefusal: !mentor
          ? null
          : isArchived(mentor)
            ? archivedMentor(mentorName!)
            : canActAsMentor(mentor)
              ? null
              : `${mentorName} is not a mentor any more. Move this time to another mentor instead.`,
        bankEnds,
        exchangeEnds: exchangeEnds.get(row.id) ?? null,
        group: g.unused > 0 ? dateGroupOf(g.deadline, now) : null,
        student: {
          id: row.id,
          name: row.user.name,
          email: row.user.email,
          avatarUpdatedAt: row.user.avatarUpdatedAt,
        },
        mentor: mentor ? { id: mentor.id, name: mentorName! } : null,
        unused: g.unused,
      };
    });
  });
}

/** What the page lists: unused time that ends within two weeks or has ended. */
export function listedDates(rows: readonly DateRow[]): ListedDate[] {
  const order: DateGroup[] = ["soon", "ended", "earlier"];
  // The day that needs somebody first: the next to end, or the last to have
  // ended. By name inside a day, so a student's rows stand together.
  const name = (r: DateRow) => r.student.name ?? r.student.email;
  const listed = rows.filter((r): r is ListedDate => r.group !== null);
  return listed.sort(
    (a, b) =>
      order.indexOf(a.group) - order.indexOf(b.group) ||
      (a.group === "soon" ? 1 : -1) * (a.deadline.getTime() - b.deadline.getTime()) ||
      name(a).localeCompare(name(b))
  );
}

/**
 * The dates this program uses most from today on, soonest first, as
 * YYYY-MM-DD. Not those of the next two weeks: they are what is being moved.
 */
export function usualDates(
  rows: readonly StudentWithHours[],
  programId: string,
  now: Date,
  most = 3
): string[] {
  const uses = new Map<string, number>();
  for (const row of rows) {
    for (const g of row.byProgram.get(programId)?.grants ?? []) {
      const day = toDateInputValue(g.deadline);
      if (dateGroupOf(g.deadline, now) === null) uses.set(day, (uses.get(day) ?? 0) + 1);
    }
  }
  return [...uses]
    // Once is one student's own date, not a date the program uses.
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, most)
    .map(([day]) => day)
    .sort();
}
