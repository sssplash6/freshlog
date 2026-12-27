import { ChangeRateButton } from "@/components/forms/pay-rate-form";
import { Disclosure } from "@/components/ui/disclosure";
import { Figure } from "@/components/ui/figure";
import { Section } from "@/components/ui/section";
import { formatDate, formatDuration } from "@/lib/format";
import {
  formatCents,
  formatRate,
  monthLabel,
  monthPay,
  nextRate,
  rateDayBounds,
  rateOn,
  rateSchedule,
  shiftMonth,
  type MonthPay,
} from "@/lib/pay";
import { mentorPay } from "@/lib/pay-data";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";

/**
 * What one mentor is paid an hour and what it comes to, on their page.
 *
 * NOT A GATE. Pay is confidential: platform admins read this, a mentor reads
 * their own on `/mentor/pay`, and nobody else sees a rate anywhere. The page
 * renders this for a platform admin only, and it must stay that way.
 *
 * Freshlog sets rates and counts hours; FreshWeek's payroll reads both and is
 * where a mentor files for pay and is paid. So the amounts are what the hours
 * come to, not what has been paid. Missed sessions are not paid for now
 * (2 December 2026) and are named beside an amount they are no part of.
 */
export async function MentorPay({
  mentor,
  archived,
  now,
}: {
  mentor: { id: string; name: string | null; email: string };
  /** Somebody who has left keeps their figures and gets no new rate. */
  archived: boolean;
  now: Date;
}) {
  const [{ rates, payable, missed }, history, programs] = await Promise.all([
    mentorPay(mentor.id),
    prisma.mentorPayRate.findMany({
      where: { mentorId: mentor.id },
      include: {
        createdBy: { select: { name: true, email: true } },
        program: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.program.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);

  const todayText = programToday(now);
  const today = new Date(`${todayText}T00:00:00.000Z`);
  const thisMonth = todayText.slice(0, 7);
  const months = [thisMonth, shiftMonth(thisMonth, -1)].map((m) => monthPay(payable, m, missed));

  const general = rateOn(rates, today);
  const nextGeneral = nextRate(rates, today);
  const inPrograms = [
    ...new Map(rates.flatMap((r) => (r.programId ? [[r.programId, r.programName] as const] : []))),
  ].map(([id, name]) => ({
    id,
    name: name ?? "One program",
    // Only the program's own rows: before its first one starts, `rateOn`
    // would answer with the general rate, which is already the figure above.
    now: rateOn(rates.filter((r) => r.programId === id), today, id),
    next: nextRate(rates, today, id),
  }));
  // A row that lost its day to a newer one never priced anything.
  const inForce = new Set(rateSchedule(rates).map((r) => r.id));
  const name = mentor.name ?? mentor.email;

  return (
    <Section
      title="Pay"
      eyebrow="Only platform admins see this."
      action={
        archived ? undefined : (
          <ChangeRateButton
            mentor={{ id: mentor.id, name }}
            programs={programs.map((p) => ({ value: p.id, label: `${p.name} only` }))}
            days={{ ...rateDayBounds(now), today: todayText }}
            label={rates.length === 0 ? "Set a rate" : "Change rate"}
          />
        )
      }
    >
      {rates.length === 0 ? (
        <p className="px-4 py-3 text-body text-muted-fg sm:px-5">
          No rate set, so {name} is not paid by the hour.
        </p>
      ) : (
        <>
          <div className="grid gap-x-8 gap-y-4 px-4 py-3 sm:grid-cols-3 sm:px-5">
            <Figure
              label="Rate"
              hint={[
                general ? `since ${formatDate(general.effectiveFrom)}` : "no rate for all programs",
                nextGeneral &&
                  `${formatRate(nextGeneral.centsPerHour)} from ${formatDate(nextGeneral.effectiveFrom)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
              value={general ? formatRate(general.centsPerHour) : "—"}
              tone={general ? "ink" : "muted"}
              size="supporting"
            />
            {months.map((m) => (
              <Figure
                key={m.month}
                label={monthLabel(m.month)}
                hint={monthHint(m)}
                value={formatCents(m.cents)}
                tone={m.cents > 0 ? "ink" : "muted"}
                size="supporting"
              />
            ))}
          </div>

          {inPrograms.length > 0 && (
            <ul className="divide-y divide-line border-t border-line">
              {inPrograms.map((p) => (
                <li
                  key={p.id}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2 text-body sm:px-5"
                >
                  <span className="min-w-0 text-ink">{p.name} only</span>
                  <span className="tabular-nums text-muted-fg">
                    {p.now && (
                      <>
                        <span className="font-semibold text-ink">{formatRate(p.now.centsPerHour)}</span>{" "}
                        since {formatDate(p.now.effectiveFrom)}
                      </>
                    )}
                    {p.now && p.next && " · "}
                    {p.next && `${formatRate(p.next.centsPerHour)} from ${formatDate(p.next.effectiveFrom)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="border-t border-line px-4 sm:px-5">
            <Disclosure label="Rate history" count={history.length}>
              <ul className="divide-y divide-line border-t border-line">
                {history.map((r) => (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-body"
                  >
                    <span className="tabular-nums">
                      <span
                        className={inForce.has(r.id) ? "font-semibold text-ink" : "text-muted-fg line-through"}
                      >
                        {formatRate(r.centsPerHour)}
                      </span>
                      <span className="text-muted-fg">
                        {" "}from {formatDate(r.effectiveFrom)}
                        {r.program && `, ${r.program.name} only`}
                        {!inForce.has(r.id) && ", replaced"}
                      </span>
                    </span>
                    <span className="text-xs text-muted-fg">
                      Set by {r.createdBy.name ?? r.createdBy.email} · {formatDate(r.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          </div>
        </>
      )}
    </Section>
  );
}

/** The hours an amount is made of, and the missed time that is not in it. */
function monthHint(m: MonthPay): string {
  const hours = m.minutes > 0 ? `for ${formatDuration(m.minutes)}` : "no paid hours";
  return m.missedMinutes > 0 ? `${hours} · ${formatDuration(m.missedMinutes)} missed, not paid` : hours;
}
