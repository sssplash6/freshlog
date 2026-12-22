import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import type { ApiAdmissions } from "@/lib/api/v1/types";
import { admissionsWindow, loggedSessionIds, readAdmissionsPeriod, summarizeCohorts, ADMISSIONS_PERIODS } from "@/lib/admissions-math";
import { canSeeAdmissionsPrograms, importedLoggedSessions } from "@/lib/admissions-programs";
import { APDASH_EPOCH, apdashHoursBetween, apdashPublicUrl } from "@/lib/apdash-client";
import { getCurrentUser } from "@/lib/dal";
import { programToday } from "@/lib/when";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Programs > Admissions programs, as the website's page reads it
 * (src/app/programs/admissions/page.tsx): the other app's cohorts and the
 * hours their mentors fulfilled in the period, every cohort at once (the app
 * picks one). The same readers, the same 404 for everybody else and while the
 * apps are not linked; the other app not answering is an answer, `answered`
 * false, as the page's callout is. Read-only: a cohort is run over there.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  if (!(await canSeeAdmissionsPrograms(user))) return refused("Not found.", 404);
  const url = apdashPublicUrl();
  if (!url) return refused("Not found.", 404);

  const period = readAdmissionsPeriod(new URL(request.url).searchParams.get("period"));
  const window = admissionsWindow(period, programToday(), APDASH_EPOCH);
  const hours = await apdashHoursBetween(window.from, window.to);
  const imported = await importedLoggedSessions(loggedSessionIds(hours));
  return ok({
    url,
    period,
    periods: ADMISSIONS_PERIODS.map((key) => ({ key, label: admissionsWindow(key, window.to, APDASH_EPOCH).label })),
    phrase: window.phrase,
    answered: hours !== null,
    cohorts: (hours ? summarizeCohorts(hours, imported) : []).map((c) => ({
      id: c.id,
      name: c.name,
      archived: c.archived,
      students: c.students,
      mentors: c.mentors,
      weekCount: c.weekCount,
      minutes: c.minutes,
      alsoInFreshlog: c.alsoInFreshlog,
      byMentor: c.byMentor.map((m) => ({ name: m.name, seated: m.seated, classes: m.classes, consultations: m.consultations, minutes: m.minutes })),
    })),
  } satisfies ApiAdmissions);
}
