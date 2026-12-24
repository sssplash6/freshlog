import "server-only";

import { ASSIGNMENT_PROGRESS, SESSION_STATUS } from "@/lib/constants";
import { toDateInputValue } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { RECAP_YEAR, recapFigures, type RecapFigures, type RecapSide } from "@/lib/recap";
import type { User } from "@/generated/prisma/client";

/** Held and attended this year. A missed meeting is nobody's highlight. */
const HELD = {
  status: SESSION_STATUS.ACTIVE,
  attended: true,
  date: { gte: new Date(Date.UTC(RECAP_YEAR, 0, 1)), lt: new Date(Date.UTC(RECAP_YEAR + 1, 0, 1)) },
};

export type RecapPerson = { id: string; name: string; avatarUpdatedAt: Date | null };
export type School = {
  sessions: number;
  hours: number;
  students: number;
  mentors: number;
  biggest: { day: string; sessions: number } | null;
};
export type Recap = {
  side: RecapSide;
  firstName: string | null;
  /** Null for somebody with too few sessions: they get the school's page. */
  mine: RecapFigures | null;
  /** The people in `mine`, by id, and nobody else. */
  people: Record<string, RecapPerson>;
  school: School;
};

const PERSON = { select: { id: true, name: true, email: true, avatarUpdatedAt: true } } as const;

/**
 * The reader's own year, and only their own: every row is asked for by the
 * reader's id, on whichever side of the meeting they sat.
 */
export async function recapFor(user: User, side: RecapSide): Promise<Recap> {
  const [rows, done, school] = await Promise.all([
    prisma.session.findMany({
      where: { ...HELD, ...(side === "mentor" ? { mentorId: user.id } : { student: { userId: user.id } }) },
      select: {
        date: true,
        minutes: true,
        programId: true,
        mentor: PERSON,
        student: { select: { user: PERSON } },
        assignment: { select: { purpose: true } },
      },
    }),
    side === "student"
      ? prisma.assignment.count({ where: { student: { userId: user.id }, progress: ASSIGNMENT_PROGRESS.DONE } })
      : 0,
    schoolYear(),
  ]);

  const people: Recap["people"] = {};
  const mine = recapFigures(
    side,
    rows.map((r) => {
      const { email, name, ...rest } = side === "mentor" ? r.student.user : r.mentor;
      people[rest.id] = { ...rest, name: name?.trim() || email };
      return {
        day: toDateInputValue(r.date),
        minutes: r.minutes,
        person: rest.id,
        program: r.programId,
        purpose: r.assignment?.purpose ?? null,
      };
    }),
    done
  );
  return { side, firstName: user.name?.trim().split(/\s+/)[0] ?? null, mine, people: mine ? people : {}, school };
}

/** The whole school's year: counts, and no names. */
async function schoolYear(): Promise<School> {
  const [total, byDay, students, mentors] = await Promise.all([
    prisma.session.aggregate({ where: HELD, _count: true, _sum: { minutes: true } }),
    prisma.session.groupBy({ by: ["date"], where: HELD, _count: true, orderBy: { _count: { date: "desc" } }, take: 1 }),
    prisma.session.groupBy({ by: ["studentId"], where: HELD }),
    prisma.session.groupBy({ by: ["mentorId"], where: HELD }),
  ]);
  return {
    sessions: total._count,
    hours: Math.floor((total._sum.minutes ?? 0) / 60),
    students: students.length,
    mentors: mentors.length,
    biggest: byDay[0] ? { day: toDateInputValue(byDay[0].date), sessions: byDay[0]._count } : null,
  };
}
