import { MONTHS, formatDate, toDateInputValue } from "@/lib/format";
import { daysAway } from "@/lib/when";

/**
 * The rules for the use-by date of a grant, in one place for the two that move
 * one: the student's own form (`setMentorAllocation`), one grant at a time, and
 * a program's list of dates (`moveDates`), many at once. Pure and safe in the
 * browser, so that list says before the button is pressed what the server will
 * answer after it.
 */

/** Hours that end this many days from today, today included, are ending soon. */
export const SOON_DAYS = 14;
/** Hours that ended this many days ago or fewer ended lately. */
export const LATELY_DAYS = 30;

export type DateGroup = "soon" | "ended" | "earlier";

/** Which of the page's three lists a date belongs in; null when it is far off. */
export function dateGroupOf(deadline: Date, now: Date): DateGroup | null {
  const days = daysAway(deadline, now);
  if (days > SOON_DAYS) return null;
  if (days >= 0) return "soon";
  return days >= -LATELY_DAYS ? "ended" : "earlier";
}

/**
 * A use-by date as the heading over its rows: how near it is in words, then the
 * day. `today` is the program's, `YYYY-MM-DD`. Within a month the words place
 * the date, so no year stands beside them in late December.
 */
export function dayHeading(deadline: Date, today: string): { text: string; near: boolean } {
  const days = Math.round((deadline.getTime() - Date.parse(today)) / (24 * 60 * 60 * 1000));
  const how =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : days > 1
          ? `In ${days} days`
          : days === -1
            ? "Ended yesterday"
            : `Ended ${-days} days ago`;
  const day =
    Math.abs(days) <= LATELY_DAYS
      ? `${MONTHS[deadline.getUTCMonth()]} ${deadline.getUTCDate()}`
      : formatDate(deadline);
  return { text: `${how}, ${day}`, near: days === 0 || days === 1 };
}

/** Rows that stand in date order, one group for each date. */
export function byDay<R extends { deadline: Date }>(rows: readonly R[]): { day: string; rows: R[] }[] {
  const groups: { day: string; rows: R[] }[] = [];
  for (const row of rows) {
    const day = toDateInputValue(row.deadline);
    const last = groups.at(-1);
    if (last?.day === day) last.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

/** Rows that stayed, under each reason once, in the order the reasons came. */
export function byReason<R extends { why: string }>(left: readonly R[]): { why: string; rows: R[] }[] {
  const groups = new Map<string, R[]>();
  for (const row of left) groups.set(row.why, [...(groups.get(row.why) ?? []), row]);
  return [...groups].map(([why, rows]) => ({ why, rows }));
}

export const ARCHIVED_STUDENT =
  "This student is archived. Restore them before changing their time.";

export const archivedMentor = (name: string) =>
  `${name} is archived. Move this time to another mentor instead.`;

export const poolBesideBank = (programName: string) =>
  `This student's hours in ${programName} are in an hour bank. Pick the mentor to give part of it to, or add these minutes to the bank itself.`;

/** Time handed out of a bank may not outlive the bank. */
export function pastBank(to: Date, bankEnds: Date | null): string | null {
  return bankEnds && to > bankEnds
    ? `Their hour bank runs out on ${formatDate(bankEnds)}, so time given from it can't be dated past it.`
    : null;
}

/** A visitor's time may not outlive the placement they came on. */
export function pastExchange(to: Date, exchangeEnds: Date | null): string | null {
  return exchangeEnds && to > exchangeEnds
    ? `The exchange runs out on ${formatDate(exchangeEnds)}, so these hours can't be dated past it.`
    : null;
}

/** What has to be known about a grant to say whether its date may move. */
export type DatedGrant = {
  id: string;
  studentId: string;
  /** A mentor's time, the student's hour bank, or time nobody is assigned to yet. */
  kind: "mentor" | "bank" | "pool";
  deadline: Date;
  studentArchived: boolean;
  /** Said instead of a move when the mentor has left. */
  mentorRefusal: string | null;
  /** The student's hour bank in this program ends on this day; null without one. */
  bankEnds: Date | null;
  /** The exchange they are here on ends on this day; null when they are not. */
  exchangeEnds: Date | null;
};

/** Why this grant keeps the date it has, or null when it moves. */
export function staysBecause(
  grant: DatedGrant,
  to: Date,
  programName: string
): string | null {
  if (grant.studentArchived) return ARCHIVED_STUDENT;
  if (grant.mentorRefusal) return grant.mentorRefusal;
  const day = toDateInputValue(grant.deadline);
  const wanted = toDateInputValue(to);
  // Forward only. A shorter date is a decision about one student, on their page.
  if (day === wanted) return `Already ends on ${formatDate(to)}.`;
  if (day > wanted) return `Already ends later, on ${formatDate(grant.deadline)}.`;
  if (grant.bankEnds && grant.kind === "pool") return poolBesideBank(programName);
  // Beside a bank a mentor's time is the bank's, and answers to the bank's date
  // alone, as the student's form has it.
  if (grant.bankEnds && grant.kind === "mentor") return pastBank(to, grant.bankEnds);
  return pastExchange(to, grant.exchangeEnds);
}

/**
 * What happens to each picked grant. A bank goes before the time given out of
 * it: picked together they move together, whichever was listed first.
 */
export function planMoves<G extends DatedGrant>(
  picked: readonly G[],
  to: Date,
  programName: string
): { moves: G[]; stays: { grant: G; why: string }[] } {
  const moves: G[] = [];
  const stays: { grant: G; why: string }[] = [];
  const bankMoved = new Set<string>();
  const banksFirst = [...picked].sort(
    (a, b) => Number(b.kind === "bank") - Number(a.kind === "bank")
  );
  for (const grant of banksFirst) {
    const why = staysBecause(
      bankMoved.has(grant.studentId) ? { ...grant, bankEnds: to } : grant,
      to,
      programName
    );
    if (why) stays.push({ grant, why });
    else {
      moves.push(grant);
      if (grant.kind === "bank") bankMoved.add(grant.studentId);
    }
  }
  return { moves, stays };
}
