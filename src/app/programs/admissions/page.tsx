import Link from "next/link";
import { notFound } from "next/navigation";

import { ArrowUpRightIcon, LayersIcon, UsersIcon } from "@/components/icons";
import { buttonClasses } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { EmptyState } from "@/components/ui/empty-state";
import { PageTitle, Section } from "@/components/ui/section";
import { StatStrip } from "@/components/ui/stat-strip";
import { StatusChip } from "@/components/ui/status-chip";
import { TabLinks } from "@/components/ui/segmented";
import { FILL_CELL, Table, Td, Tr, type Column } from "@/components/ui/table";
import {
  admissionsWindow,
  loggedSessionIds,
  readAdmissionsPeriod,
  summarizeCohorts,
  ADMISSIONS_PERIODS,
  type AdmissionsPeriod,
  type CohortSummary,
} from "@/lib/admissions-math";
import { canSeeAdmissionsPrograms, importedLoggedSessions } from "@/lib/admissions-programs";
import { APDASH_EPOCH, apdashHoursBetween, apdashPublicUrl } from "@/lib/apdash-client";
import { adminScope } from "@/lib/authz";
import { requireAdminAccess } from "@/lib/dal";
import { readParam, type SearchParams } from "@/lib/filters";
import { formatDuration } from "@/lib/format";
import { programToday } from "@/lib/when";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Admissions programs" };

/**
 * The Admissions Program app's cohorts, read from that app (asked for on 7
 * December 2026: "copy the same layout for the admissions program so that an
 * admin like Valera can take a look at how many hours are being fulfilled").
 *
 * Laid out as a leveled program is — Research's Emerging, Advanced and
 * Frontiers — with the cohorts where the levels are: one tab for all of them,
 * one per cohort. Read-only: a cohort is not a Freshlog program, holds no
 * grant here, and is run in the other app, which the title's button opens.
 *
 * The figures are apdash's own "Hours fulfilled", whole: a class counts for
 * each of its teachers, a conducted consultation for its mentor. Consultations
 * logged there are also pushed here as sessions, so the hint says how much of
 * the figure Freshlog's own programs already hold — Analytics counts those
 * once (`admissions-math.ts`).
 *
 * Who reads it: a platform admin, and the admins of the Freshlog program the
 * admissions consultations land in (`canSeeAdmissionsPrograms`). Everyone
 * else, and everyone while the apps are not linked, gets a 404.
 */
export default async function AdmissionsProgramsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const user = await requireAdminAccess();
  if (!(await canSeeAdmissionsPrograms(user))) notFound();
  const publicUrl = apdashPublicUrl();
  if (!publicUrl) notFound();

  const params = await searchParams;
  const period = readAdmissionsPeriod(readParam(params, "period"));
  const chosen = readParam(params, "cohort");
  const window = admissionsWindow(period, programToday(), APDASH_EPOCH);

  const scope = await adminScope(user);
  const toIndex = scope === "ALL" || scope.size > 1;

  const hours = await apdashHoursBetween(window.from, window.to);
  const imported = await importedLoggedSessions(loggedSessionIds(hours));
  const cohorts = hours ? summarizeCohorts(hours, imported) : [];
  const cohort = chosen ? cohorts.find((c) => c.id === chosen) : undefined;

  const base = "/programs/admissions";
  const href = (next: { cohort?: string | null; period?: AdmissionsPeriod }) => {
    const q = new URLSearchParams();
    const c = next.cohort === undefined ? chosen : next.cohort;
    const p = next.period ?? period;
    if (c) q.set("cohort", c);
    if (p !== "all") q.set("period", p);
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };

  return (
    <div className="space-y-4">
      <PageTitle
        backHref={toIndex ? "/programs" : "/admin"}
        backLabel={toIndex ? "Programs" : "Home"}
        title={cohort ? cohort.name : "Admissions programs"}
        subtitle={
          cohort
            ? "A cohort of the Admissions Program app. Run there, read here."
            : "The Admissions Program app's cohorts and the hours their mentors fulfilled. Run there, read here."
        }
        actions={
          // Same tab: it is the other half of one product, like the switch.
          <a href={publicUrl} className={buttonClasses("secondary", "md")}>
            Open in Admissions Program
            <ArrowUpRightIcon className="h-4 w-4" />
          </a>
        }
      />

      {!hours ? (
        <Callout tone="warn" title="The Admissions Program app didn't answer.">
          {"Its hours can't be shown right now. Try again in a few minutes."}
        </Callout>
      ) : cohorts.length === 0 ? (
        <EmptyState title="No cohorts yet">
          The Admissions Program app has none to show.
        </EmptyState>
      ) : (
        <>
          <TabLinks
            label="Cohorts"
            items={[
              { href: href({ cohort: null }), label: "All cohorts", count: cohorts.length },
              ...cohorts.map((c) => ({ href: href({ cohort: c.id }), label: c.name })),
            ]}
          />
          <TabLinks
            label="Period"
            items={ADMISSIONS_PERIODS.map((p) => ({
              href: href({ period: p }),
              label: admissionsWindow(p, window.to, APDASH_EPOCH).label,
            }))}
          />
          {chosen && !cohort ? (
            <EmptyState title="No such cohort">
              It may have been removed in the Admissions Program app.
            </EmptyState>
          ) : cohort ? (
            <CohortView cohort={cohort} phrase={window.phrase} />
          ) : (
            <AllCohorts cohorts={cohorts} phrase={window.phrase} href={(id) => href({ cohort: id })} />
          )}
        </>
      )}
    </div>
  );
}

