import { formatDate } from "@/lib/format";
import { formatRate, nextRate, rateOn, type RateRow } from "@/lib/pay";

/**
 * What a mentor is paid an hour today, in a table cell or a list row.
 *
 * With a `program`, the one figure that prices a session there, and whether it
 * is that program's own rate. Without, their general rate and then, a line
 * each, the programs with a rate of their own, which wins over it there. A
 * rate already set for a later day is said under the one it replaces.
 *
 * Confidential: only a platform admin's page may render this.
 */
export function RateSummary({
  rates,
  today,
  program,
}: {
  rates: RateRow[];
  /** UTC midnight of today in Tashkent. */
  today: Date;
  program?: { id: string };
}) {
  const now = rateOn(rates, today, program?.id);
  const next = nextRate(rates, today, program?.id);
  // Without a program: every program that has its own rate, by its own rows
  // alone. Before the first of them starts, the general rate above is still
  // what prices it, and repeating that here would read as a rate of its own.
  const own = program
    ? []
    : [...new Set(rates.flatMap((r) => (r.programId ? [r.programId] : [])))].flatMap((id) => {
        const rows = rates.filter((r) => r.programId === id);
        const current = rateOn(rows, today, id);
        const rate = current ?? nextRate(rows, today, id);
        return rate ? [{ rate, upcoming: !current }] : [];
      });

  return (
    <span className="flex flex-col tabular-nums">
      {/* Paid in some programs only: "No rate" above theirs would deny them. */}
      {(now || next || own.length === 0) && (
        <span className="text-body">
          {now ? (
            <span className="font-semibold text-ink">{formatRate(now.centsPerHour)}</span>
          ) : (
            <span className="text-muted-fg">No rate{next ? " yet" : ""}</span>
          )}
          {now?.programId && <span className="text-xs text-muted-fg"> this program only</span>}
        </span>
      )}
      {next && (
        <span className="text-xs text-muted-fg">
          {formatRate(next.centsPerHour)} from {formatDate(next.effectiveFrom)}
        </span>
      )}
      {own.map(({ rate, upcoming }) => (
        <span key={rate.id} className="text-xs text-muted-fg">
          <span className="font-semibold text-ink">{formatRate(rate.centsPerHour)}</span> in{" "}
          {rate.programName ?? "one program"}
          {upcoming && ` from ${formatDate(rate.effectiveFrom)}`}
        </span>
      ))}
    </span>
  );
}
