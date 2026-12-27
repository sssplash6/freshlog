import "server-only";

import { cache } from "react";

import { adminScope, adminWriteScope, scopeCovers, scopeIsEmpty } from "@/lib/authz";
import { isDecision } from "@/lib/applications";
import { prisma } from "@/lib/prisma";
import {
  isResultCategory,
  mergeResults,
  parseCategories,
  type ResultCategory,
  type ResultItem,
  type ResultLine,
} from "@/lib/result-kinds";
import type { User } from "@/generated/prisma/client";

/**
 * The Results page: what the students of a program came out with — university
 * answers, exam scores, publications and extra-curricular results — for that
 * program's staff.
 *
 * Every program records results; each chooses WHICH kinds
 * (`Program.resultCategories`), and a program that has unticked all four has
 * no Results. A result names its program, so a reader gets the results of the
 * programs their grants cover and of nobody else's — and only for a student's
 * OWN enrollment there: a student visiting on an exchange is another program's,
 * and so are their results.
 *
 * Two places hold results, and the card shows them as one list:
 *
 *   - `StudentResult` rows, entered by staff or reported by the student;
 *   - in a program that tracks applications, the application itself — its SAT,
 *     its AP scores and each university's decision — read from where the
 *     student's page writes them, never copied.
 */

export type ResultsProgram = {
  id: string;
  name: string;
  archived: boolean;
  /** The kinds of result this program records. Never empty here. */
  categories: ResultCategory[];
  tracksAdmissions: boolean;
  /** May this reader change results here — an ADMIN grant, not a read one. */
  writable: boolean;
};

/** The programs whose results this person reads: live ones by name, then archived. */
export const resultsPrograms = cache(async (user: User): Promise<ResultsProgram[]> => {
  const scope = await adminScope(user);
  if (scopeIsEmpty(scope)) return [];
  const [programs, writeScope] = await Promise.all([
    prisma.program.findMany({
      where: { resultCategories: { not: "" }, ...(scope === "ALL" ? {} : { id: { in: [...scope] } }) },
      select: {
        id: true,
        name: true,
        status: true,
        resultCategories: true,
        tracksAdmissions: true,
      },
      orderBy: { name: "asc" },
    }),
    adminWriteScope(user),
  ]);
  return programs
    .map((p) => ({
      id: p.id,
      name: p.name,
      archived: p.status === "ARCHIVED",
      categories: parseCategories(p.resultCategories),
      tracksAdmissions: p.tracksAdmissions,
      writable: scopeCovers(writeScope, p.id),
    }))
    .filter((p) => p.categories.length > 0)
    .sort((a, b) => Number(a.archived) - Number(b.archived));
});

export type ResultCardData = {
  profileId: string;
  person: { id: string; name: string | null; email: string; avatarUpdatedAt: Date | null };
  /** Their own programs among the ones asked for. */
  programIds: string[];
  lines: ResultLine[];
  /**
   * Their application, where one of those programs tracks applications: the
   * program its SAT, AP scores and decisions are shown under, and the year
   * the decisions are for.
   */
  application: { programId: string; entryYear: number | null; writable: boolean } | null;
  /** Their card's photos, newest — the cover — first. Application readers only. */
  photoIds: string[];
};

/**
 * The students of these programs, each with their results, by name.
 *
 * `programs` must already be narrowed to what the reader may see — the caller
 * passes `resultsPrograms(user)` or a filter inside it. `studentId` narrows it
 * to one student's card (the app's student page), the same card the board draws.
 */
