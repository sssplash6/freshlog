import { PayRateForm } from "@/components/forms/pay-rate-form";
import { PersonCell } from "@/components/person-chip";
import { EmptyState } from "@/components/ui/empty-state";
import { PageTitle, Section } from "@/components/ui/section";
import { Table, Td, Tr, type Column } from "@/components/ui/table";
import { canActAsMentor, USER_STATUS } from "@/lib/constants";
import { requirePlatformAdmin } from "@/lib/dal";
import { formatDate, formatDuration } from "@/lib/format";
import {
  formatCents,
  formatRate,
  monthLabel,
  monthPay,
  rateDayBounds,
  type MonthPay,
  type RateRow,
} from "@/lib/pay";
import { prisma } from "@/lib/prisma";
import { mentorPayScreen, ratesNow } from "@/lib/screens/mentor-pay";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Mentor pay" };

/**
 * What each mentor is paid per logged hour, and what that comes to.
 *
 * Platform admins only, and nobody else sees a rate anywhere in the app but
 * the mentor it belongs to (`/mentor/pay`). Freshlog sets rates and counts
 * hours; FreshWeek's payroll reads both through /api/payroll/v1 and is where
 * a mentor files for pay and is paid. So the figures here are what is owed by
 * the hours, not what has been paid.
 *
 * Missed sessions are not paid for now (2 December 2026): a month's missed
 * time is said on a line of its own, under hours and an amount it is no part of.
 */

/** A month's hours and amount, in one cell, with missed time on its own line. */
function MonthCell({ pay }: { pay: MonthPay | null }) {
  if (!pay) return <span className="text-muted-fg">—</span>;
  return (
    <span className="flex flex-col tabular-nums">
      <span>
        {formatDuration(pay.minutes)}
        <span className="text-muted-fg"> · {formatCents(pay.cents)}</span>
      </span>
      {pay.missedMinutes > 0 && (
        <span className="text-xs text-muted-fg">{formatDuration(pay.missedMinutes)} missed, not paid</span>
      )}
    </span>
  );
}

/**
 * Today's rate and since when, with the next one if it is already set; then
 * any program's own rate, which wins over it in that program.
 */
function RateCell({ rates, today }: { rates: RateRow[]; today: Date }) {
  if (rates.length === 0) return <span className="text-muted-fg">Not paid by the hour</span>;
  const { general, now, next, byProgram } = ratesNow(rates, today);
  return (
    <span className="flex flex-col">
      {general.length === 0 ? null : now ? (
        <span>
          <span className="font-semibold">{formatRate(now.centsPerHour)}</span>
          <span className="text-muted-fg"> since {formatDate(now.effectiveFrom)}</span>
        </span>
      ) : (
        <span className="text-muted-fg">No rate yet</span>
      )}
      {next && (
        <span className="text-xs text-muted-fg">
          {formatRate(next.centsPerHour)} from {formatDate(next.effectiveFrom)}
        </span>
      )}
      {byProgram.map((p) => (
        <span key={p.id} className="text-xs">
          <span className="font-semibold">{formatRate(p.rate.centsPerHour)}</span>
          <span className="text-muted-fg">
            {" "}in {p.name}
            {p.rate.effectiveFrom.getTime() > today.getTime()
              ? ` from ${formatDate(p.rate.effectiveFrom)}`
              : ` since ${formatDate(p.rate.effectiveFrom)}`}
          </span>
        </span>
      ))}
    </span>
  );
}

export default async function MentorPayPage() {
  await requirePlatformAdmin();

  const [screen, programs] = await Promise.all([
    mentorPayScreen(),
    prisma.program.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const { todayText, today, thisMonth, lastMonth, roster, pay, history, inForce } = screen;
  const pickable = roster.filter((p) => canActAsMentor(p) && p.status !== USER_STATUS.ARCHIVED);

  const { min, max } = rateDayBounds();
  const columns: Column[] = [
    { label: "Mentor" },
    { label: "Rate" },
    { label: monthLabel(thisMonth), align: "right" },
    { label: monthLabel(lastMonth), align: "right" },
  ];
  const historyColumns: Column[] = [
    { label: "Mentor" },
    { label: "Rate" },
    { label: "From" },
    { label: "Set by" },
  ];

  return (
    <div className="space-y-4">
      <PageTitle
        backHref="/settings/platform"
        backLabel="Platform"
        title="Mentor pay"
        subtitle="What each mentor is paid per logged hour. FreshWeek's payroll reads these hours and rates; mentors file for pay and are paid there."
      />

      <Section
        title="Set a rate"
        eyebrow="Only platform admins see rates; each mentor sees their own."
      >
        <PayRateForm
          mentors={pickable.map((p) => ({ value: p.id, label: p.name ?? p.email, hint: p.email }))}
          programs={programs.map((p) => ({ value: p.id, label: p.name }))}
          min={min}
          max={max}
          today={todayText}
        />
      </Section>

      <Section
        title="Mentors"
        count={roster.length}
        eyebrow="Payable hours: every session a student attended from the first rate on, extra time included. Missed sessions are not paid for now and are counted separately."
      >
        {roster.length === 0 ? (
          <EmptyState framed={false} title="No mentors">
            Register a mentor first.
          </EmptyState>
        ) : (
          <Table framed={false} columns={columns} label="Mentors">
            {roster.map((p) => {
              const mine = pay.get(p.id);
              return (
                <Tr key={p.id}>
                  <Td>
                    <PersonCell person={p} href={`/mentors/${p.id}`} />
                  </Td>
                  <Td label="Rate">
                    <RateCell rates={mine?.rates ?? []} today={today} />
                  </Td>
                  <Td label={monthLabel(thisMonth)} align="right">
                    <MonthCell pay={mine ? monthPay(mine.payable, thisMonth, mine.missed) : null} />
                  </Td>
                  <Td label={monthLabel(lastMonth)} align="right">
                    <MonthCell pay={mine ? monthPay(mine.payable, lastMonth, mine.missed) : null} />
                  </Td>
                </Tr>
              );
            })}
          </Table>
        )}
      </Section>

      <Section
        title="Rate history"
        count={history.length}
        eyebrow="Rates are only ever added. A rate set again for the same day replaces the earlier one."
      >
        {history.length === 0 ? (
          <EmptyState framed={false} title="No rates set">
            Set a mentor&apos;s first rate above.
          </EmptyState>
        ) : (
          <Table framed={false} columns={historyColumns} label="Rate history">
            {history.map((r) => (
              <Tr key={r.id}>
                <Td>
                  <PersonCell person={r.mentor} secondary={false} />
                </Td>
                <Td label="Rate">
                  <span className={inForce.has(r.id) ? "font-semibold" : "text-muted-fg line-through"}>
                    {formatRate(r.centsPerHour)}
                  </span>
                  {!inForce.has(r.id) && <span className="text-xs text-muted-fg"> replaced</span>}
                  {r.program && <span className="text-xs text-muted-fg"> in {r.program.name}</span>}
                </Td>
                <Td label="From">{formatDate(r.effectiveFrom)}</Td>
                <Td label="Set by" tone="muted">
                  {r.createdBy.name ?? r.createdBy.email} · {formatDate(r.createdAt)}
                </Td>
              </Tr>
            ))}
          </Table>
        )}
      </Section>
    </div>
  );
}
