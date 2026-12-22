import { parsePage } from "@/components/ui/pagination";
import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import type { StudentChanges } from "@/lib/api/v1/types";
import { adminScope, canManageStudent, scopeProgramFilter } from "@/lib/authz";
import { STUDENT_CHANGE_GROUPS } from "@/lib/constants";
import { getCurrentUser } from "@/lib/dal";
import { toDateInputValue } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { readChangeGroup, studentChangeLog } from "@/lib/screens/student-changes";
import { programWallClock } from "@/lib/when";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/** A page of the log, as the website's. */
const PER_PAGE = 50;

const person = (p: { id: string; name: string | null; email: string } | null) =>
  p ? { id: p.id, name: p.name ?? p.email } : null;

/**
 * A student's change log, as the website's /students/:id/changes reads it
 * (`studentChangeLog`): for whoever manages them, the reader's programs' rows
 * and the ones about the person. "Not yours" and "does not exist" answer
 * alike. `?type=` is the website's `?kind=` filter, by its four groups.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const { id } = await params;
  const profile = await prisma.studentProfile.findUnique({
    where: { id },
    include: { user: true, enrollments: { select: { programId: true } } },
  });
  if (!profile || !(await canManageStudent(user, profile))) return refused("Not found.", 404);

  const query = new URL(request.url).searchParams;
  const type = readChangeGroup(query.get("type") ?? "") ?? null;
  const page = parsePage(query.get("page") ?? undefined);
  const programIds = scopeProgramFilter(await adminScope(user));
  const { entries, total, groups } = await studentChangeLog(profile.id, programIds, {
    group: type ?? undefined,
    page,
    pageSize: PER_PAGE,
  });

  return ok({
    student: { id: profile.id, name: profile.user.name ?? profile.user.email },
    types: groups.map((key) => ({ key, label: STUDENT_CHANGE_GROUPS[key].label })),
    type,
    entries: entries.map((e) => {
      const wall = programWallClock(e.at);
      return {
        id: e.id,
        at: e.at.toISOString(),
        day: toDateInputValue(wall),
        time: `${String(wall.getUTCHours()).padStart(2, "0")}:${String(wall.getUTCMinutes()).padStart(2, "0")}`,
        kind: e.kind,
        by: person(e.by),
        program: e.program,
        mentor: person(e.mentor),
        bank: e.bank,
        subject: e.subject,
        from: e.from,
        to: e.to,
      };
    }),
    page,
    pages: Math.max(1, Math.ceil(total / PER_PAGE)),
    total,
  } satisfies StudentChanges);
}
