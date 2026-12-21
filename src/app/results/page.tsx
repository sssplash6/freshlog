import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { ChartIcon, LayersIcon, StarIcon, UsersIcon } from "@/components/icons";
import { ResultsBoard, type ResultCard } from "@/components/results-board";
import { ResultsFilters } from "@/components/results-filters";
import { EmptyState } from "@/components/ui/empty-state";
import { PageTitle, Section } from "@/components/ui/section";
import { StatStrip } from "@/components/ui/stat-strip";
import { FILL_CELL, Table, Td, Tr } from "@/components/ui/table";
import { DECISION_LABEL, DECISIONS, isDecision, type Decision } from "@/lib/applications";
import { requireAdminAccess } from "@/lib/dal";
import { readParam, type SearchParams } from "@/lib/filters";
import {
  CATEGORY_LABEL,
  RESULT_CATEGORIES,
  isResultCategory,
  isWin,
  satOf,
  type ResultCategory,
  type ResultLine,
} from "@/lib/result-kinds";
import { resultCards, resultsPrograms, type ResultCardData } from "@/lib/results";

export const metadata: Metadata = { title: "Results" };

type Stat = { label: string; value: string; hint?: string; icon: React.ReactNode };

/**
 * What students came out with — university answers, exam scores, publications
 * and extra-curricular results — as a board with a card per student: who they
 * are and their best news on the front, everything on the back.
 *
 * Two filters at the top, both in the URL: the program, and the kind of
 * result. A third narrows to one year of attendance. Each program chooses
 * which kinds it records (its settings), so the kinds on offer are the ones
 * the programs in view record.
 */
