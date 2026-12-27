/**
 * What a mentor is owed for the hours they log, worked out with no database.
 *
 * Freshlog owns hours and rates; FreshWeek owns what was billed and paid. This
 * module is the one place the two meet: it turns a mentor's rate rows and
 * sessions into the `PayableSession[]` the payroll contract promises
 * (`payroll-api/contract.ts`), and into the monthly figures My pay and a
 * mentor's page show. Everything here is pure, so every rule below is pinned by a unit test.
 *
 * The rules, all of them decisions:
 *
 *   - A RATE is a row that is only ever added. The one in force on day D is
 *     the row with the latest `effectiveFrom` on or before D; two rows on the
 *     same day are a correction, and the newer row (by `createdAt`, then id)
 *     wins. A rate of 0 is a real rate: from that day, nothing is paid.
 *   - A rate may name a PROGRAM. Then it is the mentor's rate in that program
 *     only, and there it wins over their general rate (one naming no
 *     program) — for a mentor two departments pay differently. A session is
 *     priced by its own program's rates first; a day none of them covers yet
 *     falls back to the general rate, and with neither it is not paid.
 *   - A session is PAYABLE when it is ACTIVE, has minutes and the student
 *     ATTENDED. Out-of-plan "extra" time is paid (it was work). Voided and
 *     rescheduled sessions are not.
 *   - A MISSED session, one the student did not attend, is NOT PAID FOR NOW.
 *     Until 2 December 2026 it was paid like any other ("the mentor turned
 *     up"). Then it turned out mentors are paid differently for missed hours,
 *     and the founders' answer was: leave them out of the salary for now,
 *     count them separately, and show them inside no total. So they are
 *     `missedSessions` — a list of their own, with no rate — and neither
 *     their minutes nor any money for them is in a figure of payable hours,
 *     here or in FreshWeek. When their rate is set, this is the rule to
 *     change; do not fold them back into `payableSessions` before then.
 *   - Nothing dated before the mentor's FIRST rate is payable: those hours
 *     were not paid by the hour, and a rate set today must not price last
 *     year's diary.
 *
 * MONEY. A session's amount is minutes × centsPerHour / 60 cents, which is
 * usually not a whole cent (25 min at $25/h is 1041.66… cents). So nothing is
 * rounded per session: a total is the exact sum of minutes × centsPerHour
 * ("cent-minutes"), divided by 60 once, and rounded half-up once, when it is
 * shown.
 */

import type { MissedSession, PayableSession, PayRate } from "@/lib/payroll-api/contract";
import { MONTHS, toDateInputValue } from "@/lib/format";
import { programToday } from "@/lib/when";

/** One `MentorPayRate` row, as much of it as the rules read. */
export type RateRow = {
  id: string;
  centsPerHour: number;
  /** UTC midnight of the calendar day it starts, like `Session.date`. */
  effectiveFrom: Date;
  createdAt: Date;
  /** Null or absent: every program. Set: this program only, where it wins. */
  programId?: string | null;
  /** That program's name, for display. */
  programName?: string | null;
};

/** One `Session`, flattened to what the rules and the contract read. */
export type SessionForPay = {
  id: string;
  /** UTC midnight of the day it was held. */
  date: Date;
  /** When it was first logged. */
  createdAt: Date;
  minutes: number;
  status: string;
  attended: boolean;
  withinPlan: boolean;
  studentAnswer: string | null;
  /** The student's name, or their email when they have none. */
  student: string;
  /** The program's name. */
  program: string;
  /** The program's id, which a program's own rate is matched by. */
  programId?: string;
};

/** Newer first: the later `createdAt`, then the greater id. */
function newer(a: RateRow, b: RateRow): boolean {
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t !== 0) return t > 0;
  return a.id > b.id;
}

/**
 * The rate row in force on `day`, or null when none has started by then.
 *
 * For a session in `programId`, that program's own rates come first, and a day
 * none of them covers falls back to the general rates. Without a program,
 * only the general rates count: "your rate" means the one that is not tied to
 * a program.
 */
export function rateOn(
  rates: readonly RateRow[],
  day: Date,
  programId?: string | null
): RateRow | null {
  if (programId) {
    const own = latestOn(
      rates.filter((r) => r.programId === programId),
      day
    );
    if (own) return own;
  }
  return latestOn(
    rates.filter((r) => !r.programId),
    day
  );
}

/** Of these rows, the one in force on `day`: the latest start, newest on a tie. */
function latestOn(rates: readonly RateRow[], day: Date): RateRow | null {
  const at = day.getTime();
  let best: RateRow | null = null;
  for (const r of rates) {
    const from = r.effectiveFrom.getTime();
    if (from > at) continue;
    if (
      !best ||
      from > best.effectiveFrom.getTime() ||
      (from === best.effectiveFrom.getTime() && newer(r, best))
    ) {
      best = r;
    }
  }
  return best;
}

/**
 * The schedule as it actually applies: one row per start day and program —
 * the one that won its day — ascending, a day's general rate before its
 * program rates. A row corrected on the same day never priced anything, so
 * it is not part of the schedule.
 */
