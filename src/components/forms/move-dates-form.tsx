"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";

import { Avatar } from "@/components/avatar";
import { AlertIcon, CheckIcon } from "@/components/icons";
import { ExpandableText } from "@/components/expandable-text";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedRadio } from "@/components/ui/segmented";
import { SubmitButton } from "@/components/ui/submit-button";
import {
  moveDates,
  undoMoveDates,
  type MoveDatesState,
  type MovedGrant,
} from "@/lib/actions/move-dates";
import { cn } from "@/lib/cn";
import { formatDate, formatDuration, toDateInputValue } from "@/lib/format";
import { LATELY_DAYS, SOON_DAYS, planMoves, type DateGroup } from "@/lib/grant-dates";
import type { ListedDate } from "@/lib/screens/program-dates";

/**
 * A program's use-by dates: tick rows, choose one day, press one button.
 *
 * What the button will do is worked out here by the rules the server applies
 * (`planMoves`), so every row says its new date, or why it keeps its old one,
 * before anything is saved. The server decides again from its own rows.
 */

const FILTERS: { value: DateGroup; long: string; short: string; none: string }[] = [
  {
    value: "soon",
    long: `Ends in ${SOON_DAYS} days`,
    short: `Next ${SOON_DAYS} days`,
    none: `No unused hours end in the next ${SOON_DAYS} days`,
  },
  {
    value: "ended",
    long: `Ended in the last ${LATELY_DAYS} days`,
    short: `Last ${LATELY_DAYS} days`,
    none: `No unused hours ended in the last ${LATELY_DAYS} days`,
  },
  { value: "earlier", long: "Ended earlier", short: "Earlier", none: "No unused hours ended earlier" },
];

const dayOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const studentsWord = (n: number) => `${n} student${n === 1 ? "" : "s"}`;
const whoseOf = (row: ListedDate) =>
  row.kind === "bank" ? "Hour bank" : (row.mentor?.name ?? "Not assigned yet");

