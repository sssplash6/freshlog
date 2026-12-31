import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { programOf, programStudents, requestNow } from "@/app/programs/reads";
import { MoveDatesForm } from "@/components/forms/move-dates-form";
import { PageTitle } from "@/components/ui/section";
import { canManageProgram } from "@/lib/authz";
import { requireProgramScope } from "@/lib/dal";
import { dateRows, listedDates, usualDates } from "@/lib/screens/program-dates";
import { programToday } from "@/lib/when";

export const metadata: Metadata = { title: "Use-by dates" };

/**
 * Move the use-by dates of many students at once.
 *
 * Program leads did this one grant at a time: open the student, open the grant,
 * change the date, save, back. 172 times between 9 and 31 December 2026, some
 * 65 of them in one morning. The rules are the ones that form has
 * (`lib/grant-dates.ts`); only the walking is gone.
 *
 * In the `(dates)` group so that the program's own layout does not wrap it: its
 * figures, three buttons and tabs would stand above the list on every phone,
 * and this page has one thing to do. The address is still the program's.
 */
export default async function ProgramDatesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const me = await requireProgramScope(id);
  // A read-only grant (LEADER, SALES) moves nothing, so for them this page is
  // one that does not exist, as `/allocate` is. Asked before anything is read.
  if (!(await canManageProgram(me, id))) notFound();

  const now = requestNow();
  const [program, students] = await Promise.all([programOf(id), programStudents(id)]);
  const rows = listedDates(await dateRows(students, id, now));

  return (
    <div className="space-y-4">
      <PageTitle
        backHref={`/programs/${program.id}`}
        backLabel={program.name}
        title="Use-by dates"
        subtitle="Unused time is lost after its date. Move the date here, for many students at once."
      />
      <MoveDatesForm
        programId={program.id}
        programName={program.name}
        rows={rows}
        today={programToday(now)}
        usual={usualDates(students, id, now)}
      />
    </div>
  );
}