export function rateSchedule(rates: readonly RateRow[]): RateRow[] {
  const byDay = new Map<string, RateRow>();
  for (const r of rates) {
    const key = `${r.effectiveFrom.getTime()}|${r.programId ?? ""}`;
    const held = byDay.get(key);
    if (!held || newer(r, held)) byDay.set(key, r);
  }
  return [...byDay.values()].sort(
    (a, b) =>
      a.effectiveFrom.getTime() - b.effectiveFrom.getTime() ||
      Number(Boolean(a.programId)) - Number(Boolean(b.programId)) ||
      (a.programName ?? "").localeCompare(b.programName ?? "")
  );
}

/**
 * The next rate already set to take over from the one in force on `day`, in
 * one program or (with none named) as the general rate. Null when nothing set
 * so far will change it: a general rate starting later is no news in a
 * program whose own rate wins over it.
 */
export function nextRate(
  rates: readonly RateRow[],
  day: Date,
  programId?: string | null
): RateRow | null {
  const now = rateOn(rates, day, programId);
  for (const r of rateSchedule(rates)) {
    if (r.effectiveFrom.getTime() <= day.getTime()) continue;
    const then = rateOn(rates, r.effectiveFrom, programId);
    if (then && then.id !== now?.id) return then;
  }
  return null;
}

/** The day pay by the hour started, or null for somebody with no rate. */
export function paidFrom(rates: readonly RateRow[]): Date | null {
  let first: Date | null = null;
  for (const r of rates) {
    if (!first || r.effectiveFrom.getTime() < first.getTime()) first = r.effectiveFrom;
  }
  return first;
}

/**
 * Could this session be paid for at all, whatever the rate and whether or not
 * the student came? Attendance then splits these into payable and missed.
 */
function counts(s: { status: string; minutes: number }): boolean {
  return s.status === "ACTIVE" && s.minutes > 0;
}

/** Is this session paid for, whatever the rate? Never when it was missed. */
export function isPayable(s: {
  status: string;
  minutes: number;
  attended: boolean;
}): boolean {
  return counts(s) && s.attended;
}

/**
 * The schedule in the contract's words. Program rates go out too — a mentor
 * paid only in one program still has a rate — but each session already
 * carries the rate it was priced at, so FreshWeek bills by those and reads
 * these only to show a figure. It reads the last row of a day as that day's
 * rate, so a day's general rate is put after its program rates.
 */
export function contractRates(rates: readonly RateRow[]): PayRate[] {
  const schedule = rateSchedule(rates).sort(
    (a, b) =>
      a.effectiveFrom.getTime() - b.effectiveFrom.getTime() ||
      Number(!a.programId) - Number(!b.programId)
  );
  return schedule.map((r) => ({
    effectiveFrom: toDateInputValue(r.effectiveFrom),
    centsPerHour: r.centsPerHour,
  }));
}

/**
 * Every payable session, priced at the rate in force on its day, in the
 * contract's shape: ascending by date, then id. Empty for somebody with no
 * rate.
 */
export function payableSessions(
  rates: readonly RateRow[],
  sessions: readonly SessionForPay[]
): PayableSession[] {
  const out: PayableSession[] = [];
  for (const { session: s, rate } of inPaidHours(rates, sessions)) {
    if (!s.attended) continue;
    out.push({
      id: s.id,
      date: toDateInputValue(s.date),
      loggedAt: s.createdAt.toISOString(),
      minutes: s.minutes,
      centsPerHour: rate.centsPerHour,
      student: s.student,
      program: s.program,
      noShow: false,
      extra: !s.withinPlan,
      disputed: s.studentAnswer === "DISPUTED",
    });
  }
  return out.sort(byDateThenId);
}

/**
 * Every session the student missed that would have been payable had they
 * come, in the contract's shape: ascending by date, then id. Unpaid for now
 * (see the rules above), so it carries no rate and no amount. Empty for
 * somebody with no rate.
 */
export function missedSessions(
  rates: readonly RateRow[],
  sessions: readonly SessionForPay[]
): MissedSession[] {
  const out: MissedSession[] = [];
  for (const { session: s } of inPaidHours(rates, sessions)) {
    if (s.attended) continue;
    out.push({
      id: s.id,
      date: toDateInputValue(s.date),
      loggedAt: s.createdAt.toISOString(),
      minutes: s.minutes,
      student: s.student,
      program: s.program,
      extra: !s.withinPlan,
      disputed: s.studentAnswer === "DISPUTED",
    });
  }
  return out.sort(byDateThenId);
}

/**
 * The sessions pay by the hour reaches, attended or not, each with the rate
 * in force on its day: ACTIVE, with minutes, on or after the first rate, on a
 * day a rate covers.
 */
function inPaidHours(
  rates: readonly RateRow[],
  sessions: readonly SessionForPay[]
): { session: SessionForPay; rate: RateRow }[] {
  const from = paidFrom(rates);
  if (!from) return [];
  const out: { session: SessionForPay; rate: RateRow }[] = [];
  for (const s of sessions) {
    if (!counts(s)) continue;
    if (s.date.getTime() < from.getTime()) continue;
    // Null for a session in a program with no rate of its own yet, when the
    // mentor has no general rate either: not paid by the hour.
    const rate = rateOn(rates, s.date, s.programId);
    if (!rate) continue;
    out.push({ session: s, rate });
  }
  return out;
}