export function MoveDatesForm({
  programId,
  programName,
  rows,
  today,
  usual,
}: {
  programId: string;
  programName: string;
  rows: ListedDate[];
  /** The program's today, `YYYY-MM-DD`: no date is moved into the past. */
  today: string;
  /** Dates this program uses most, offered as one tap. */
  usual: string[];
}) {
  const [filter, setFilter] = useState<DateGroup>(
    () => FILTERS.find((f) => rows.some((r) => r.group === f.value))?.value ?? "soon"
  );
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [date, setDate] = useState("");
  // The date field keeps its own value, so writing one into it is a new field.
  const [dateKey, setDateKey] = useState(0);
  const setDateTo = (day: string) => {
    setDate(day);
    setDateKey((k) => k + 1);
  };

  /** The last answer, whichever of the two actions gave it. */
  const [answer, act, pending] = useActionState(
    async (prev: MoveDatesState, data: FormData): Promise<MoveDatesState> => {
      let next: MoveDatesState;
      try {
        next = await (data.has("undo") ? undoMoveDates : moveDates)(prev, data);
      } catch {
        // No connection, or a server that stopped halfway: whether it saved is
        // not known here, and saying either would be a guess.
        return { ok: false, error: "freshlog did not answer. Reload the page to see what was saved." };
      }
      if (next?.ok) {
        setTicked(new Set());
        setDateTo("");
      }
      return next;
    },
    null
  );

  // The answer is above the list and the button is below it, so the page goes
  // to the answer: a move that worked must not look like nothing happened.
  const answerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!answer) return;
    answerRef.current?.focus({ preventScroll: true });
    answerRef.current?.scrollIntoView({ block: "nearest" });
  }, [answer]);

  const shown = rows.filter((r) => r.group === filter);
  // Ticks are kept while the reader looks at another list, but only the ones
  // on screen are ever acted on.
  const picked = shown.filter((r) => ticked.has(r.id));
  const plan = date ? planMoves(picked, dayOf(date), programName) : null;
  const why = new Map(plan?.stays.map((s) => [s.grant.id, s.why]));
  const all = shown.length > 0 && picked.length === shown.length;

  const tick = (ids: string[], on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      for (const id of ids) if (on) next.add(id);
        else next.delete(id);
      return next;
    });

  return (
    <div className="space-y-4">
      {answer && (
        <div ref={answerRef} tabIndex={-1} className="scroll-mt-20 outline-none">
          <Answer answer={answer} programId={programId} act={act} pending={pending} />
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState icon={<CheckIcon />} title="No dates to move">
          No unused hours in {programName} have ended or end in the next {SOON_DAYS} days.
        </EmptyState>
      ) : (
        <>
          <SegmentedRadio
            name="show"
            legend={<span className="sr-only">Which hours</span>}
            defaultValue={filter}
            onChange={(v) => setFilter(v as DateGroup)}
            options={FILTERS.map((f) => ({
              value: f.value,
              label: (
                <>
                  <span className="max-sm:hidden">{f.long}</span>
                  <span className="sm:hidden">{f.short}</span>
                </>
              ),
              count: rows.filter((r) => r.group === f.value).length,
            }))}
          />

          {shown.length === 0 ? (
            <EmptyState icon={<CheckIcon />} title={FILTERS.find((f) => f.value === filter)!.none} />
          ) : (
            <form
              action={act}
              className="gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start"
            >
              <input type="hidden" name="programId" value={programId} />
              {picked.map((r) => (
                <input
                  key={r.id}
                  type="hidden"
                  name="grant"
                  value={`${r.id}|${toDateInputValue(r.deadline)}`}
                />
              ))}

              <div className="ui-box overflow-clip rounded-xl bg-surface shadow-sm">
                <PickAll
                  checked={all}
                  some={picked.length > 0 && !all}
                  onChange={(on) => tick(shown.map((r) => r.id), on)}
                  label={
                    picked.length > 0
                      ? `${picked.length} of ${shown.length} picked`
                      : shown.length === 1
                        ? "Pick it"
                        : `Pick all ${shown.length}`
                  }
                  total={`${formatDuration(shown.reduce((sum, r) => sum + r.unused, 0))} unused`}
                />
                <ul className="divide-y divide-line/70">
                  {shown.map((r) => (
                    <Row
                      key={r.id}
                      row={r}
                      checked={ticked.has(r.id)}
                      onChange={(on) => tick([r.id], on)}
                      to={date && ticked.has(r.id) ? date : null}
                      stays={why.get(r.id) ?? null}
                    />
                  ))}
                </ul>
              </div>

              <MovePanel
                picked={picked.length}
                students={new Set(plan?.moves.map((r) => r.studentId)).size}
                moves={plan?.moves.length ?? 0}
                date={date}
                pending={pending}
                usual={usual}
                onUsual={setDateTo}
              >
                <DateField
                  key={dateKey}
                  name="date"
                  label="New date"
                  min={today}
                  defaultValue={date}
                  onChange={setDate}
                />
              </MovePanel>
            </form>
          )}
        </>
      )}
    </div>
  );
}

const BOX = "h-5 w-5 shrink-0 cursor-pointer accent-brand";

function PickAll({
  checked,
  some,
  onChange,
  label,
  total,
}: {
  checked: boolean;
  some: boolean;
  onChange: (on: boolean) => void;
  label: string;
  total: string;
}) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-line px-4 text-sm sm:px-5">
      <input
        type="checkbox"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = some;
        }}
        onChange={(e) => onChange(e.target.checked)}
        className={BOX}
      />
      <span className="font-medium text-ink">{label}</span>
      <span className="ml-auto text-xs tabular-nums text-muted-fg">{total}</span>
    </label>
  );
}

