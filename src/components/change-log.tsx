import { PersonBadge, PersonChip } from "@/components/person-chip";
import { Section } from "@/components/ui/section";
import { STUDENT_CHANGE } from "@/lib/constants";
import {
  formatDate,
  formatDateTime,
  formatDuration,
  formatMoney,
  toDateInputValue,
} from "@/lib/format";
import type { StudentChangeEntry } from "@/lib/screens/student-changes";
import { programWallClock } from "@/lib/when";

/**
 * A student's change log as a list: who, what they changed, from what to what,
 * and when. One card per day, the way a chat groups its messages, because the
 * question this list is opened with is "what happened on the day it went
 * wrong".
 *
 * Each row is a sentence whose subject is the person who made the change, in
 * semibold, so a column of them is read by who acted before it is read by
 * what. The values are the ledger's own formats (`formatDuration`,
 * `formatDate`, `formatMoney`): a row here must read the same as the figure it
 * explains on the student's page.
 */

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A stored date as the app says dates; anything else as it was written. */
const dateOr = (value: string | null, none: string) =>
  value === null
    ? none
    : ISO_DAY.test(value)
      ? formatDate(new Date(`${value}T00:00:00.000Z`))
      : value;

const minutes = (value: string | null) => formatDuration(Number(value ?? 0));
const money = (value: string | null) =>
  value === null ? "nothing" : formatMoney(Number(value));

/** Whose time a grant's row is about: a mentor's, the hour bank, or nobody's yet. */
function Holding({ entry }: { entry: StudentChangeEntry }) {
  if (entry.mentor) {
    return (
      <>
        the time with{" "}
        <PersonChip person={entry.mentor} size="sm" href={`/mentors/${entry.mentor.id}`} />
      </>
    );
  }
  return <>{entry.bank ? "the hour bank" : "the unassigned time"}</>;
}

/**
 * A row in two halves: what was done, to follow the name of who did it, and
 * the values it went between, which the row sets on a line of their own.
 *
 * On one line they read "…the time with (Akmal Karimov) : 4h → 5h": a colon
 * adrift after a chip, and a date pair that broke across two lines in the
 * middle of its arrow. Apart, every row's figures start at the same left edge
 * and a column of them is read without reading the sentences.
 */
function describe(entry: StudentChangeEntry): {
  what: React.ReactNode;
  change?: { from: string; to: string };
} {
  const { from, to } = entry;
  switch (entry.kind) {
    case STUDENT_CHANGE.HOURS:
      return {
        what: (
          <>
            changed <Holding entry={entry} />
          </>
        ),
        change: { from: minutes(from), to: minutes(to) },
      };
    case STUDENT_CHANGE.DEADLINE:
      return {
        what: (
          <>
            moved the use-by date of <Holding entry={entry} />
          </>
        ),
        change: { from: dateOr(from, "no date"), to: dateOr(to, "no date") },
      };
    case STUDENT_CHANGE.PAID:
      return {
        what: (
          <>
            changed the amount paid for <Holding entry={entry} />
          </>
        ),
        change: { from: money(from), to: money(to) },
      };
    case STUDENT_CHANGE.TASK_DUE:
      return {
        what: <>moved the due date of “{entry.subject ?? "a task"}”</>,
        change: { from: dateOr(from, "no date"), to: dateOr(to, "no date") },
      };
    case STUDENT_CHANGE.ENROLLED:
      return { what: <>enrolled them in {to ?? "a program"}</> };
    case STUDENT_CHANGE.UNENROLLED:
      return { what: <>took them off {from ?? "a program"}</> };
    case STUDENT_CHANGE.MOVED:
      return {
        what: <>moved their enrollment</>,
        change: { from: from ?? "a program", to: to ?? "another" },
      };
    case STUDENT_CHANGE.NAME:
      return {
        what: <>changed their name</>,
        change: { from: from ?? "no name", to: to ?? "no name" },
      };
    case STUDENT_CHANGE.EMAIL:
      return {
        what: <>changed their sign-in email</>,
        change: { from: from ?? "none", to: to ?? "none" },
      };
    case STUDENT_CHANGE.TELEGRAM:
      return {
        what: <>changed their Telegram</>,
        change: { from: from ? `@${from}` : "not set", to: to ? `@${to}` : "not set" },
      };
    case STUDENT_CHANGE.APPROVED:
      return { what: <>approved their registration</> };
    case STUDENT_CHANGE.ARCHIVED:
      return { what: <>archived them</> };
    case STUDENT_CHANGE.RESTORED:
      return { what: <>restored them from the archive</> };
    default:
      // A kind written by a newer build than this one. Shown as what it holds,
      // never dropped: a log that hides the rows it cannot name is a log with
      // holes in it.
      return {
        what: <>made a change</>,
        change: { from: from ?? "none", to: to ?? "none" },
      };
  }
}