/** Ascending by day, then id. YYYY-MM-DD sorts as text in date order. */
function byDateThenId(a: { date: string; id: string }, b: { date: string; id: string }): number {
  const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return byText(a.date, b.date) || byText(a.id, b.id);
}

/** Exact cent-minutes (minutes × cents per hour) of some payable sessions. */
export function centMinutes(sessions: readonly Pick<PayableSession, "minutes" | "centsPerHour">[]): number {
  let total = 0;
  for (const s of sessions) total += s.minutes * s.centsPerHour;
  return total;
}

/**
 * Cent-minutes to whole cents, rounded half-up — the one rounding a total
 * gets. Exact in integers: cent-minutes stay far below 2^53.
 */
export function roundCents(centMinutes: number): number {
  return Math.floor((centMinutes + 30) / 60);
}

/**
 * Whole cents as dollars: 2000 → "$20", 2050 → "$20.50", 123456 →
 * "$1,234.56". Built from integers, never from a float division, and with the
 * cents dropped only when there are none — `formatMoney`'s convention.
 */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  const rest = abs % 100;
  return rest === 0
    ? `${sign}$${dollars}`
    : `${sign}$${dollars}.${String(rest).padStart(2, "0")}`;
}

/** A rate as people say it: "$25/h", "$22.50/h". */
export function formatRate(centsPerHour: number): string {
  return `${formatCents(centsPerHour)}/h`;
}

/** "2026-12" for a `YYYY-MM-DD` day. */
export function monthOf(day: string): string {
  return day.slice(0, 7);
}

/** "December 2026" for "2026-12". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** The month before or after: shiftMonth("2026-01", -1) is "2025-12". */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + by;
  const year = Math.floor(index / 12);
  return `${year}-${String(index - year * 12 + 1).padStart(2, "0")}`;
}

export type MonthPay = {
  /** "2026-12". */
  month: string;
  /** Payable sessions and their minutes. Nothing missed is in either. */
  sessions: number;
  minutes: number;
  /** Exact; divide by 60 for cents. */
  centMinutes: number;
  /** Rounded half-up once, for display. */
  cents: number;
  /** Missed sessions and their minutes: unpaid, and in no figure above. */
  missedSessions: number;
  missedMinutes: number;
};

/**
 * One month's payable sessions, totalled, with the month's missed sessions
 * counted beside them and never inside.
 */
export function monthPay(
  payable: readonly PayableSession[],
  month: string,
  missed: readonly MissedSession[] = []
): MonthPay {
  const inMonth = payable.filter((s) => monthOf(s.date) === month);
  const missedInMonth = missed.filter((s) => monthOf(s.date) === month);
  const cm = centMinutes(inMonth);
  return {
    month,
    sessions: inMonth.length,
    minutes: inMonth.reduce((n, s) => n + s.minutes, 0),
    centMinutes: cm,
    cents: roundCents(cm),
    missedSessions: missedInMonth.length,
    missedMinutes: missedInMonth.reduce((n, s) => n + s.minutes, 0),
  };
}

/**
 * Every month from `first` to `last` inclusive, newest first, empty months
 * included — a month with nothing logged is a month the mentor is owed
 * nothing, which is worth saying rather than skipping. Empty when `first` is
 * after `last`.
 */
export function monthsPay(
  payable: readonly PayableSession[],
  first: string,
  last: string,
  missed: readonly MissedSession[] = []
): MonthPay[] {
  const out: MonthPay[] = [];
  for (let m = last; m >= first; m = shiftMonth(m, -1)) out.push(monthPay(payable, m, missed));
  return out;
}

// ── Setting a rate ───────────────────────────────────────────────────────

/** $1,000 an hour: well past any real rate, and a typo's extra zero. */
export const MAX_CENTS_PER_HOUR = 100_000;

/**
 * "25", "25.5", "25.50" → cents, exactly, with no float in between. At most
 * two decimals; no sign, no exponent, no thousands separator.
 */
export function parseDollarsPerHour(raw: FormDataEntryValue | null): { value: number } | { error: string } {
  const text = String(raw ?? "").trim().replace(/^\$/, "");
  if (!text) return { error: "Enter the rate in US dollars an hour." };
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return { error: "Enter dollars and at most two decimals — 25 or 22.50." };
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (cents > MAX_CENTS_PER_HOUR) return { error: "A rate can be at most $1,000 an hour." };
  return { value: cents };
}

/**
 * The days a new rate may start on, as `YYYY-MM-DD`: from the first of this
 * month in Tashkent to the same day a year from today.
 */
export function rateDayBounds(now: Date = new Date()): { min: string; max: string } {
  const today = programToday(now);
  const [y, m, d] = today.split("-").map(Number);
  // Date.UTC rolls 29 February into 1 March, which is still "about a year".
  const max = toDateInputValue(new Date(Date.UTC(y + 1, m - 1, d)));
  return { min: `${today.slice(0, 7)}-01`, max };
}
