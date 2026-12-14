import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { ChartIcon, StarIcon, UsersIcon } from "@/components/icons";
import { ResultsBoard } from "@/components/results-board";
import { EmptyState } from "@/components/ui/empty-state";
import { PageTitle, Section } from "@/components/ui/section";
import { StatStrip } from "@/components/ui/stat-strip";
import { FILL_CELL, Table, Td, Tr } from "@/components/ui/table";
import { DECISION_LABEL, type Decision } from "@/lib/applications";
import { adminWriteScope, scopeCovers } from "@/lib/authz";
import { requireAdminAccess } from "@/lib/dal";
import { resultRows, resultsPrograms, type ResultRow } from "@/lib/results";

export const metadata: Metadata = { title: "Results" };

/**
 * What the students of the programs that track applications came out with:
 * a board with a card per student — their photo on the front, SAT, AP scores
 * and every university's answer on the back — and the totals by university.
 *
 * Photos are added on the card itself. Scores and decisions are written on
 * each student's page beside their application: a result belongs to the
 * student it is about, and that page is where the university list lives.
 */
export default async function ResultsPage() {
  const user = await requireAdminAccess();
  const programs = await resultsPrograms(user);
  if (programs.length === 0) notFound();

  const [rows, writeScope] = await Promise.all([
    resultRows(programs.map((p) => p.id)),
    adminWriteScope(user),
  ]);
  const programName = new Map(programs.map((p) => [p.id, p.name]));
  const admittedStudents = rows.filter((r) => r.universities.some((u) => u.decision === "ADMITTED"));
  const byUniversity = universityTotals(rows);
  const admits = byUniversity.reduce((sum, u) => sum + u.ADMITTED, 0);
  const sats = rows.flatMap((r) => (r.sat != null ? [r.sat] : []));
  const fives = rows.reduce((n, r) => n + r.ap.filter((a) => a.score === 5).length, 0);

  return (
    <div className="space-y-4">
      <PageTitle title="Results" subtitle={programs.map((p) => p.name).join(", ")} />

      {rows.length > 0 && (
        <StatStrip
          lead={{
            label: "Offers",
            value: String(admits),
            tone: admits > 0 ? "ink" : "muted",
            hint:
              byUniversity.length > 0
                ? `from ${byUniversity.filter((u) => u.ADMITTED > 0).length} of the ${byUniversity.length} universities that have answered`
                : "No university has answered yet",
          }}
          items={[
            {
              label: "Students admitted",
              value: `${admittedStudents.length} of ${rows.length}`,
              icon: <UsersIcon className="h-4 w-4" />,
            },
            {
              label: "Average SAT",
              value: sats.length > 0 ? String(Math.round(sats.reduce((a, b) => a + b, 0) / sats.length / 10) * 10) : "—",
              icon: <ChartIcon className="h-4 w-4" />,
            },
            {
              label: "AP 5s",
              value: String(fives),
              icon: <StarIcon className="h-4 w-4" />,
            },
          ]}
        />
      )}

      {rows.length === 0 ? (
        <EmptyState title="No students yet">
          Nobody is enrolled in {programs.map((p) => p.name).join(" or ")}.
        </EmptyState>
      ) : (
        <>
          <Section title="Students" count={rows.length} bare>
            <ResultsBoard
              cards={boardOrder(rows).map((r) => ({
                ...r,
                program:
                  programs.length > 1
                    ? r.programIds.map((id) => programName.get(id)).join(", ")
                    : null,
                editable: r.programIds.some((id) => scopeCovers(writeScope, id)),
              }))}
            />
          </Section>

          {byUniversity.length > 0 && (
            <Section title="By university" count={byUniversity.length}>
              <Table
                label="Decisions by university"
                columns={[
                  { label: "University" },
                  { label: "Applied", align: "right" },
                  { label: "Admitted", align: "right", emphasis: "key" },
                  { label: "Waitlisted", align: "right" },
                  { label: "Deferred", align: "right" },
                  { label: "Rejected", align: "right" },
                  { label: "Waiting", align: "right" },
                ]}
              >
                {byUniversity.map((u) => (
                  <Tr key={u.name}>
                    <Td className={`${FILL_CELL} font-medium text-ink`}>{u.name}</Td>
                    <Td label="Applied" align="right" tone="muted">
                      {u.applied}
                    </Td>
                    <Td label="Admitted" align="right" tone="key">
                      {u.ADMITTED || "—"}
                    </Td>
                    {(["WAITLISTED", "DEFERRED", "REJECTED"] as const).map((d) => (
                      <Td key={d} label={DECISION_LABEL[d]} align="right" tone="muted">
                        {u[d] || "—"}
                      </Td>
                    ))}
                    <Td label="Waiting" align="right" tone="muted">
                      {u.waiting || "—"}
                    </Td>
                  </Tr>
                ))}
              </Table>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

/** Offers first — most of them at the top — then anyone with a result, then the rest, each by name. */
function boardOrder(rows: ResultRow[]): ResultRow[] {
  const offers = (r: ResultRow) => r.universities.filter((u) => u.decision === "ADMITTED").length;
  const any = (r: ResultRow) =>
    r.sat != null || r.ap.length > 0 || r.universities.some((u) => u.decision) ? 1 : 0;
  return [...rows].sort((a, b) => offers(b) - offers(a) || any(b) - any(a));
}

type UniversityTotal = Record<Decision, number> & {
  name: string;
  applied: number;
  waiting: number;
};

/** Each university anybody listed, with what it answered — most offers first. */
function universityTotals(rows: ResultRow[]): UniversityTotal[] {
  const out = new Map<string, UniversityTotal>();
  for (const r of rows) {
    for (const u of r.universities) {
      const t =
        out.get(u.name) ??
        ({ name: u.name, applied: 0, waiting: 0, ADMITTED: 0, WAITLISTED: 0, DEFERRED: 0, REJECTED: 0 } as UniversityTotal);
      t.applied += 1;
      if (u.decision) t[u.decision] += 1;
      else t.waiting += 1;
      out.set(u.name, t);
    }
  }
  return [...out.values()]
    .filter((t) => t.applied > t.waiting)
    .sort((a, b) => b.ADMITTED - a.ADMITTED || b.applied - a.applied || a.name.localeCompare(b.name));
}