function Row({
  row,
  checked,
  onChange,
  to,
  stays,
}: {
  row: ListedDate;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** The chosen day, once this row is picked. */
  to: string | null;
  stays: string | null;
}) {
  const own = formatDate(row.deadline);
  const moves = to !== null && !stays;
  return (
    <li>
      <label
        className={cn(
          "pick-row flex min-h-16 cursor-pointer items-center gap-3 px-4 py-3 transition-colors sm:px-5",
          checked ? "bg-brand-soft/60" : "hover:bg-fill/60"
        )}
      >
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className={BOX}
        />
        <Avatar person={row.student} className="h-9 w-9 shrink-0 text-xs" />
        {/* On a phone the date is a third line under the name, where "December
            31 → January 31, 2027" has room; from `sm` it is a column. */}
        <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 sm:grid-cols-[minmax(0,1fr)_5rem_15rem]">
          <span className="min-w-0">
            <span className="block min-w-0 break-words text-body font-semibold text-ink">
              {row.student.name ?? row.student.email}
            </span>
            <span className="block text-xs text-muted-fg">{whoseOf(row)}</span>
          </span>
          <span className="text-right text-body font-semibold tabular-nums text-ink">
            {formatDuration(row.unused)}
          </span>
          <span className="text-sm max-sm:col-span-2 max-sm:mt-1 sm:text-right">
            <span className={moves ? "text-muted-fg" : "text-ink"}>{own}</span>
            {moves && (
              <span className="whitespace-nowrap font-semibold text-ink">
                {" "}
                → {formatDate(dayOf(to))}
              </span>
            )}
          </span>
          {stays && (
            <span className="col-span-full mt-1 flex items-start gap-1.5 text-xs text-warn-ink">
              <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>Stays as it is. {stays}</span>
            </span>
          )}
        </span>
      </label>
    </li>
  );
}

/**
 * The date and the one button. Beside the list where there is room, and pinned
 * above the tab bar on a phone, in reach while the rows scroll under it.
 */
function MovePanel({
  picked,
  moves,
  students,
  date,
  pending,
  usual,
  onUsual,
  children,
}: {
  picked: number;
  moves: number;
  students: number;
  date: string;
  pending: boolean;
  usual: string[];
  onUsual: (day: string) => void;
  /** The date field. */
  children: React.ReactNode;
}) {
  const heading = useId();
  const chosen = date ? formatDate(dayOf(date)) : null;
  const staying = picked - moves;
  const says =
    picked === 0
      ? "Pick the rows to move, then the new date."
      : !chosen
        ? `${picked} picked. Choose the new date.`
        : moves === 0
          ? `None of the picked rows can move to ${chosen}.`
          : `${studentsWord(students)} can use these hours until ${chosen}. ${
              students === 1 ? "They get" : "Each gets"
            } one notice.${staying > 0 ? ` ${staying} picked row${staying === 1 ? " stays" : "s stay"} as ${staying === 1 ? "it is" : "they are"}.` : ""}`;
  return (
    <div
      role="group"
      aria-labelledby={heading}
      className={cn(
        // No `ui-box`: the new look takes the card off those, and this one has
        // rows passing under it.
        "flex flex-col gap-3 rounded-xl bg-surface p-4 shadow-sm lg:sticky lg:top-4 lg:p-5",
        "max-lg:sticky max-lg:bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom)+0.5rem)] max-lg:z-10 max-lg:mt-4 max-lg:shadow-lg"
      )}
    >
      <h2 id={heading} className="text-title font-semibold text-ink max-lg:sr-only">
        New date
      </h2>
      <p aria-live="polite" className="text-sm text-muted-fg lg:hidden">
        {says}
      </p>
      {/* With nothing picked a phone keeps the screen for the rows. */}
      <div className={cn("space-y-3", picked === 0 && "max-lg:hidden")}>
        {children}
        {usual.length > 0 && (
          <div className={cn("lg:-mx-2", date && "max-lg:hidden")}>
            <p className="px-2 text-xs text-muted-fg max-lg:sr-only">Often used here</p>
            <div className="flex gap-2 max-lg:scroll-x lg:mt-1 lg:flex-col lg:gap-0">
              {usual.map((day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={day === date}
                  onClick={() => onUsual(day)}
                  className={cn(
                    "press flex min-h-11 shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-lg px-3 text-sm font-medium text-brand transition-colors max-lg:bg-fill lg:min-h-10 lg:px-2 lg:hover:bg-fill",
                    day === date && "font-semibold"
                  )}
                >
                  {formatDate(dayOf(day))}
                  {day === date && <CheckIcon className="h-4 w-4" />}
                </button>
              ))}
            </div>
          </div>
        )}
        <p aria-live="polite" className="text-sm text-muted-fg max-lg:hidden">
          {says}
        </p>
        <SubmitButton pending={pending} pendingText="Moving…" disabled={moves === 0} className="w-full">
          {picked === 0 ? "Move" : moves > 0 ? `Move ${moves} to ${chosen}` : `Move ${picked}`}
        </SubmitButton>
      </div>
    </div>
  );
}

