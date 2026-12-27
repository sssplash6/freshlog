import "server-only";

import { cache } from "react";

import {
  APDASH_EPOCH,
  apdashConfig,
  apdashHoursBetween,
  type ApdashHours,
} from "@/lib/apdash-client";
import { adminScope, type AdminScope } from "@/lib/authz";
import type { AnalyticsData } from "@/lib/analytics";
import { avatarUrl } from "@/lib/avatar";
import {
  admissionsWindow,
  loggedSessionIds,
  summarizeCohorts,
  withAdmissions,
  type AdmissionsPeriod,
  type CohortSummary,
  type KnownMentor,
} from "@/lib/admissions-math";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import type { User } from "@/generated/prisma/client";

/**
 * The Admissions Program app's cohorts, as Freshlog reads them: who may see
 * them under Programs, and what Analytics adds for them. The arithmetic is in
 * `admissions-math.ts`; this file asks the database and the other app.
 */

/**
 * `ImportedSession.source` for what apdash pushes — `APDASH_SOURCE` in
 * `apdash-import.ts`, spelt out here so reading it does not load the import's
 * whole chain of server actions into every page's nav.
 */
const APDASH_SOURCE = "apdash";

/** SQLite takes a bounded number of `IN (…)` values; ask in pieces well under it. */
const CHUNK = 500;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/**
 * Which of these apdash consultations are already sessions here: pushed by
 * apdash (`ImportedSession`, source "apdash", externalId = loggedSessionId)
 * and logged, so they carry a session. Those are in Freshlog's own figures.
 */
export async function importedLoggedSessions(ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks(ids)) {
    const rows = await prisma.importedSession.findMany({
      where: { source: APDASH_SOURCE, externalId: { in: part }, sessionId: { not: null } },
      select: { externalId: true },
    });
    for (const r of rows) out.add(r.externalId);
  }
  return out;
}

/** Freshlog's people by email, lowercased, for putting apdash hours on their own row. */
async function knownMentors(emails: readonly string[]): Promise<Map<string, KnownMentor>> {
  const out = new Map<string, KnownMentor>();
  for (const part of chunks(emails)) {
    const users = await prisma.user.findMany({
      where: { email: { in: part } },
      select: { id: true, name: true, email: true, avatarUpdatedAt: true },
    });
    for (const u of users) {
      out.set(u.email.toLowerCase(), {
        id: u.id,
        name: u.name?.trim() || u.email,
        avatar: avatarUrl(u),
      });
    }
  }
  return out;
}

/**
 * The Freshlog programs the Admissions Program's consultations land in: the
 * ones APDASH_PROGRAMS names (by id or exact name), and every program an
 * imported consultation was actually logged into. Their admins are the
 * admissions program's admins on this side.
 */
export const admissionsHostPrograms = cache(async (): Promise<string[]> => {
  const named = new Set<string>();
  try {
    const parsed: unknown = JSON.parse(process.env.APDASH_PROGRAMS || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const v of Object.values(parsed)) if (typeof v === "string" && v.trim()) named.add(v.trim());
    }
  } catch {
    // An unreadable map names nothing; the import says so where it is used.
  }
  const ids = new Set<string>();
  if (named.size > 0) {
    const programs = await prisma.program.findMany({
      where: { OR: [{ id: { in: [...named] } }, { name: { in: [...named] } }] },
      select: { id: true },
    });
    for (const p of programs) ids.add(p.id);
  }
  const imported = await prisma.importedSession.findMany({
    where: { source: APDASH_SOURCE, sessionId: { not: null } },
    select: { sessionId: true },
  });
  const sessionIds = imported.flatMap((i) => (i.sessionId ? [i.sessionId] : []));
  for (const part of chunks(sessionIds)) {
    const groups = await prisma.session.groupBy({
      by: ["programId"],
      where: { id: { in: part } },
    });
    for (const g of groups) ids.add(g.programId);
  }
  return [...ids];
});

/**
 * May this reader see the admissions cohorts under Programs? Pure, for tests:
 * a platform admin (every program), or somebody granted one of the Freshlog
 * programs the Admissions Program's consultations land in.
 */
export function scopeSeesAdmissions(scope: AdminScope, hosts: readonly string[]): boolean {
  if (scope === "ALL") return true;
  return hosts.some((id) => scope.has(id));
}

/**
 * The same question for a signed-in person, and false for everybody while the
 * link to the other app is not configured. Asks the database, never apdash.
 */
export const canSeeAdmissionsPrograms = cache(async (user: User): Promise<boolean> => {
  if (!apdashConfig()) return false;
  const scope = await adminScope(user);
  if (scope === "ALL") return true;
  if (scope.size === 0) return false;
  return scopeSeesAdmissions(scope, await admissionsHostPrograms());
});

/** Every hour apdash has counted, from its start to today. Null when it cannot be read. */
export async function admissionsHoursToDate(): Promise<ApdashHours | null> {
  if (!apdashConfig()) return null;
  return apdashHoursBetween(APDASH_EPOCH, programToday());
}

/** The cohorts and what their mentors fulfilled in a period. Null cohorts: apdash did not answer. */
export async function admissionsCohorts(
  period: AdmissionsPeriod
): Promise<{ window: ReturnType<typeof admissionsWindow>; cohorts: CohortSummary[] | null }> {
  const window = admissionsWindow(period, programToday(), APDASH_EPOCH);
  const hours = await apdashHoursBetween(window.from, window.to);
  const imported = await importedLoggedSessions(loggedSessionIds(hours));
  return { window, cohorts: hours ? summarizeCohorts(hours, imported) : null };
}

/**
 * Analytics' school-wide data with the admissions cohorts added, each hour
 * once (`withAdmissions`). Exactly `data` while apdash is not configured or
 * cannot be read.
 */
export async function analyticsWithAdmissions(data: AnalyticsData): Promise<AnalyticsData> {
  const hours = await admissionsHoursToDate();
  if (!hours) return data;
  const emails = new Set<string>();
  for (const p of hours.programs) for (const e of p.entries) if (e.mentor.email) emails.add(e.mentor.email);
  const [imported, known] = await Promise.all([
    importedLoggedSessions(loggedSessionIds(hours)),
    knownMentors([...emails]),
  ]);
  return withAdmissions(data, hours, imported, known);
}
