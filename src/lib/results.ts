import "server-only";

import { cache } from "react";

import { adminScope, scopeCovers, scopeIsEmpty } from "@/lib/authz";
import { DECISIONS, isDecision, type Decision } from "@/lib/applications";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

/**
 * The Results page: every student's SAT, AP scores and admissions decisions,
 * for the staff of the programs that track applications.
 *
 * The same programs and the same readers as the application on a student's
 * page (`applicationAccess`): a program that tracks applications, a staff grant
 * that covers it, and the student's OWN enrollment there — a student visiting
 * on an exchange is another program's, and so are their results.
 */

/** The programs whose results this person reads, by name. Empty for nobody's. */
export const resultsPrograms = cache(
  async (user: User): Promise<{ id: string; name: string }[]> => {
    const scope = await adminScope(user);
    if (scopeIsEmpty(scope)) return [];
    const tracked = await prisma.program.findMany({
      where: { tracksAdmissions: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    return tracked.filter((p) => scopeCovers(scope, p.id));
  }
);

export type ResultRow = {
  profileId: string;
  person: { id: string; name: string | null; email: string; avatarUpdatedAt: Date | null };
  programIds: string[];
  sat: number | null;
  ap: { id: string; subject: string; score: number }[];
  /** Every university on their list, the answered ones with their decision. */
  universities: { id: string; name: string; decision: Decision | null; isPrimary: boolean }[];
  /** Their card's photos, newest — the cover — first. */
  photoIds: string[];
};

/** One student's decisions, counted by answer, with the ones still waiting. */
export function decisionCounts(row: Pick<ResultRow, "universities">) {
  const counts = Object.fromEntries(DECISIONS.map((d) => [d, 0])) as Record<Decision, number>;
  let waiting = 0;
  for (const u of row.universities) {
    if (u.decision) counts[u.decision] += 1;
    else waiting += 1;
  }
  return { ...counts, waiting };
}

/**
 * The students of these programs, each with their results, by name.
 *
 * `programIds` must already be narrowed to what the reader may see — the
 * caller passes `resultsPrograms(user)` or a filter inside it.
 */
export async function resultRows(programIds: readonly string[]): Promise<ResultRow[]> {
  if (programIds.length === 0) return [];
  const profiles = await prisma.studentProfile.findMany({
    where: {
      enrollments: { some: { programId: { in: [...programIds] }, exchangeId: null } },
    },
    select: {
      id: true,
      user: { select: { id: true, name: true, email: true, avatarUpdatedAt: true } },
      enrollments: {
        where: { programId: { in: [...programIds] }, exchangeId: null },
        select: { programId: true },
      },
      application: { select: { sat: true } },
      apScores: { select: { id: true, subject: true, score: true }, orderBy: { subject: "asc" } },
      universities: {
        select: {
          id: true,
          decision: true,
          isPrimary: true,
          university: { select: { name: true } },
        },
        orderBy: { createdAt: "asc" },
      },
      resultPhotos: { select: { id: true }, orderBy: { createdAt: "desc" } },
    },
  });

  return profiles
    .map((p) => ({
      profileId: p.id,
      person: p.user,
      programIds: p.enrollments.map((e) => e.programId),
      sat: p.application?.sat ?? null,
      ap: p.apScores,
      universities: p.universities.map((u) => ({
        id: u.id,
        name: u.university.name,
        decision: isDecision(u.decision) ? u.decision : null,
        isPrimary: u.isPrimary,
      })),
      photoIds: p.resultPhotos.map((ph) => ph.id),
    }))
    .sort((a, b) =>
      (a.person.name ?? a.person.email).localeCompare(b.person.name ?? b.person.email)
    );
}
