import "server-only";

import type { ResultCard } from "@/components/results-board";
import { DECISIONS, isDecision, type Decision } from "@/lib/applications";
import { readParam, type SearchParams } from "@/lib/filters";
import {
  RESULT_CATEGORIES,
  isResultCategory,
  isWin,
  satOf,
  type ResultCategory,
  type ResultLine,
} from "@/lib/result-kinds";
import { resultCards, resultsPrograms, type ResultCardData } from "@/lib/results";
import type { User } from "@/generated/prisma/client";

/**
 * The Results page, read once for the website (`app/results/page.tsx`) and for
 * the connector (`lib/mcp/tools/results.ts`): the programs in view, the filters
 * as they were understood, the cards in the board's order and the figures over
 * them. Moved here from the page, unchanged. Null for a reader whose programs
 * record no results, for whom there is no page.
 */

/** A headline figure. The page draws the icon; the name keeps this file free of markup. */
export type ResultsStat = { label: string; value: string; hint?: string; icon: "star" | "users" | "chart" | "layers" };

export async function resultsView(user: User, params: SearchParams) {
  const all = await resultsPrograms(user);
  if (all.length === 0) return null;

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

  return { all, picked, inView, kinds, kind, everyone, years, year, asked, inYear, cards, board, stats, byUniversity };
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
function statsFor(cards: ResultCardData[], lines: ResultLine[], kinds: ResultCategory[]): ResultsStat[] {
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
  const sets: Record<ResultCategory, ResultsStat[]> = {
    UNIVERSITY: [
      {
        label: "Offers",
        value: String(offers.length),
        hint:
          offers.length > 0
            ? `${admitted} ${admitted === 1 ? "student" : "students"} admitted, by ${universities} ${universities === 1 ? "university" : "universities"}`
            : "No university has admitted anybody yet",
        icon: "star",
      },
      {
        label: "Students admitted",
        value: `${admitted} of ${cards.length}`,
        icon: "users",
      },
      {
        label: "With full aid",
        value: String(offers.filter((l) => l.fullAid).length),
        icon: "star",
      },
      {
        label: "Still waiting",
        value: String(of("UNIVERSITY").filter((l) => l.outcome == null).length),
        icon: "layers",
      },
    ],
    EXAM: [
      {
        label: "Average SAT",
        value: averageSat,
        hint: sats.length > 0 ? `From ${sats.length} ${sats.length === 1 ? "score" : "scores"}` : "No SAT score yet",
        icon: "chart",
      },
      {
        label: "AP 5s",
        value: String(of("EXAM").filter((l) => l.title.startsWith("AP ") && l.score === "5").length),
        icon: "star",
      },
      {
        label: "Scores recorded",
        value: String(of("EXAM").length),
        icon: "layers",
      },
    ],
    RESEARCH: [
      {
        label: "Papers published or accepted",
        value: String(won("RESEARCH").length),
        hint: `${studentsWith((l) => l.category === "RESEARCH" && isWin(l.outcome))} students`,
        icon: "layers",
      },
      {
        label: "Under review",
        value: String(of("RESEARCH").filter((l) => l.outcome === "SUBMITTED").length),
        icon: "chart",
      },
    ],
    EXTRACURRICULAR: [
      {
        label: "Acceptances and awards",
        value: String(won("EXTRACURRICULAR").length),
        hint: `${studentsWith((l) => l.category === "EXTRACURRICULAR" && isWin(l.outcome))} students`,
        icon: "star",
      },
      {
        label: "Students with one",
        value: `${studentsWith((l) => l.category === "EXTRACURRICULAR" && isWin(l.outcome))} of ${cards.length}`,
        icon: "users",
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