/** "12h fulfilled to date", and how much of it Freshlog already holds. */
function hintOf(minutes: number, alsoInFreshlog: number, phrase: string): string {
  const head = `Fulfilled ${phrase}`;
  return alsoInFreshlog > 0
    ? `${head} · ${formatDuration(alsoInFreshlog)} of it is consultations also logged in Freshlog`
    : head;
}

function AllCohorts({
  cohorts,
  phrase,
  href,
}: {
  cohorts: CohortSummary[];
  phrase: string;
  href: (id: string) => string;
}) {
  const minutes = cohorts.reduce((sum, c) => sum + c.minutes, 0);
  const also = cohorts.reduce((sum, c) => sum + c.alsoInFreshlog, 0);
  const active = cohorts.filter((c) => !c.archived);
  const columns: Column[] = [
    { label: "Cohort" },
    { label: "Students", align: "right" },
    { label: "Mentors", align: "right" },
    { label: "Hours fulfilled", align: "right", emphasis: "key" },
  ];
  return (
    <>
      <StatStrip
        lead={{
          label: "Hours fulfilled",
          value: minutes > 0 ? formatDuration(minutes) : "—",
          tone: minutes > 0 ? "hours" : "muted",
          hint: hintOf(minutes, also, phrase),
        }}
        items={[
          { label: "Active cohorts", value: String(active.length), icon: <LayersIcon className="h-4 w-4" /> },
          {
            label: "Students in them",
            value: String(active.reduce((sum, c) => sum + c.students, 0)),
            icon: <UsersIcon className="h-4 w-4" />,
          },
        ]}
      />
      <Table columns={columns} label="Admissions programs">
        {cohorts.map((c) => (
          <Tr key={c.id}>
            <Td className={FILL_CELL}>
              <span className="flex min-w-0 items-center gap-2">
                <Link
                  href={href(c.id)}
                  scroll={false}
                  className="flex min-h-11 min-w-0 items-center font-semibold text-ink hover:text-brand sm:min-h-0"
                >
                  <span className="min-w-0 truncate">{c.name}</span>
                </Link>
                {c.archived && <StatusChip severity="neutral">Archived</StatusChip>}
              </span>
            </Td>
            <Td align="right" label="Students" className="tabular-nums">
              {c.students}
            </Td>
            <Td align="right" label="Mentors" className="tabular-nums">
              {c.mentors}
            </Td>
            <Td align="right" label="Hours fulfilled" tone="key" className="tabular-nums">
              {c.minutes > 0 ? formatDuration(c.minutes) : <span className="text-muted-fg">—</span>}
            </Td>
          </Tr>
        ))}
      </Table>
    </>
  );
}

function CohortView({ cohort, phrase }: { cohort: CohortSummary; phrase: string }) {
  const columns: Column[] = [
    { label: "Mentor" },
    { label: "Classes", align: "right" },
    { label: "Consultations", align: "right" },
    { label: "Hours fulfilled", align: "right", emphasis: "key" },
  ];
  return (
    <>
      <StatStrip
        lead={{
          label: "Hours fulfilled",
          value: cohort.minutes > 0 ? formatDuration(cohort.minutes) : "—",
          tone: cohort.minutes > 0 ? "hours" : "muted",
          hint: hintOf(cohort.minutes, cohort.alsoInFreshlog, phrase),
        }}
        items={[
          { label: "Students", value: String(cohort.students), icon: <UsersIcon className="h-4 w-4" /> },
          {
            label: cohort.archived ? "Status" : "Weeks",
            value: cohort.archived ? "Archived" : cohort.weekCount != null ? String(cohort.weekCount) : "—",
            icon: <LayersIcon className="h-4 w-4" />,
          },
        ]}
      />
      <Section title="Mentors" count={cohort.byMentor.length}>
        {cohort.byMentor.length === 0 ? (
          <EmptyState framed={false} title="Nobody is seated on this cohort yet" />
        ) : (
          <Table columns={columns} label="Hours fulfilled per mentor" framed={false}>
            {cohort.byMentor.map((m) => (
              <Tr key={m.key}>
                <Td className={FILL_CELL}>
                  <span className="block min-w-0 truncate font-medium text-ink">{m.name}</span>
                  {!m.seated && <span className="block text-xs text-muted-fg">No longer on this cohort</span>}
                </Td>
                <Td align="right" label="Classes" className="tabular-nums">
                  {m.classes || <span className="text-muted-fg">—</span>}
                </Td>
                <Td align="right" label="Consultations" className="tabular-nums">
                  {m.consultations || <span className="text-muted-fg">—</span>}
                </Td>
                <Td align="right" label="Hours fulfilled" tone="key" className="tabular-nums">
                  {m.minutes > 0 ? formatDuration(m.minutes) : <span className="text-muted-fg">—</span>}
                </Td>
              </Tr>
            ))}
          </Table>
        )}
      </Section>
    </>
  );
}
