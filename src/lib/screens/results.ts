import "server-only";

import type { ResultCard } from "@/components/results-board";
import { readParam, type SearchParams } from "@/lib/filters";
import { RESULT_CATEGORIES } from "@/lib/result-kinds";
import { resultCards, resultsPrograms } from "@/lib/results";
import { boardCards, boardOrder, boardPrograms, statsFor, universityTotals } from "@/lib/results-board";
import type { User } from "@/generated/prisma/client";

/**
 * The Results page, read once for the website (`app/results/page.tsx`) and for
 * the connector (`lib/mcp/tools/results.ts`): the programs in view, the filters
 * as they were understood, the cards in the board's order and the figures over
 * them. The arithmetic is `lib/results-board.ts`, which the app's API reads too.
 * Null for a reader whose programs record no results, for whom there is no page.
 */
export async function resultsView(user: User, params: SearchParams) {
  const all = await resultsPrograms(user);
  if (all.length === 0) return null;

  const { picked, inView, kinds, kind } = boardPrograms(all, {
    program: readParam(params, "program"),
    category: readParam(params, "category"),
  });
  const everyone = await resultCards(inView);
  const { years, year, asked, inYear, cards, lines } = boardCards(everyone, kind, readParam(params, "year"));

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