export async function resultCards(
  programs: readonly ResultsProgram[],
  studentId?: string
): Promise<ResultCardData[]> {
  if (programs.length === 0) return [];
  const ids = programs.map((p) => p.id);
  const byId = new Map(programs.map((p) => [p.id, p]));
  const ownHere = { programId: { in: ids }, exchangeId: null };

  const profiles = await prisma.studentProfile.findMany({
    where: { ...(studentId ? { id: studentId } : {}), enrollments: { some: ownHere } },
    select: {
      id: true,
      user: { select: { id: true, name: true, email: true, avatarUpdatedAt: true } },
      enrollments: { where: ownHere, select: { programId: true } },
      results: {
        where: { programId: { in: ids } },
        orderBy: { createdAt: "asc" },
      },
      // The application's own results. Read for everybody and used only for
      // a student in a program that tracks applications — decided below.
      application: { select: { sat: true, entryYear: true } },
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
    .map((p) => {
      const programIds = p.enrollments.map((e) => e.programId);
      const items: ResultItem[] = [];

      for (const r of p.results) {
        // A kind the program has since stopped recording is kept, not shown.
        if (!isResultCategory(r.category) || !byId.get(r.programId)?.categories.includes(r.category)) continue;
        // A row outlives the enrollment it was entered under; its results do not follow.
        if (!programIds.includes(r.programId)) continue;
        items.push({
          id: r.id,
          source: r.byStudent ? "STUDENT" : "STAFF",
          programId: r.programId,
          category: r.category,
          title: r.title,
          detail: r.detail,
          outcome: r.outcome,
          score: r.score,
          year: r.attendanceYear,
          fullAid: r.fullAid,
          link: r.link,
          testimonial: r.testimonial,
        });
      }

      // The application belongs to the program that tracks it. Where two of
      // theirs do, the one this reader can change stands for both.
      const trackers = programIds
        .map((id) => byId.get(id))
        .filter((prog): prog is ResultsProgram => !!prog?.tracksAdmissions);
      const home = trackers.find((prog) => prog.writable) ?? trackers[0] ?? null;
      const entryYear = p.application?.entryYear ?? null;
      if (home) {
        const blank = { programId: home.id, detail: null, fullAid: false, link: null, testimonial: null };
        if (home.categories.includes("EXAM")) {
          if (p.application?.sat != null) {
            items.push({
              ...blank,
              id: "sat",
              source: "SAT",
              category: "EXAM",
              title: "SAT",
              outcome: null,
              score: String(p.application.sat),
              year: null,
            });
          }
          for (const ap of p.apScores) {
            items.push({
              ...blank,
              id: ap.id,
              source: "AP",
              category: "EXAM",
              title: `AP ${ap.subject}`,
              outcome: null,
              score: String(ap.score),
              year: null,
            });
          }
        }
        if (home.categories.includes("UNIVERSITY")) {
          for (const u of p.universities) {
            items.push({
              ...blank,
              id: u.id,
              source: "LIST",
              category: "UNIVERSITY",
              title: u.university.name,
              outcome: isDecision(u.decision) ? u.decision : null,
              score: null,
              year: entryYear,
              isPrimary: u.isPrimary,
            });
          }
        }
      }

      return {
        profileId: p.id,
        person: p.user,
        programIds,
        lines: mergeResults(items),
        application: home ? { programId: home.id, entryYear, writable: home.writable } : null,
        photoIds: home ? p.resultPhotos.map((ph) => ph.id) : [],
      };
    })
    .sort((a, b) =>
      (a.person.name ?? a.person.email).localeCompare(b.person.name ?? b.person.email)
    );
}

export type ReportProgram = { id: string; name: string; categories: ResultCategory[] };

/**
 * The programs a student may report a result to, each with the kinds it asks
 * for: their own live programs (a visit is not one) where an admin has said
 * students report something. Empty for most students, and then there is no
 * Results item in their menu.
 */
export const reportPrograms = cache(
  async (userId: string): Promise<{ profileId: string; programs: ReportProgram[] } | null> => {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        enrollments: {
          where: { exchangeId: null, program: { status: "ACTIVE", studentResultCategories: { not: "" } } },
          select: {
            program: {
              select: { id: true, name: true, resultCategories: true, studentResultCategories: true },
            },
          },
        },
      },
    });
    if (!profile) return null;
    const programs = profile.enrollments
      .map(({ program }) => ({
        id: program.id,
        name: program.name,
        categories: studentCategories(program),
      }))
      .filter((p) => p.categories.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
    return { profileId: profile.id, programs };
  }
);

/** What a student has sent, newest first: their own reports, and nothing staff recorded. */
export async function ownReports(profileId: string) {
  return prisma.studentResult.findMany({
    where: { studentId: profileId, byStudent: true },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      category: true,
      title: true,
      detail: true,
      outcome: true,
      score: true,
      attendanceYear: true,
      fullAid: true,
      testimonial: true,
      program: { select: { name: true } },
    },
  });
}

/** The kinds a program's students may report: asked for, and still recorded. */
export function studentCategories(program: {
  resultCategories: string;
  studentResultCategories: string;
}): ResultCategory[] {
  const recorded = parseCategories(program.resultCategories);
  return parseCategories(program.studentResultCategories).filter((c) => recorded.includes(c));
}