/** A row's program is already in its sentence when the sentence is about a program. */
const NAMES_ITS_PROGRAM: readonly string[] = [
  STUDENT_CHANGE.ENROLLED,
  STUDENT_CHANGE.UNENROLLED,
  STUDENT_CHANGE.MOVED,
];

function ChangeRow({ entry, showProgram }: { entry: StudentChangeEntry; showProgram: boolean }) {
  const wall = programWallClock(entry.at);
  const time = `${String(wall.getUTCHours()).padStart(2, "0")}:${String(wall.getUTCMinutes()).padStart(2, "0")}`;
  const program =
    showProgram && entry.program && !NAMES_ITS_PROGRAM.includes(entry.kind)
      ? entry.program.name
      : null;
  const { what, change } = describe(entry);
  return (
    <li className="flex items-start gap-3 px-4 py-2 sm:px-5">
      {entry.by ? (
        <PersonBadge person={entry.by} className="mt-0.5 shrink-0" />
      ) : (
        <span aria-hidden="true" className="initials mt-0.5 h-6 w-6 shrink-0 rounded-full bg-fill" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-body leading-relaxed text-ink wrap-anywhere">
          <span className="font-semibold">
            {entry.by ? (entry.by.name ?? entry.by.email) : "Somebody no longer here"}
          </span>{" "}
          {what}
        </p>
        {change && (
          // The arrow sits between two values, never at the end of a line.
          <p className="text-body font-medium tabular-nums text-ink wrap-anywhere">
            {change.from} → {change.to}
          </p>
        )}
        <p className="mt-0.5 text-xs text-muted-fg">
          <time dateTime={entry.at.toISOString()} title={formatDateTime(entry.at)} className="tabular-nums">
            {time}
          </time>
          {program && <> · {program}</>}
        </p>
      </div>
    </li>
  );
}

export function ChangeLog({
  entries,
  showProgram,
  footer,
}: {
  entries: readonly StudentChangeEntry[];
  /** Name each row's program: for a reader who sees more than one of the student's. */
  showProgram: boolean;
  /** Closes the last day's card: the pager. */
  footer?: React.ReactNode;
}) {
  // The program's days, not the reader's or UTC's: a change made at 01:00 in
  // Tashkent belongs to the day the admin who made it was in.
  const days: { key: string; title: string; rows: StudentChangeEntry[] }[] = [];
  for (const entry of entries) {
    const wall = programWallClock(entry.at);
    const key = toDateInputValue(wall);
    const last = days[days.length - 1];
    if (last?.key === key) last.rows.push(entry);
    else days.push({ key, title: formatDate(wall), rows: [entry] });
  }

  return (
    <>
      {days.map((day, i) => (
        <Section key={day.key} title={day.title}>
          <ul className="divide-y divide-line">
            {day.rows.map((entry) => (
              <ChangeRow key={entry.id} entry={entry} showProgram={showProgram} />
            ))}
          </ul>
          {i === days.length - 1 && footer}
        </Section>
      ))}
    </>
  );
}
