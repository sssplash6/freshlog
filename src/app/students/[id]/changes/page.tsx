import { notFound } from "next/navigation";

import { ChangeLog } from "@/components/change-log";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar } from "@/components/ui/filter-bar";
import { Pagination, parsePage } from "@/components/ui/pagination";
import { PageTitle, READING_WIDTH, Section } from "@/components/ui/section";
import { adminScope, canManageStudent, scopeProgramFilter } from "@/lib/authz";
import { cn } from "@/lib/cn";
import { STUDENT_CHANGE_GROUPS } from "@/lib/constants";
import { requireUser } from "@/lib/dal";
import { readParam, type SearchParams } from "@/lib/filters";
import { prisma } from "@/lib/prisma";
import { readChangeGroup, studentChangeLog } from "@/lib/screens/student-changes";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Changes" };

/** A page of the log. Generous, as the notifications feed is: it is read by scrolling. */
const PER_PAGE = 50;

/**
 * Everything that was changed about one student, and by whom.
 *
 * Asked for by the program admins on 9 December 2026, in these words: a button
 * that shows all the changes, the way Telegram shows a group's recent actions.
 * The student page's History says who changed a grant's hours, in a fold under
 * the grants; it never said who moved a use-by date, and a wrong date was
 * found weeks later with nobody to ask.
 *
 * An address of its own rather than a longer fold, by `Disclosure`'s own rule:
 * it answers a different question from the page it is linked from. That page
 * says how much time is left and until when; this one says how it came to be so.
 *
 * Read by the staff of the student's programs and nobody else, as History is.
 * A mentor who reaches the student gets the student page and not this: who
 * paid what and who was archived when is the program's record.
 */
export default async function StudentChangesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const me = await requireUser();
  const { id } = await params;
  const query = await searchParams;

  const profile = await prisma.studentProfile.findUnique({
    where: { id },
    include: { user: true, enrollments: { select: { programId: true } } },
  });
  // "Not yours" and "does not exist" answer alike.
  if (!profile || !(await canManageStudent(me, profile))) notFound();

  // The reader's programs, not the student's: see `studentChangeLog`.
  const programIds = scopeProgramFilter(await adminScope(me));
  const group = readChangeGroup(readParam(query, "kind"));
  const page = parsePage(readParam(query, "page"));
  const { entries, total, groups } = await studentChangeLog(profile.id, programIds, {
    group,
    page,
    pageSize: PER_PAGE,
  });

  const basePath = `/students/${profile.id}/changes`;
  const name = profile.user.name ?? profile.user.email;
  // A program's name on each row only when the rows could be about more than one.
  const showProgram = new Set(entries.map((e) => e.program?.id).filter(Boolean)).size > 1;
  // A pager only when there is more than one page, as on Notifications.
  const pager =
    total > PER_PAGE ? (
      <Pagination
        basePath={basePath}
        params={query}
        page={page}
        pageSize={PER_PAGE}
        total={total}
        unit="changes"
        className="border-t border-line px-4 py-2 sm:px-5"
      />
    ) : undefined;

  return (
    <div className={cn(READING_WIDTH, "space-y-4")}>
      <PageTitle
        backHref={`/students/${profile.id}`}
        backLabel="Student"
        title="Changes"
        subtitle={name}
      />

      {/* On the page ground above the list, as the feed's chips are. Only the
          groups this student has anything in, and no chips at all for one: a
          filter that can only select everything is a button nobody can guess
          the job of. */}
      {groups.length > 1 && (
        <FilterBar
          basePath={basePath}
          params={query}
          framed={false}
          presets={groups.map((g) => ({
            label: STUDENT_CHANGE_GROUPS[g].label,
            params: { kind: g },
          }))}
        />
      )}

      {entries.length === 0 ? (
        <Section title="Changes">
          <EmptyState framed={false} title="No changes recorded">
            {group
              ? "Nothing of this kind has been changed for them."
              : "Changes to their time, dates, programs and account are listed as they are made."}
          </EmptyState>
        </Section>
      ) : (
        <ChangeLog entries={entries} showProgram={showProgram} footer={pager} />
      )}

      {/* Said once, at the foot, where a reader looking for an older change
          ends up: the hours go back to the beginning, the rest do not. */}
      <p className="px-1 text-xs text-muted-fg">
        Changes to hours are listed from the start. Use-by dates, payments, programs and account
        changes are listed from December 9, 2026.
      </p>
    </div>
  );
}
