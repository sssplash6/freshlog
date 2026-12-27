import { StudentsTable } from "@/components/students-table";
import { CreateLink } from "@/components/create-link";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar } from "@/components/ui/filter-bar";
import { PAGE_SIZE, Pagination } from "@/components/ui/pagination";
import { PageTitle } from "@/components/ui/section";
import { adminScope, adminWriteScope, scopeCovers } from "@/lib/authz";
import { canActAsMentor, PROGRAM_STATUS } from "@/lib/constants";
import { requireUser } from "@/lib/dal";
import {
  activeFilterCount,
  filterSummary,
  readParam,
  type SearchParams,
} from "@/lib/filters";
import { homeFor, profileOf } from "@/lib/profile";
import { redirect } from "next/navigation";
import { SORTS, studentsRoster } from "@/lib/screens/students";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Students" };

/**
 * The roster, at one address, for everyone entitled to a roster.
 *
 * There were two of these — an admin's list of everybody and a mentor's list
 * of their own — which is one query written twice and two tables to keep in
 * step. It is one page now, and who is reading changes exactly two things:
 * which rows the query may return, and which preset is on when you arrive.
 *
 * A mentor arrives with "Mine" applied. It is a preset and not a hard filter
 * on purpose: a mentor asked to cover for a colleague clears it and finds the
 * student, which is a thing that happens and which a hard filter turns into
 * asking an admin. What they may SEE is decided by reach, not by the chip —
 * `studentsWhere` ANDs the mentor's own reach in underneath, and that reach is
 * everyone enrolled in a program they are assigned to, which is exactly who
 * they may log hours with.
 *
 * Every narrowing is a `where`. The program filter used to be a JS `.filter()`
 * over every student in the school, so the cost of showing one program was the
 * cost of loading all of them.
 */
export default async function StudentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const user = await requireUser();
  const profile = await profileOf(user);
  const scope = await adminScope(user);
  const isMentor = canActAsMentor(user);
  const administers = scope === "ALL" || scope.size > 0;

  // A student has no roster: their own page is their home. Anyone else who
  // neither administers a program nor mentors has nothing to list either.
  if (!administers && !isMentor) redirect(homeFor(user, profile));

  const params = await searchParams;
  const [{ programs, students, shown, page, lens }, writeScope] = await Promise.all([
    studentsRoster(user, scope, params),
    adminWriteScope(user),
  ]);
  // Where Add students may lead: a program this reader may add to. A read-only
  // grant (LEADER, SALES) reads its programs here but adds nobody to them, and
  // its program's page offers it no form to land on — nor does an archived
  // program's, which nothing new is enrolled into.
  const addable = programs.filter(
    (p) => scopeCovers(writeScope, p.id) && p.status !== PROGRAM_STATUS.ARCHIVED
  );

  return (
    <div className="space-y-4">
      <PageTitle
        title="Students"
        subtitle={
          administers
            ? // The roster's size, in the same place `/mentors` says its own.
              // Filtered, the bar below says how many matched instead.
              activeFilterCount(params) === 0
              ? `${shown} ${shown === 1 ? "student" : "students"}`
              : undefined
            : // Reach, said plainly: this list is everyone a mentor may log a
              // meeting with, which is wider than the students whose time
              // they hold — those are the caseload on their home page.
              "Everyone in your programs, whoever holds their time."
        }
        // Adding students was only offered by the EMPTY roster, so it vanished
        // the moment the first one arrived. It happens on a program (where the
        // cohort is chosen): one program links straight to its form, several
        // to the list to pick from.
        actions={
          administers && addable.length > 0 ? (
            <CreateLink
              href={
                addable.length === 1 ? `/programs/${addable[0].id}?add=1` : "/programs?for=students"
              }
              label="Add students"
            />
          ) : undefined
        }
      />

      <FilterBar
        basePath="/students"
        params={params}
        q="students"
        selects={[
          // One program is not a choice, and a select that offers exactly one
          // option is a fold, a tap and a line of height for nothing.
          ...(programs.length > 1
            ? [
                {
                  name: "program",
                  label: "Program",
                  all: "All programs",
                  options: programs.map((p) => ({ value: p.id, label: p.name })),
                },
              ]
            : []),
          // The students who have left. A select and not a chip, for the
          // reason the program is one (see below): these rows are simply not
          // on the page, so no amount of reading the table finds them. Staff
          // only — a mentor reaches nobody who has been archived.
          ...(administers
            ? [
                {
                  name: "status",
                  label: "Show",
                  all: "Current students",
                  options: [{ value: "archived", label: "Archived" }],
                },
              ]
            : []),
        ]}
        // NO CHIPS. Mine, Pending, Not signed in, No time, Expiring and Expired
        // were six link-pills wrapping to their own row above a roster of
        // twelve, and every one of them answers a question the table already
        // answers by being read — the status chips, the Remaining column and
        // the Last session column each say the same thing in place. The program
        // is the one narrowing a reader cannot do with their eyes, because the
        // rows they want are simply not on the page.
        //
        // The count only once a filter is on: unfiltered it is the pager's,
        // and the same "8 students" above and below the table was one fact
        // said twice.
        summary={
          activeFilterCount(params) > 0
            ? filterSummary(shown, { one: "student", many: "students" }, params)
            : undefined
        }
      />

      {shown === 0 ? (
        // Titled the way `/mentors` titles its own, so the two empty searches
        // read as one pattern rather than an icon and a stray sentence.
        activeFilterCount(params) > 0 ? (
          <EmptyState variant="no-results" title="No students match">
            Check the spelling, or reset to see everyone.
          </EmptyState>
        ) : (
          <EmptyState
            title="No students yet"
            action={
              administers && addable.length > 0 ? (
                <CreateLink
                  href={
                    addable.length === 1 ? `/programs/${addable[0].id}?add=1` : "/programs?for=students"
                  }
                  label="Add students"
                />
              ) : undefined
            }
          >
            {administers
              ? "Add them on a program; each confirms their name on first sign-in."
              : "You hold time with nobody yet, and nobody's work is on your list."}
          </EmptyState>
        )
      ) : (
        <>
          <StudentsTable
            students={students}
            viewer={lens}
            // Filtered to one program, the student's page leads back to it.
            from={readParam(params, "program") || undefined}
            sorts={SORTS}
          />
          {/* Only when there is a page to turn to: on one page it was the
              roster's size said a second time. */}
          {shown > PAGE_SIZE && (
            <Pagination
              basePath="/students"
              params={params}
              page={page}
              total={shown}
              unit="students"
              className="px-1"
            />
          )}
        </>
      )}
    </div>
  );
}
