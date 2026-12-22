/**
 * The Results board's arithmetic, shared by the page (`/results`) and the app's
 * `GET /api/v1/results`, so both say the same thing: which programs and kinds a
 * filter picks, which cards and lines it keeps, the order of the cards, the
 * headline figures, the totals by university, and each card's strip.
 *
 * Pure, and without `server-only`: the board's client component reads
 * `figureFor` too. The cards come from `resultCards` (lib/results.ts).
 */

import { DECISIONS, isDecision, type Decision } from "@/lib/applications";
import {
  RESULT_CATEGORIES,
  isResultCategory,
  isWin,
  satOf,
  type ResultCategory,
  type ResultLine,
} from "@/lib/result-kinds";
import type { ResultCardData, ResultsProgram } from "@/lib/results";

/** "1 student", "3 students". */
const students = (n: number) => `${n} ${n === 1 ? "student" : "students"}`;

/** The board's mark for a figure with nothing behind it yet (an average of no scores, a count of none). */
export const NO_FIGURE = "\u2014";

/**
 * The programs and the kind a filter picks. An id outside the reader's grants
 * reads as no filter at all: the same board somebody without the link would
 * see, and nothing to probe with. Without a program, the live ones (all of
 * them when none is live).
 */
export function boardPrograms(all: readonly ResultsProgram[], raw: { program: string | null; category: string | null }) {
  const picked = all.find((p) => p.id === raw.program) ?? null;
  const live = all.filter((p) => !p.archived);
  const inView = picked ? [picked] : live.length > 0 ? live : [...all];
  const kinds = RESULT_CATEGORIES.filter((c) => inView.some((p) => p.categories.includes(c)));
  const kind = isResultCategory(raw.category) && kinds.includes(raw.category) ? raw.category : null;
  return { picked, inView, kinds, kind };
}

/**
 * What the kind and the year keep of everyone's cards: the years anybody has a
 * result for (newest first), the year picked when it is one of them, the cards
 * with a line the filters ask for (everyone without a filter), and those lines.
 * `inYear` is the cards the year alone keeps, which the kind filter counts.
 */
export function boardCards(everyone: ResultCardData[], kind: ResultCategory | null, rawYear: string | null) {
  const years = [...new Set(everyone.flatMap((c) => c.lines.flatMap((l) => (l.year != null ? [l.year] : []))))].sort(
    (a, b) => b - a
  );
  const wanted = Number(rawYear);
  const year = years.includes(wanted) ? wanted : null;

  /** The lines a filter asks for. A card is shown when it has one. */
  const asked = (line: ResultLine, k: ResultCategory | null = kind) =>
    (k == null || line.category === k) && (year == null || line.year === year);
  const filtered = kind != null || year != null;
  const inYear = year == null ? everyone : everyone.filter((c) => c.lines.some((l) => asked(l, null)));
  const cards = filtered ? everyone.filter((c) => c.lines.some((l) => asked(l))) : everyone;
  const lines = cards.flatMap((c) => c.lines.filter((l) => asked(l)));
  return { years, year, asked, inYear, cards, lines };
}

/** Most good news first, then anyone with a result at all, then the rest; each by name. */
export function boardOrder(cards: ResultCardData[], asked: (line: ResultLine) => boolean): ResultCardData[] {
  const wins = (c: ResultCardData) => c.lines.filter((l) => asked(l) && isWin(l.outcome)).length;
  const any = (c: ResultCardData) => (c.lines.some((l) => l.score != null || l.outcome != null) ? 1 : 0);
  return [...cards].sort((a, b) => wins(b) - wins(a) || any(b) - any(a));
}

/** Which of the page's icons stands beside a figure. */
export type StatIcon = "star" | "users" | "layers" | "chart";
export type BoardStat = { label: string; value: string; hint?: string; icon: StatIcon };

/**
 * The headline figures for what is on the board, the first of them the lead.
 * One kind in view gets that kind's own figures; several get one figure each,
 * so the strip never grows past four.
 */
export function statsFor(cards: ResultCardData[], lines: ResultLine[], kinds: ResultCategory[]): BoardStat[] {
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
    sats.length > 0 ? String(Math.round(sats.reduce((a, b) => a + b, 0) / sats.length / 10) * 10) : NO_FIGURE;
  const only = kinds.length === 1;

  const offers = won("UNIVERSITY");
  const universities = new Set(offers.map((l) => l.key)).size;
  const admitted = studentsWith((l) => l.category === "UNIVERSITY" && isWin(l.outcome));
  const sets: Record<ResultCategory, BoardStat[]> = {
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
      { label: "Students admitted", value: `${admitted} of ${cards.length}`, icon: "users" },
      { label: "With full aid", value: String(offers.filter((l) => l.fullAid).length), icon: "star" },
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
      { label: "Scores recorded", value: String(of("EXAM").length), icon: "layers" },
    ],
    RESEARCH: [
      {
        label: "Papers published or accepted",
        value: String(won("RESEARCH").length),
        hint: students(studentsWith((l) => l.category === "RESEARCH" && isWin(l.outcome))),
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
        hint: students(studentsWith((l) => l.category === "EXTRACURRICULAR" && isWin(l.outcome))),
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

export type UniversityTotal = Record<Decision, number> & {
  name: string;
  applied: number;
  waiting: number;
};

/** Each university anybody has an answer from, with what it answered, most offers first. */
export function universityTotals(lines: ResultLine[]): UniversityTotal[] {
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

/** A kind of result as one figure on a card's strip, and the word under it. */
export function figureFor(category: ResultCategory, lines: ResultLine[]): { label: string; value: string } {
  const own = lines.filter((l) => l.category === category);
  const wins = own.filter((l) => isWin(l.outcome)).length;
  const count = (n: number) => (n > 0 ? String(n) : NO_FIGURE);
  if (category === "UNIVERSITY") return { label: "Offers", value: count(wins) };
  if (category === "RESEARCH") return { label: "Papers", value: count(wins) };
  if (category === "EXTRACURRICULAR") return { label: "EC", value: count(wins) };
  // The SAT is the exam figure people ask for; without one, how many exams.
  const sat = satOf(own);
  return sat != null ? { label: "SAT", value: String(sat) } : { label: "Exams", value: count(own.length) };
}