/** Each student once, with whose hours they were. */
function namesOf(rows: readonly MovedGrant[]): string {
  const whose = new Map<string, string[]>();
  for (const r of rows) whose.set(r.student, [...(whose.get(r.student) ?? []), r.whose]);
  return [...whose].map(([student, of]) => `${student} (${of.join(", ")})`).join(", ");
}

/** What was moved and what was not, by name; and the way back. */
function Answer({
  answer,
  programId,
  act,
  pending,
}: {
  answer: NonNullable<MoveDatesState>;
  programId: string;
  act: (data: FormData) => void;
  pending: boolean;
}) {
  if (!answer.ok) {
    return (
      <p
        role="alert"
        className="notice flex items-start gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-ink"
      >
        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
        {answer.error}
      </p>
    );
  }
  const { did, done, left, students, undo } = answer;
  const day = formatDate(dayOf(answer.date));
  const headline =
    done.length === 0
      ? did === "moved"
        ? "Nothing was moved"
        : "Nothing was put back"
      : did === "moved"
        ? `Moved ${done.length} to ${day}`
        : `Put back ${done.length} to ${done.length === 1 ? "its" : "their"} old date${done.length === 1 ? "" : "s"}`;
  return (
    <div role="status" className="rise-in rounded-xl bg-surface shadow-sm">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3 sm:px-5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-fill text-ink">
          {done.length > 0 ? <CheckIcon className="h-4 w-4" /> : <AlertIcon className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold text-ink">{headline}</h2>
          {done.length > 0 && (
            <>
              <p className="mt-0.5 text-sm text-muted-fg">
                {did === "moved"
                  ? `${studentsWord(students)} got a notice with the new date.`
                  : `${studentsWord(students)} got a second notice that corrects the first.`}
              </p>
              <div className="mt-2 text-sm">
                <ExpandableText text={namesOf(done)} lines={2} />
              </div>
            </>
          )}
        </div>
        {undo && (
          <form action={act} className="max-sm:w-full">
            <input type="hidden" name="programId" value={programId} />
            <input type="hidden" name="undo" value={undo} />
            <SubmitButton
              variant="secondary"
              pending={pending}
              pendingText="Working…"
              className="max-sm:w-full"
            >
              Undo
            </SubmitButton>
          </form>
        )}
      </div>
      {left.length > 0 && (
        <div className="border-t border-line px-4 py-3 sm:pl-[4.5rem] sm:pr-5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-warn-ink">
            <AlertIcon className="h-4 w-4" />
            {left.length} {left.length === 1 ? "stays as it was" : "stay as they were"}
          </h3>
          <ul className="mt-1 space-y-2">
            {left.map((r) => (
              <li key={r.id} className="text-sm">
                <span className="font-semibold text-ink">{r.student}</span>
                {r.whose && <span className="text-muted-fg"> · {r.whose}</span>}
                <span className="block text-muted-fg">{r.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
