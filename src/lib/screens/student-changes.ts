import "server-only";

import {
  STUDENT_CHANGE,
  STUDENT_CHANGE_GROUPS,
  type StudentChangeGroup,
} from "@/lib/constants";
import { banksIn } from "@/lib/hours";
import { prisma } from "@/lib/prisma";

/**
 * A student's change log, read once for `/students/[id]/changes`: everything
 * somebody changed about them, latest at the top, the way a Telegram group
 * lists its admins' recent actions.
 *
 * Two tables, read as one list. `HourAllotmentChange` has recorded every
 * change to a grant's minutes since the first week; `StudentChange` records
 * the rest from 9 December 2026 (use-by dates, what was paid, programs, the
 * person's own details, their account). The older table is not copied into
 * the newer one: a dozen writers already keep it, and the student page's
 * History and the app both read it as it is.
 *
 * WHAT A READER MAY SEE is the reader's programs, not the student's. A row
 * names the program it happened in, and `programIds` is every program the
 * reader has a grant in (undefined for a platform admin, who reads them all).
 * So an admin of Global Admissions opening a student who also studies in the
 * Master's Program reads Global Admissions' changes and none of the other's,
 * the rule the rest of the page keeps; and a program the student has since
 * left is still in the list for its own admins, which a filter by the
 * student's present enrollments would have dropped. A row with no program is
 * about the person (a name, a sign-in, an archive) and is read by everybody
 * who may open them.
 */

type Person = {
  id: string;
  name: string | null;
  email: string;
  avatarUpdatedAt: Date | null;
};

export type StudentChangeEntry = {
  /** Unique across both tables. */
  id: string;
  at: Date;
  /** One of STUDENT_CHANGE; a string, so a kind this build does not know still reads. */
  kind: string;
  /** Who did it; null for the app itself or an account since deleted. */
  by: Person | null;
  program: { id: string; name: string; colorIndex: number } | null;
  mentor: Person | null;
  /** With no mentor: is the time the student's hour bank, rather than unassigned time? */
  bank: boolean;
  /** A task's title. */
  subject: string | null;
  /** Before and after, as stored: minutes, YYYY-MM-DD, a number, or words. */
  from: string | null;
  to: string | null;
};

const person = { select: { id: true, name: true, email: true, avatarUpdatedAt: true } } as const;
const program = { select: { id: true, name: true, colorIndex: true, hourBank: true } } as const;

const GROUPS = Object.keys(STUDENT_CHANGE_GROUPS) as StudentChangeGroup[];

/** `?kind=` as a group, or undefined for anything else: a param only narrows. */
export function readChangeGroup(raw: string): StudentChangeGroup | undefined {
  return GROUPS.find((g) => g === raw);
}

export async function studentChangeLog(
  studentId: string,
  /** The reader's programs; undefined reads every program's. */
  programIds: readonly string[] | undefined,
  { group, page, pageSize }: { group?: StudentChangeGroup; page: number; pageSize: number }
): Promise<{
  entries: StudentChangeEntry[];
  /** Rows the filter matches, across every page. */
  total: number;
  /** The groups this student has anything in, for the filter's chips. */
  groups: StudentChangeGroup[];
}> {
  const inPrograms = programIds ? { programId: { in: [...programIds] } } : {};
  const hoursWhere = { studentId, ...inPrograms };
  const restScope = {
    studentId,
    ...(programIds ? { OR: [{ programId: null }, inPrograms] } : {}),
  };
  const kinds: readonly string[] | undefined = group
    ? STUDENT_CHANGE_GROUPS[group].kinds
    : undefined;
  const wantsHours = !kinds || kinds.includes(STUDENT_CHANGE.HOURS);
  const restWhere = { ...restScope, ...(kinds ? { kind: { in: [...kinds] } } : {}) };

  // The two tables are paged as one list: the first `page` pages of each are
  // enough to hold the first `page` pages of both, whichever way they interleave.
  const upTo = page * pageSize;
  const [hours, rest, hoursTotal, restTotal, byKind, banks] = await Promise.all([
    wantsHours
      ? prisma.hourAllotmentChange.findMany({
          where: hoursWhere,
          include: { mentor: person, changedBy: person, program },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: upTo,
        })
      : Promise.resolve([]),
    prisma.studentChange.findMany({
      where: restWhere,
      include: { mentor: person, changedBy: person, program },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: upTo,
    }),
    // Counted without the filter as well as with it: a chip is offered for
    // what the student has, not for what the current chip left on the page.
    prisma.hourAllotmentChange.count({ where: hoursWhere }),
    prisma.studentChange.count({ where: restWhere }),
    prisma.studentChange.groupBy({ by: ["kind"], where: restScope, _count: true }),
    // Where their time is a bank: the program offers them, or they still hold
    // one from when it did (`banksIn`). A row with no mentor is the bank there
    // and the unassigned time everywhere else, as the page's History reads it.
    prisma.hourAllocation.findMany({
      where: { studentId, isBank: true },
      select: { programId: true },
    }),
  ]);

  const holdsBank = new Set(banks.map((b) => b.programId));
  const bankIn = (p: { id: string; hourBank: boolean } | null) =>
    p !== null && banksIn(p, holdsBank.has(p.id));
  const ref = (p: { id: string; name: string; colorIndex: number } | null) =>
    p ? { id: p.id, name: p.name, colorIndex: p.colorIndex } : null;

  const entries: StudentChangeEntry[] = [
    ...hours.map((c) => ({
      id: `h:${c.id}`,
      at: c.createdAt,
      kind: STUDENT_CHANGE.HOURS as string,
      by: c.changedBy,
      program: ref(c.program),
      mentor: c.mentor,
      bank: !c.mentor && bankIn(c.program),
      subject: null,
      from: String(c.oldMinutes),
      to: String(c.newMinutes),
    })),
    ...rest.map((c) => ({
      id: `c:${c.id}`,
      at: c.createdAt,
      kind: c.kind,
      by: c.changedBy,
      program: ref(c.program),
      mentor: c.mentor,
      bank: !c.mentor && bankIn(c.program),
      subject: c.subject,
      from: c.oldValue,
      to: c.newValue,
    })),
  ]
    // The id breaks a tie, so two rows written in one transaction keep one
    // order from page to page.
    .sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1))
    .slice(upTo - pageSize, upTo);

  const present = new Set(byKind.map((k) => k.kind));
  if (hoursTotal > 0) present.add(STUDENT_CHANGE.HOURS);
  const groups = GROUPS.filter((g) =>
    STUDENT_CHANGE_GROUPS[g].kinds.some((k) => present.has(k))
  );

  return {
    entries,
    total: (wantsHours ? hoursTotal : 0) + restTotal,
    groups,
  };
}