export default async function ResultsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const user = await requireAdminAccess();
  const all = await resultsPrograms(user);
  if (all.length === 0) notFound();
  const params = await searchParams;

  // An id outside the reader's grants reads as no filter at all — the same
  // board somebody without the link would see, and nothing to probe with.
  const picked = all.find((p) => p.id === readParam(params, "program")) ?? null;
  const live = all.filter((p) => !p.archived);
  const inView = picked ? [picked] : live.length > 0 ? live : all;
  const kinds = RESULT_CATEGORIES.filter((c) => inView.some((p) => p.categories.includes(c)));
  const rawKind = readParam(params, "category");
  const kind = isResultCategory(rawKind) && kinds.includes(rawKind) ? rawKind : null;

  const everyone = await resultCards(inView);
  const years = [...new Set(everyone.flatMap((c) => c.lines.flatMap((l) => (l.year != null ? [l.year] : []))))].sort(
    (a, b) => b - a
  );
  const rawYear = Number(readParam(params, "year"));
  const year = years.includes(rawYear) ? rawYear : null;

  /** The lines a filter asks for. A card is shown when it has one. */
  const asked = (line: ResultLine, k: ResultCategory | null = kind) =>
    (k == null || line.category === k) && (year == null || line.year === year);
  const filtered = kind != null || year != null;
  const inYear = year == null ? everyone : everyone.filter((c) => c.lines.some((l) => asked(l, null)));
  const cards = filtered ? everyone.filter((c) => c.lines.some((l) => asked(l))) : everyone;
  const lines = cards.flatMap((c) => c.lines.filter((l) => asked(l)));

  const href = (next: { program?: string | null; category?: string | null; year?: number | null }) => {
    const query = new URLSearchParams();
    const program = next.program === undefined ? picked?.id : next.program;
    const category = next.category === undefined ? kind : next.category;
    const y = next.year === undefined ? year : next.year;
    if (program) query.set("program", program);
    if (category) query.set("category", category);
    if (y != null) query.set("year", String(y));
    const text = query.toString();
    return text ? `/results?${text}` : "/results";
  };

  const names = new Map(inView.map((p) => [p.id, p]));
  const board: ResultCard[] = boardOrder(cards, asked).map((c) => {
    const own = c.programIds.flatMap((id) => names.get(id) ?? []);
    return {
      profileId: c.profileId,
      person: c.person,
      program: inView.length > 1 ? own.map((p) => p.name).join(", ") : null,
      lines: c.lines,
      categories: RESULT_CATEGORIES.filter((cat) => own.some((p) => p.categories.includes(cat))),
      addIn: own
        .filter((p) => p.writable)
        .map((p) => ({ id: p.id, name: p.name, categories: p.categories })),
      application: c.application
        ? { entryYear: c.application.entryYear, writable: c.application.writable }
        : null,
      photoIds: c.photoIds,
    };
  });

  const stats = statsFor(cards, lines, kind ? [kind] : kinds);
  const byUniversity = kind == null || kind === "UNIVERSITY" ? universityTotals(lines) : [];
  const subtitle = picked ? picked.name : inView.length === 1 ? inView[0].name : "All programs";

  return (
    <div className="space-y-4">
      <PageTitle title="Results" subtitle={subtitle} />

      <ResultsFilters
        programs={all.map((p) => ({ id: p.id, name: p.name, archived: p.archived }))}
        program={picked?.id ?? null}
        kinds={[
          { href: href({ category: null }), label: "All", count: inYear.length },
          ...kinds.map((k) => ({
            href: href({ category: k }),
            label: CATEGORY_LABEL[k],
            count: inYear.filter((c) => c.lines.some((l) => asked(l, k))).length,
          })),
        ]}
        years={years}
        year={year}
        hrefFor={{
          // A program change starts over: the kinds and years on offer are its own.
          program: Object.fromEntries([
            ["all", "/results"],
            ...all.map((p) => [p.id, `/results?program=${p.id}`]),
          ]),
          year: Object.fromEntries([
            ["all", href({ year: null })],
            ...years.map((y) => [String(y), href({ year: y })]),
          ]),
        }}
      />

      {cards.length > 0 && stats.length > 0 && (
        <StatStrip
          lead={{
            label: stats[0].label,
            value: stats[0].value,
            tone: stats[0].value === "0" || stats[0].value === "—" ? "muted" : "ink",
            hint: stats[0].hint,
          }}
          items={stats.slice(1, 4)}
        />
      )}

      {everyone.length === 0 ? (
        <EmptyState title="No students yet">
          Nobody is enrolled in {inView.map((p) => p.name).join(" or ")}.
        </EmptyState>
      ) : cards.length === 0 ? (
        <EmptyState title="No results like that yet">
          {kind ? `Nobody has ${CATEGORY_LABEL[kind].toLowerCase()} results` : "Nobody has a result"}
          {year != null ? ` for ${year}` : ""} here. Pick All to see every student and add one.
        </EmptyState>
      ) : (
        <>
          <Section title="Students" count={cards.length} bare>
            <ResultsBoard cards={board} focus={{ category: kind, year }} />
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

/** Most good news first, then anyone with a result at all, then the rest — each by name. */
function boardOrder(cards: ResultCardData[], asked: (line: ResultLine) => boolean): ResultCardData[] {
  const wins = (c: ResultCardData) => c.lines.filter((l) => asked(l) && isWin(l.outcome)).length;
  const any = (c: ResultCardData) => (c.lines.some((l) => l.score != null || l.outcome != null) ? 1 : 0);
  return [...cards].sort((a, b) => wins(b) - wins(a) || any(b) - any(a));
}

/**
 * The headline figures for what is on the board, the first of them the lead.
 * One kind in view gets that kind's own figures; several get one figure each,
 * so the strip never grows past four.
 */
function statsFor(cards: ResultCardData[], lines: ResultLine[], kinds: ResultCategory[]): Stat[] {
  const shown = new Set(lines);
  const of = (k: ResultCategory) => lines.filter((l) => l.category === k);
  const won = (k: ResultCategory) => of(k).filter((l) => isWin(l.outcome));
  const studentsWith = (test: (l: ResultLine) => boolean) =>
    cards.filter((c) => c.lines.some((l) => shown.has(l) && test(l))).length;
  const sats = cards.flatMap((c) => {
    const sat = satOf(c.lines.filter((l) => shown.has(l)));
    return sat != null ? [sat] : [];
  });
  const averageSat =
    sats.length > 0 ? String(Math.round(sats.reduce((a, b) => a + b, 0) / sats.length / 10) * 10) : "—";
  const only = kinds.length === 1;

  const offers = won("UNIVERSITY");
  const universities = new Set(offers.map((l) => l.key)).size;
  const admitted = studentsWith((l) => l.category === "UNIVERSITY" && isWin(l.outcome));
  const sets: Record<ResultCategory, Stat[]> = {
    UNIVERSITY: [
      {
        label: "Offers",
        value: String(offers.length),
        hint:
          offers.length > 0
            ? `${admitted} ${admitted === 1 ? "student" : "students"} admitted, by ${universities} ${universities === 1 ? "university" : "universities"}`
            : "No university has admitted anybody yet",
        icon: <StarIcon className="h-4 w-4" />,
      },
      {
        label: "Students admitted",
        value: `${admitted} of ${cards.length}`,
        icon: <UsersIcon className="h-4 w-4" />,
      },
      {
        label: "With full aid",
        value: String(offers.filter((l) => l.fullAid).length),
        icon: <StarIcon className="h-4 w-4" />,
      },
      {
        label: "Still waiting",
        value: String(of("UNIVERSITY").filter((l) => l.outcome == null).length),
        icon: <LayersIcon className="h-4 w-4" />,
      },
    ],
    EXAM: [
      {
        label: "Average SAT",
        value: averageSat,
        hint: sats.length > 0 ? `From ${sats.length} ${sats.length === 1 ? "score" : "scores"}` : "No SAT score yet",
        icon: <ChartIcon className="h-4 w-4" />,
      },
      {
        label: "AP 5s",
        value: String(of("EXAM").filter((l) => l.title.startsWith("AP ") && l.score === "5").length),
        icon: <StarIcon className="h-4 w-4" />,
      },
      {
        label: "Scores recorded",
        value: String(of("EXAM").length),
        icon: <LayersIcon className="h-4 w-4" />,
      },
    ],
    RESEARCH: [
      {
        label: "Papers published or accepted",
        value: String(won("RESEARCH").length),
        hint: `${studentsWith((l) => l.category === "RESEARCH" && isWin(l.outcome))} students`,
        icon: <LayersIcon className="h-4 w-4" />,
      },
      {
        label: "Under review",
        value: String(of("RESEARCH").filter((l) => l.outcome === "SUBMITTED").length),
        icon: <ChartIcon className="h-4 w-4" />,
      },
    ],
    EXTRACURRICULAR: [
      {
        label: "Acceptances and awards",
        value: String(won("EXTRACURRICULAR").length),
        hint: `${studentsWith((l) => l.category === "EXTRACURRICULAR" && isWin(l.outcome))} students`,
        icon: <StarIcon className="h-4 w-4" />,
      },
      {
        label: "Students with one",
        value: `${studentsWith((l) => l.category === "EXTRACURRICULAR" && isWin(l.outcome))} of ${cards.length}`,
        icon: <UsersIcon className="h-4 w-4" />,
      },
    ],
  };

  if (only) return sets[kinds[0]];
  // One figure per kind. The SAT average rather than a count of scores: it is
  // the exam figure anybody asks for.
  return kinds.map((k) => ({ ...sets[k][0], label: k === "RESEARCH" ? "Papers" : sets[k][0].label }));
}

type UniversityTotal = Record<Decision, number> & {
  name: string;
  applied: number;
  waiting: number;
};

/** Each university anybody has an answer from, with what it answered — most offers first. */
function universityTotals(lines: ResultLine[]): UniversityTotal[] {
  const out = new Map<string, UniversityTotal>();
  for (const line of lines) {
    if (line.category !== "UNIVERSITY") continue;
    const t =
      out.get(line.key) ??
      ({ name: line.title, applied: 0, waiting: 0, ...Object.fromEntries(DECISIONS.map((d) => [d, 0])) } as UniversityTotal);
    t.applied += 1;
    if (isDecision(line.outcome)) t[line.outcome] += 1;
    else t.waiting += 1;
    out.set(line.key, t);
  }
  return [...out.values()]
    .filter((t) => t.applied > t.waiting)
    .sort((a, b) => b.ADMITTED - a.ADMITTED || b.applied - a.applied || a.name.localeCompare(b.name));
}
