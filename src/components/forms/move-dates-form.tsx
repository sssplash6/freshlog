"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";

import { Avatar } from "@/components/avatar";
import { AlertIcon, CheckIcon } from "@/components/icons";
import { ExpandableText } from "@/components/expandable-text";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/ui/empty-state";
import { SearchBox } from "@/components/ui/search-field";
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
import {
  LATELY_DAYS,
  SOON_DAYS,
  byDay,
  byReason,
  byStudent,
  dayHeading,
  inView,
  planMoves,
  studentCount,
  studentsWord,
  whoStays,
  type DateGroup,
} from "@/lib/grant-dates";
import type { ListedDate } from "@/lib/screens/program-dates";

/**
 * A program's use-by dates: tick students, choose one day, press one button.
 *
 * What the button will do is worked out here by the rules the server applies
 * (`planMoves`), so every student has their new date, or why they keep the
 * old one, before anything is saved. The server decides again from its own rows.
 *
 * It counts in students, as the program's page and the notices do. One with
 * several mentors stands once under a date, with a line for each.
 *
 * Students of one date stand under it, said once, with a box that picks them
 * all: whole days are what gets moved. A date only one student has stands in
 * their row, since a heading and a box over one row say it twice.
 */

/** A list longer than this is searched rather than read through. */
const SEARCH_FROM = 10;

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
const hoursOf = (rows: readonly ListedDate[]) =>
  formatDuration(rows.reduce((sum, r) => sum + r.unused, 0));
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
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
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
        // Or a list whose students have all just moved says "nobody found".
        setQuery("");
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

  const inList = rows.filter((r) => r.group === filter);
  const { shown, picked } = inView(rows, { group: filter, query, ticked });
  const students = studentCount(shown);
  const plan = date ? planMoves(picked, dayOf(date), programName) : null;
  const why = new Map(plan?.stays.map((s) => [s.grant.id, s.why]));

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
          <Answer
            key={answer.ok ? (answer.undo ?? answer.did) : "refused"}
            answer={answer}
            programId={programId}
            act={act}
            pending={pending}
          />
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState icon={<CheckIcon />} title="No dates to move">
          No unused hours in {programName} have ended or end in the next {SOON_DAYS} days.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <SegmentedRadio
              name="show"
              className="max-sm:w-full"
              legend={<span className="sr-only">Which students</span>}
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
                count: studentCount(inView(rows, { group: f.value, query, ticked }).shown),
              }))}
            />
            {/* Outside the form: Enter in it must not move anything. */}
            {(query !== "" || studentCount(inList) > SEARCH_FROM) && (
              <div className="flex min-w-56 flex-1 sm:pb-0.5 xl:ml-auto xl:max-w-[22rem]">
                <SearchBox
                  ref={searchRef}
                  label="Student or mentor in this list"
                  placeholder="Student or mentor"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <span className="sr-only" aria-live="polite">
                  {query.trim() && `${studentsWord(students)} found`}
                </span>
              </div>
            )}
          </div>

          {inList.length === 0 ? (
            <EmptyState icon={<CheckIcon />} title={FILTERS.find((f) => f.value === filter)!.none} />
          ) : shown.length === 0 ? (
            <EmptyState
              variant="no-results"
              title={<span className="break-words">Nobody here matches “{query.trim()}”</span>}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  Clear the search
                </Button>
              }
            >
              Check the spelling, or clear the search to see everyone.
            </EmptyState>
          ) : (
            <form
              action={act}
              className="gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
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
                {/* One student has their own box: a second says nothing. */}
                {students > 1 && (
                  <PickMany
                    picked={picked.length}
                    of={shown.length}
                    onChange={(on) => tick(shown.map((r) => r.id), on)}
                    className="min-h-12 text-sm"
                  >
                    <span className="font-medium text-ink">
                      {picked.length > 0
                        ? `${studentCount(picked)} of ${studentsWord(students)} picked`
                        : `Pick all ${studentsWord(students)}`}
                    </span>
                    <span className="ml-auto text-xs tabular-nums text-muted-fg">
                      {picked.length > 0 ? `${hoursOf(picked)} picked` : `${hoursOf(shown)} unused`}
                    </span>
                  </PickMany>
                )}
                {byDay(shown).map((group) => {
                  const heading = dayHeading(dayOf(group.day), today);
                  const people = [...byStudent(group.rows).values()];
                  const alone = people.length === 1;
                  return (
                    <section
                      key={group.day}
                      aria-label={heading.text}
                      // A student with a date of their own, after a day of
                      // several: a gap says they are not one of those.
                      className={cn(alone && "border-t border-line/70 [.dated+&]:border-t-8 [.dated+&]:border-head", !alone && "dated")}
                    >
                      {!alone && (
                        <PickMany
                          picked={group.rows.filter((r) => ticked.has(r.id)).length}
                          of={group.rows.length}
                          onChange={(on) => tick(group.rows.map((r) => r.id), on)}
                          // Stays over its rows while they pass: thirty of one
                          // date still say which.
                          className="sticky top-(--sticky-top) z-[5] min-h-11 border-b border-line bg-head text-sm"
                        >
                          <span className={cn("font-semibold", heading.near ? "text-warn-ink" : "text-ink")}>
                            {heading.text}
                          </span>
                          <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-fg">
                            {studentsWord(people.length)}
                          </span>
                        </PickMany>
                      )}
                      <ul className="divide-y divide-line/70">
                        {people.map((own) => (
                          <Student
                            key={own[0].studentId}
                            rows={own}
                            ticked={ticked}
                            tick={tick}
                            day={alone ? heading : null}
                            to={date}
                            why={why}
                          />
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </div>

              <MovePanel
                picked={studentCount(picked)}
                moves={studentCount(plan?.moves ?? [])}
                stays={plan && whoStays(plan.moves, plan.stays.map((x) => x.grant))}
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

/** One box and what it picks: everybody, a date, a student or one line of theirs. */
function PickMany({
  picked,
  of,
  onChange,
  className,
  boxClassName,
  children,
}: {
  picked: number;
  of: number;
  onChange: (on: boolean) => void;
  className: string;
  boxClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={cn("flex cursor-pointer items-center gap-3 px-4 sm:px-5", className)}>
      <input
        type="checkbox"
        checked={picked === of}
        ref={(el) => {
          if (el) el.indeterminate = picked > 0 && picked < of;
        }}
        onChange={(e) => onChange(e.target.checked)}
        className={cn("h-5 w-5 shrink-0 cursor-pointer accent-brand", boxClassName)}
      />
      {children}
    </label>
  );
}

/**
 * One student under one date. With several mentors their name is said once,
 * its box takes all of the hours, and each line under it has a box of its own.
 */
function Student({
  rows,
  ticked,
  tick,
  day,
  to,
  why,
}: {
  rows: ListedDate[];
  ticked: ReadonlySet<string>;
  tick: (ids: string[], on: boolean) => void;
  /** Their date, when no heading over them says it. */
  day: { short: string; near: boolean } | null;
  /** The chosen day, or "" while there is none. */
  to: string;
  why: ReadonlyMap<string, string>;
}) {
  const [first] = rows;
  const picked = rows.filter((r) => ticked.has(r.id));
  const moving = to ? picked.filter((r) => !why.has(r.id)) : [];
  const several = rows.length > 1;
  return (
    <li>
      <PickMany
        picked={picked.length}
        of={rows.length}
        onChange={(on) => tick(rows.map((r) => r.id), on)}
        className={cn(several ? "min-h-14 pb-1 pt-3" : "min-h-16 py-3", rowTone(picked.length === rows.length))}
      >
        <Avatar person={first.student} className="h-9 w-9 shrink-0 text-xs" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-4 text-body font-semibold text-ink">
            <span className="min-w-0 break-words">{first.student.name ?? first.student.email}</span>
            <span className="shrink-0 tabular-nums">{hoursOf(rows)}</span>
          </span>
          {/* The new date comes in on a line that is already there, so picking
              one does not push the list down under the finger. */}
          <span className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted-fg">
            <span className="min-w-0 break-words">
              {!several
                ? whoseOf(first)
                : moving.length > 0 &&
                  moving.length < rows.length &&
                  `${hoursOf(moving)} of ${hoursOf(rows)}`}
            </span>
            <span className="ml-auto flex flex-wrap items-baseline justify-end gap-x-1.5 whitespace-nowrap">
              {day && <span className={cn(day.near && "font-medium text-warn-ink")}>{day.short}</span>}
              {moving.length > 0 && (
                <span className="font-semibold text-ink sm:text-sm">→ {formatDate(dayOf(to))}</span>
              )}
            </span>
          </span>
          {!several && <Stays why={why.get(first.id)} />}
        </span>
      </PickMany>
      {several && (
        <ul aria-label={first.student.name ?? first.student.email}>
          {rows.map((r) => (
            <li key={r.id} className="last:[&>label]:pb-4">
              <PickMany
                picked={ticked.has(r.id) ? 1 : 0}
                of={1}
                onChange={(on) => tick([r.id], on)}
                className={cn("py-3 sm:py-2.5", rowTone(ticked.has(r.id)))}
                // Under the face, so that the words stand under the name.
                boxClassName="ml-10 self-start"
              >
                <span className="ml-2 min-w-0 flex-1 text-sm">
                  <span className="flex items-baseline justify-between gap-4">
                    <span className="min-w-0 break-words text-muted-fg">{whoseOf(r)}</span>
                    <span className="shrink-0 tabular-nums text-ink">{formatDuration(r.unused)}</span>
                  </span>
                  <Stays why={why.get(r.id)} />
                </span>
              </PickMany>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const rowTone = (picked: boolean) =>
  cn("pick-row transition-colors", picked ? "bg-brand-soft/60" : "hover:bg-fill/60");

/** Why picked hours keep their date. */
function Stays({ why }: { why: string | undefined }) {
  return (
    why && (
      <span className="mt-1 flex items-start gap-1.5 text-xs text-warn-ink">
        <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Stays as it is. {why}</span>
      </span>
    )
  );
}

/**
 * The date and the one button. Beside the list where there is room, and pinned
 * above the tab bar on a phone, in reach while the rows scroll under it.
 */
function MovePanel({
  picked,
  moves,
  stays,
  date,
  pending,
  usual,
  onUsual,
  children,
}: {
  /** Students, as everywhere here. */
  picked: number;
  moves: number;
  /** Who of them does not move, or not with everything. */
  stays: string | null;
  date: string;
  pending: boolean;
  usual: string[];
  onUsual: (day: string) => void;
  /** The date field. */
  children: React.ReactNode;
}) {
  const heading = useId();
  const chosen = date ? formatDate(dayOf(date)) : null;
  const says =
    picked === 0
      ? "Pick students, then the new date."
      : !chosen
        ? `${studentsWord(picked)} picked. Choose the new date.`
        : moves === 0
          ? `Nobody you picked can move to ${chosen}.`
          : `${studentsWord(moves)} can use these hours until ${chosen}. ${
              moves === 1 ? "They get" : "Each gets"
            } one notice.${stays ? ` ${stays}.` : ""}`;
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
      <div className={cn("flex flex-col gap-3", picked === 0 && "max-lg:hidden")}>
        {/* A phone has them over the field, as the first thing to press, and
            gives their room back once a date is chosen. */}
        {usual.length > 0 && (
          <div className={cn("lg:order-1 lg:-mx-2", date && "max-lg:hidden")}>
            <p className="px-2 text-xs text-muted-fg max-lg:sr-only">Often used here</p>
            <div className="flex gap-2 max-lg:flex-wrap lg:mt-1 lg:flex-col lg:gap-0">
              {usual.map((day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={day === date}
                  onClick={() => onUsual(day)}
                  className={cn(
                    "press flex min-h-12 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 text-sm font-medium text-brand transition-colors max-lg:flex-[1_1_40%] max-lg:bg-fill lg:min-h-10 lg:justify-between lg:px-2 lg:hover:bg-fill",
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
        <div>{children}</div>
        <p aria-live="polite" className="text-sm text-muted-fg max-lg:hidden lg:order-2">
          {says}
        </p>
        <SubmitButton
          pending={pending}
          pendingText="Moving…"
          disabled={moves === 0}
          className="w-full lg:order-3"
        >
          {picked === 0
            ? "Move"
            : moves > 0
              ? `Move ${studentsWord(moves)} to ${chosen}`
              : `Move ${studentsWord(picked)}`}
        </SubmitButton>
      </div>
    </div>
  );
}

/** Each student once, with whose hours they were. */
function namesOf(rows: readonly MovedGrant[]): string {
  const whose = new Map<string, string[]>();
  for (const r of rows) whose.set(r.student, [...(whose.get(r.student) ?? []), r.whose]);
  return [...whose]
    .map(([student, of]) => {
      const known = of.filter(Boolean);
      return known.length > 0 ? `${student} (${known.join(", ")})` : student;
    })
    .join(", ");
}

/**
 * Who was moved, and the way back; who was not, by name. The moved ones are
 * named on request: they are the ones just picked, and forty names push the
 * list they were picked from off the screen.
 */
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
  const names = useId();
  const [named, setNamed] = useState(false);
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
        ? `Moved ${studentsWord(students)} to ${day}`
        : `Put ${studentsWord(students)} back to ${students === 1 ? "the old date" : "their old dates"}`;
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
                {students === 1 ? "They" : "Each"} got{" "}
                {did === "moved"
                  ? "one notice with the new date."
                  : "a second notice that corrects the first."}
              </p>
              <button
                type="button"
                aria-expanded={named}
                aria-controls={names}
                onClick={() => setNamed((v) => !v)}
                className="relative mt-1 text-sm font-medium text-brand after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline"
              >
                {named ? "Hide names" : "Show names"}
              </button>
              <p id={names} hidden={!named} className="mt-1 break-words text-sm text-ink">
                {namesOf(done)}
              </p>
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
            {whoStays(done, left.filter((l) => l.id !== "unknown")) ?? "Not everything was found"}
          </h3>
          <ul className="mt-1 grid gap-x-8 gap-y-2 lg:grid-cols-2">
            {byReason(left).map(({ why, rows }) => (
              <li key={why} className="min-w-0 text-sm">
                <p className="text-muted-fg">{why}</p>
                <ExpandableText text={namesOf(rows)} lines={2} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
