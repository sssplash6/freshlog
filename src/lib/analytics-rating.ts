import type { AnalyticsRatings } from "@/lib/analytics-ratings";
import { monthOf, yearOf } from "@/lib/analytics-math";
import { periodOf, type View } from "@/lib/analytics-view";

/**
 * One mentor's Combined score in a view of Analytics: every rating of either
 * kind for the same program and days, pooled. Null when no mentor is in view or
 * the reader has no ratings to read. Moved from the dashboard unchanged, and
 * client-safe: the dashboard works it out in the browser.
 */
export function ratingIn(
  ratings: AnalyticsRatings | null,
  view: View
): { average: number | null; count: number } | null {
  const { program, mentor } = view;
  if (!ratings || mentor == null) return null;
  const { from, to, year: y, month: mo } = periodOf(view);
  let sum = 0;
  let n = 0;
  for (const [m, day, score, ...programs] of ratings.rows) {
    if (m !== mentor) continue;
    if (from != null && day < from) continue;
    if (to != null && day > to) continue;
    if (y != null && yearOf(day) !== y) continue;
    if (mo != null && monthOf(day) !== mo) continue;
    if (program != null && !programs.includes(program)) continue;
    sum += score;
    n += 1;
  }
  return { average: n ? sum / n : null, count: n };
}
