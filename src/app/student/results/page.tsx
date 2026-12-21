import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";

import { ResultForm } from "@/components/forms/result-form";
import { OwnResultRow } from "@/components/own-result-row";
import { PageTitle, Section } from "@/components/ui/section";
import { reportResult } from "@/lib/actions/results";
import { ROLES } from "@/lib/constants";
import { requireRole } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import { isResultCategory } from "@/lib/result-kinds";
import { reportPrograms } from "@/lib/results";

export const metadata: Metadata = { title: "Your results" };

/**
 * Where a student tells their program what came back: an offer, a score, a
 * publication, a place on a summer program — or a rejection, which is a result
 * too and the one nobody volunteers unless asked.
 *
 * Only the kinds their program asks for, per program (its settings), and read
 * only by that program's admins: not their mentors, not other students. The
 * page says so before the first question, because it is the thing somebody
 * about to type "rejected" wants to know.
 *
 * Under the form, what they have already sent — their own reports only. What
 * staff record about them is the school's ledger and lives on Results.
 */
export default async function StudentResultsPage() {
  const user = await requireRole(ROLES.STUDENT);
  const own = await reportPrograms(user.id);
  if (!own) redirect("/onboarding");
  // No program of theirs asks: the page is not in their menu, and a typed
  // address reads like any other page that is not there.
  if (own.programs.length === 0) notFound();

  const sent = await prisma.studentResult.findMany({
    where: { studentId: own.profileId, byStudent: true },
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
  const names = own.programs.map((p) => p.name);

  return (
    <div className="space-y-4">
      <PageTitle
        backHref="/student"
        backLabel="Home"
        title="Your results"
        subtitle={`Tell us what came back, good news or not. Only the admins of ${names.join(" and ")} see it.`}
      />

      <Section title="Report a result">
        <div className="max-w-xl px-4 py-3 sm:px-5">
          <ResultForm mode="student" action={reportResult} programs={own.programs} />
        </div>
      </Section>

      {sent.length > 0 && (
        <Section title="What you have sent" count={sent.length}>
          <ul className="divide-y divide-line">
            {sent.flatMap((r) =>
              isResultCategory(r.category)
                ? [
                    <OwnResultRow
                      key={r.id}
                      result={{ ...r, category: r.category, program: own.programs.length > 1 ? r.program.name : null }}
                    />,
                  ]
                : []
            )}
          </ul>
        </Section>
      )}
    </div>
  );
}
