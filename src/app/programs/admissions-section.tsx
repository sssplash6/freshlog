import Link from "next/link";

import { ChevronRightIcon } from "@/components/icons";
import { Section } from "@/components/ui/section";
import { admissionsWindow, loggedSessionIds, summarizeCohorts } from "@/lib/admissions-math";
import { importedLoggedSessions } from "@/lib/admissions-programs";
import { APDASH_EPOCH, apdashHoursBetween } from "@/lib/apdash-client";
import { formatDuration } from "@/lib/format";
import { programToday } from "@/lib/when";

/**
 * "Admissions programs" on the Programs index: the Admissions Program app's
 * live cohorts as one group under Freshlog's own programs, each a way into
 * `/programs/admissions`, with what its mentors fulfilled in the last 30 days.
 *
 * Streamed in under its own Suspense boundary by the caller, so the index
 * never waits on the other app; when that app cannot be read the group still
 * leads to its page, which says so.
 */
export async function AdmissionsSection() {
  const window = admissionsWindow("30", programToday(), APDASH_EPOCH);
  const hours = await apdashHoursBetween(window.from, window.to);
  const imported = await importedLoggedSessions(loggedSessionIds(hours));
  const live = hours ? summarizeCohorts(hours, imported).filter((c) => !c.archived) : [];

  return (
    <Section
      title={
        <Link href="/programs/admissions" transitionTypes={["nav-forward"]} className="hover:text-brand">
          Admissions programs
        </Link>
      }
      count={hours ? live.length : undefined}
      caption="Fulfilled in the last 30 days"
    >
      <ul className="divide-y divide-line">
        {live.map((c) => (
          <li key={c.id}>
            <Link
              href={`/programs/admissions?cohort=${encodeURIComponent(c.id)}&period=30`}
              transitionTypes={["nav-forward"]}
              className="group flex min-h-11 items-center gap-3 px-4 py-3 transition-colors hover:bg-fill/60 sm:px-5"
            >
              <span className="min-w-0 flex-1">
                <span className="block min-w-0 truncate text-body font-medium text-ink">{c.name}</span>
                <span className="block text-xs text-muted-fg">
                  {c.students} {c.students === 1 ? "student" : "students"} · {c.mentors}{" "}
                  {c.mentors === 1 ? "mentor" : "mentors"}
                </span>
              </span>
              <span className="shrink-0 text-body font-semibold tabular-nums text-ink">
                {c.minutes > 0 ? formatDuration(c.minutes) : <span className="font-normal text-muted-fg">—</span>}
              </span>
              <ChevronRightIcon className="h-4 w-4 shrink-0 text-muted-fg" />
            </Link>
          </li>
        ))}
        <li>
          <Link
            href="/programs/admissions"
            transitionTypes={["nav-forward"]}
            className="group flex min-h-11 items-center gap-3 px-4 py-3 text-body text-brand transition-colors hover:bg-fill/60 sm:px-5"
          >
            <span className="min-w-0 flex-1">
              {hours ? "All cohorts, any period" : "The Admissions Program app didn't answer. Open the page to retry."}
            </span>
            <ChevronRightIcon className="h-4 w-4 shrink-0" />
          </Link>
        </li>
      </ul>
    </Section>
  );
}
