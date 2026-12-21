"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  FlipIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "@/components/icons";
import { ResultForm, type ResultFormProgram, type ResultFormValue } from "@/components/forms/result-form";
import { Input } from "@/components/ui/field";
import {
  addResultPhoto,
  removeApScore,
  removeResultPhoto,
  saveSat,
  setUniversityDecision,
} from "@/lib/actions/applications";
import { removeResult, saveEntryYear, saveResult } from "@/lib/actions/results";
import type { ActionState } from "@/lib/actions/shared";
import { DECISION_LABEL, DECISIONS } from "@/lib/applications";
import { cn } from "@/lib/cn";
import { initials, personTone } from "@/lib/person-tone";
import {
  CATEGORY_LABEL,
  answerLabel,
  attendanceYears,
  isLoss,
  isWin,
  satOf,
  type ResultCategory,
  type ResultItem,
  type ResultLine,
} from "@/lib/result-kinds";
import {
  RESULT_PHOTO_ACCEPT,
  RESULT_PHOTO_LIMIT,
  RESULT_PHOTO_PX,
  resultPhotoUrl,
} from "@/lib/result-photos";

export type ResultCard = {
  profileId: string;
  person: { id: string; name: string | null; email: string; avatarUpdatedAt: Date | null };
  /** Their programs' names, when the board spans more than one. */
  program: string | null;
  /** Everything they got, each thing once (`mergeResults`). */
  lines: ResultLine[];
  /** The kinds their programs record — the blocks on the back, in order. */
  categories: ResultCategory[];
  /** Where this reader may add a result for them. Empty for a reader who only reads. */
  addIn: ResultFormProgram[];
  /**
   * Their application, in a program that tracks them: the year its decisions
   * are for, and whether this reader may change it. Its photos are the card's.
   */
  application: { entryYear: number | null; writable: boolean } | null;
  photoIds: string[];
};

/** What the page's filters picked, so a card leads with what was asked for. */
export type ResultFocus = { category: ResultCategory | null; year: number | null };

/** How many cards are drawn before "Show more": a board of every program is long. */
const PAGE = 48;

/** An answer's chip: good news in ink with a ✓, the rest quieter. No green (DESIGN.md). */
function chipTone(line: Pick<ResultLine, "outcome" | "score">): string {
  if (isWin(line.outcome) || line.score != null) return "bg-fill text-ink font-semibold";
  if (line.outcome == null || isLoss(line.outcome)) return "bg-fill text-muted-fg";
  return "bg-warn-soft text-warn-ink";
}

const inFocus = (line: ResultLine, focus: ResultFocus) =>
  (focus.category == null || line.category === focus.category) &&
  (focus.year == null || line.year === focus.year);

/** A line that says something: a score, or any answer. A university still waiting does not. */
const answered = (line: ResultLine) => line.score != null || line.outcome != null;

/**
 * The Results board: a card per student. The front is who they are and what
 * they got — their photo, their best news, and a figure per kind of result.
 * The back is everything, and for an admin it is also where it is entered.
 */
export function ResultsBoard({ cards, focus }: { cards: ResultCard[]; focus: ResultFocus }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? cards.filter((c) => (c.person.name ?? c.person.email).toLowerCase().includes(q)) : cards;
  }, [cards, query]);

  return (
    <div className="space-y-3">
      <div className="relative w-full sm:w-64">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" />
        <Input
          type="search"
          aria-label="Find a student"
          placeholder="Find a student"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="pl-9"
        />
      </div>

      {shown.length === 0 ? (
        <p className="rounded-xl bg-surface px-4 py-3 text-sm text-muted-fg shadow-sm">
          No student matches that.
        </p>
      ) : (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {shown.slice(0, limit).map((card) => (
              <li key={card.profileId}>
                <FlipCard card={card} focus={focus} />
              </li>
            ))}
          </ul>
          {shown.length > limit && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setLimit((n) => n + PAGE)}
                className="inline-flex min-h-11 items-center rounded-lg bg-fill px-4 text-sm font-medium text-brand hover:bg-fill-strong"
              >
                Show {Math.min(PAGE, shown.length - limit)} more of {shown.length}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FlipCard({ card, focus }: { card: ResultCard; focus: ResultFocus }) {
  const [flipped, setFlipped] = useState(false);
  // The back is built the first time it is asked for: a board of several
  // hundred students would otherwise draw every list and control twice over
  // for cards nobody turns.
  const [turned, setTurned] = useState(false);
  const flip = () => {
    setTurned(true);
    setFlipped(true);
  };

  return (
    <div className="h-88 perspective-distant">
      <div
        className={cn(
          "relative h-full transition-transform duration-500 transform-3d motion-reduce:transition-none",
          flipped && "rotate-y-180"
        )}
      >
        <div
          aria-hidden={flipped}
          inert={flipped}
          className="absolute inset-0 backface-hidden"
        >
          <Front card={card} focus={focus} onFlip={flip} />
        </div>
        <div
          aria-hidden={!flipped}
          inert={!flipped}
          className="absolute inset-0 rotate-y-180 backface-hidden"
        >
          {turned && <Back card={card} onFlip={() => setFlipped(false)} />}
        </div>
      </div>
    </div>
  );
}

/** Clicks on empty card turn it over; a click on a control does that control's job. */
function flipOnEmpty(onFlip: () => void) {
  return (event: React.MouseEvent) => {
    if (
      (event.target as HTMLElement).closest(
        "a, button, input, textarea, label, select, form, [role=combobox], [role=listbox]"
      )
    )
      return;
    onFlip();
  };
}

// ── Front ──────────────────────────────────────────────────────────────────

/** A kind of result as one figure on the strip, and the word under it. */
function figureFor(category: ResultCategory, lines: ResultLine[]): { label: string; value: string } {
  const own = lines.filter((l) => l.category === category);
  const wins = own.filter((l) => isWin(l.outcome)).length;
  const count = (n: number) => (n > 0 ? String(n) : "—");
  if (category === "UNIVERSITY") return { label: "Offers", value: count(wins) };
  if (category === "RESEARCH") return { label: "Papers", value: count(wins) };
  if (category === "EXTRACURRICULAR") return { label: "EC", value: count(wins) };
  // The SAT is the exam figure people ask for; without one, how many exams.
  const sat = satOf(own);
  return sat != null ? { label: "SAT", value: String(sat) } : { label: "Exams", value: count(own.length) };
}

function Front({ card, focus, onFlip }: { card: ResultCard; focus: ResultFocus; onFlip: () => void }) {
  const name = card.person.name ?? card.person.email;
  const cover = card.photoIds[0];
  const tone = personTone(card.person.id);
  // The news, with what the filters asked for first.
  const news = card.lines
    .filter((l) => isWin(l.outcome))
    .sort((a, b) => Number(inFocus(b, focus)) - Number(inFocus(a, focus)));
  const waiting = card.lines.filter((l) => l.category === "UNIVERSITY" && l.outcome == null).length;

  return (
    <div
      onClick={flipOnEmpty(onFlip)}
      className="flex h-full cursor-pointer flex-col overflow-hidden rounded-xl bg-surface shadow-sm"
    >
      {/* The picture takes every pixel the facts below do not need. */}
      <div className={cn("relative min-h-0 flex-1", cover ? "bg-fill" : tone.chip)}>
        {cover ? (
          // Served by our own route, already sized in the browser on upload.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={resultPhotoUrl(cover)} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3">
            <span className="text-display font-bold tracking-tight">
              {initials(card.person.name, card.person.email)}
            </span>
            {card.application?.writable && <PhotoPicker card={card} variant="pill" />}
          </div>
        )}
        <button
          type="button"
          onClick={onFlip}
          aria-label={`Turn ${name}'s card over`}
          title="Turn over"
          className="absolute right-2 top-2 inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface text-ink shadow-sm hover:bg-fill"
        >
          <FlipIcon className="h-4 w-4" />
        </button>
        {card.photoIds.length > 1 && (
          <span className="absolute bottom-2 left-2 rounded-full bg-surface px-2 text-xs font-medium tabular-nums text-ink shadow-sm">
            {card.photoIds.length} photos
          </span>
        )}
      </div>

      {/* Only as tall as what it holds, so no gap opens under the facts. */}
      <div className="shrink-0 space-y-2 px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="min-w-0 truncate text-body font-semibold text-ink" title={name}>
            {name}
          </p>
          <button
            type="button"
            onClick={onFlip}
            className="inline-flex shrink-0 items-center gap-1 rounded-md text-xs font-medium text-brand hover:underline"
          >
            {card.addIn.length > 0 ? "Edit results" : "All results"}
            <ArrowRightIcon className="h-3 w-3" />
          </button>
        </div>
        {card.program && <p className="-mt-1.5 min-w-0 truncate text-xs text-muted-fg">{card.program}</p>}

        {/* What they got, in words — the line people open the board for. */}
        {news.length > 0 ? (
          <ul className="flex min-w-0 flex-wrap gap-1">
            {news.slice(0, 2).map((line) => (
              <li
                key={line.key}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-fill px-2 py-0.5 text-xs font-semibold text-ink"
              >
                <CheckIcon className="h-3 w-3 shrink-0" />
                <span className="min-w-0 truncate">{line.title}</span>
                {line.year != null && (
                  <span className="shrink-0 font-normal tabular-nums text-muted-fg">{line.year}</span>
                )}
              </li>
            ))}
            {news.length > 2 && (
              <li className="rounded-full px-1 py-0.5 text-xs text-muted-fg">+{news.length - 2}</li>
            )}
          </ul>
        ) : (
          <p className="text-xs text-muted-fg">
            {waiting > 0
              ? `Waiting to hear from ${waiting} ${waiting === 1 ? "university" : "universities"}`
              : card.lines.some(answered)
                ? "No offers yet"
                : "No results yet"}
          </p>
        )}

        {/* The trading-card strip: a figure per kind of result, read at a glance. */}
        <dl
          className={cn(
            "grid divide-x divide-line rounded-lg bg-fill py-2 text-center",
            card.categories.length >= 4
              ? "grid-cols-4"
              : card.categories.length === 3
                ? "grid-cols-3"
                : card.categories.length === 2
                  ? "grid-cols-2"
                  : "grid-cols-1"
          )}
        >
          {card.categories.map((category) => (
            <Figure key={category} {...figureFor(category, card.lines)} />
          ))}
        </dl>
      </div>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 px-1">
      <dd className={cn("text-figure-md font-semibold tabular-nums", value === "—" ? "text-disabled" : "text-ink")}>
        {value}
      </dd>
      <dt className="min-w-0 truncate text-caption text-muted-fg">{label}</dt>
    </div>
  );
}

// ── Back ───────────────────────────────────────────────────────────────────

/** The item of a line that a form can correct, as that form's starting values. */
function formValue(line: ResultLine, item: ResultItem): ResultFormValue {
  return {
    // The application's SAT and AP scores are not rows: saving one again
    // writes over it where the student's page keeps it.
    id: item.source === "STAFF" || item.source === "STUDENT" ? item.id : undefined,
    programId: item.programId,
    category: line.category,
    title: item.title,
    detail: item.detail,
    outcome: item.outcome,
    score: item.score,
    year: item.year,
    fullAid: item.fullAid,
    link: item.link,
  };
}

function Back({ card, onFlip }: { card: ResultCard; onFlip: () => void }) {
  const name = card.person.name ?? card.person.email;
  // The form takes the whole back while it is open: a card is too narrow to
  // hold a list and the questions about one more line of it.
  const [form, setForm] = useState<{ value?: ResultFormValue } | null>(null);
  const writable = new Set(card.addIn.map((p) => p.id));
  const onList = card.lines.some((l) => l.items.some((i) => i.source === "LIST"));

  return (
    <div
      onClick={flipOnEmpty(onFlip)}
      className="flex h-full flex-col overflow-hidden rounded-xl bg-surface shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line py-2 pl-4 pr-2">
        <p className="min-w-0 truncate text-body font-semibold text-ink">{name}</p>
        <button
          type="button"
          onClick={onFlip}
          aria-label="Turn the card back over"
          title="Turn back"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-fg hover:bg-fill hover:text-ink"
        >
          <FlipIcon className="h-4 w-4" />
        </button>
      </div>

      {form ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ResultForm
            mode="staff"
            action={saveResult}
            studentProfileId={card.profileId}
            programs={
              form.value
                ? card.addIn.filter((p) => p.id === form.value?.programId)
                : card.addIn
            }
            initial={form.value}
            onDone={() => setForm(null)}
            onCancel={() => setForm(null)}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
          {card.categories.map((category) => {
            const lines = card.lines.filter((l) => l.category === category);
            return (
              <Block key={category} title={CATEGORY_LABEL[category]} count={lines.length}>
                {category === "UNIVERSITY" && card.application && onList && (
                  <EntryYear card={card} />
                )}
                {lines.length === 0 ? (
                  <p className="text-sm text-muted-fg">None yet</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {lines.map((line) => (
                      <Line
                        key={line.key}
                        card={card}
                        line={line}
                        writable={writable}
                        onEdit={(item) => setForm({ value: formValue(line, item) })}
                      />
                    ))}
                  </ul>
                )}
              </Block>
            );
          })}

          {card.addIn.length > 0 && (
            <button
              type="button"
              onClick={() => setForm({})}
              className="inline-flex min-h-9 items-center gap-1 text-sm font-medium text-brand hover:underline"
            >
              <PlusIcon className="h-4 w-4" /> Add a result
            </button>
          )}

          {card.application && (card.photoIds.length > 0 || card.application.writable) && (
            <Block title="Photos" count={card.photoIds.length}>
              <PhotoGrid card={card} />
            </Block>
          )}
        </div>
      )}

      <div className="border-t border-line px-4 py-2">
        <Link
          href={`/students/${card.profileId}`}
          className="inline-flex min-h-9 items-center gap-1 text-sm font-medium text-brand hover:underline"
        >
          Open {card.person.name?.split(" ")[0] ?? "their"}&apos;s page <ArrowRightIcon className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );
}

function Block({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-1.5">
      <h3 className="flex items-baseline gap-1.5 text-xs font-semibold text-ink">
        {title}
        {count != null && count > 0 && <span className="font-normal tabular-nums text-muted-fg">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/** Run an action from a card, and keep its refusal on screen beside the control. */
function useCardAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (
    action: (prev: ActionState, data: FormData) => Promise<ActionState>,
    fields: Record<string, string>,
    after?: () => void
  ) => {
    const data = new FormData();
    for (const [k, v] of Object.entries(fields)) data.append(k, v);
    setError(null);
    start(async () => {
      const result = await action(null, data);
      if (result && !result.ok) setError(result.error);
      else after?.();
    });
  };
  return { pending, error, run };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="text-xs text-danger-ink">{error}</p> : null;
}

/**
 * The year a university list's decisions are for. One for the whole list — a
 * list is one season's applications — so an Early Decision answer that comes
 * in December is counted with the autumn the student starts.
 */
function EntryYear({ card }: { card: ResultCard }) {
  const { pending, error, run } = useCardAction();
  const year = card.application?.entryYear ?? null;

  if (!card.application?.writable) {
    return year != null ? <p className="text-xs text-muted-fg">Year of attendance: {year}</p> : null;
  }
  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between gap-2 text-xs text-muted-fg">
        Year of attendance
        <span className="relative">
          <select
            value={year ?? ""}
            disabled={pending}
            onChange={(e) =>
              run(saveEntryYear, { studentProfileId: card.profileId, entryYear: e.target.value })
            }
            className={cn(
              "cursor-pointer appearance-none rounded-full bg-fill py-0.5 pl-2.5 pr-6 text-xs text-ink outline-none focus-visible:outline-2 focus-visible:outline-brand",
              pending && "opacity-60"
            )}
          >
            <option value="">Not set</option>
            {attendanceYears().map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <ChevronDownIcon className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2" />
        </span>
      </label>
      <ErrorLine error={error} />
    </div>
  );
}

/**
 * One thing they got: what it is, what it answered, and — for a reader who
 * may change it — the control that fits where it was written. A university on
 * the application's list answers from a menu; everything else opens the form.
 */
function Line({
  card,
  line,
  writable,
  onEdit,
}: {
  card: ResultCard;
  line: ResultLine;
  writable: ReadonlySet<string>;
  onEdit: (item: ResultItem) => void;
}) {
  const { pending, error, run } = useCardAction();
  const [confirming, setConfirming] = useState(false);
  const first = line.items[0];
  const ofApplication = first.source === "LIST" || first.source === "SAT" || first.source === "AP";
  const editable = ofApplication ? !!card.application?.writable : writable.has(first.programId);
  // A student's report folded under staff's own entry: still theirs to read.
  const report = line.items.find((i) => i.source === "STUDENT" && i !== first);
  const facts = [
    line.detail,
    line.year != null && first.source !== "LIST" ? String(line.year) : null,
    line.fullAid ? "Full aid" : null,
    first.isPrimary ? "First choice" : null,
    first.source === "STUDENT" ? "Reported by the student" : null,
  ].filter(Boolean);

  const remove = () => {
    if (first.source === "SAT") run(saveSat, { studentProfileId: card.profileId, sat: "" });
    else if (first.source === "AP") run(removeApScore, { studentProfileId: card.profileId, id: first.id });
    else run(removeResult, { id: first.id });
  };

  return (
    <li className="space-y-1 py-1.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm text-ink wrap-anywhere">
            {line.title}
            {line.link && (
              <a
                href={line.link}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open the link for ${line.title}`}
                className="ml-1 inline-flex align-middle text-brand"
              >
                <ArrowUpRightIcon className="h-3.5 w-3.5" />
              </a>
            )}
          </p>
          {facts.length > 0 && <p className="text-xs text-muted-fg wrap-anywhere">{facts.join(" · ")}</p>}
        </div>
        {first.source === "LIST" && editable ? (
          <DecisionSelect card={card} line={line} item={first} />
        ) : (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs tabular-nums",
              chipTone(line)
            )}
          >
            {isWin(line.outcome) && <CheckIcon className="h-3 w-3" />}
            {answerLabel(line)}
          </span>
        )}
      </div>

      {line.testimonial && (
        <p className="line-clamp-3 border-l-2 border-line pl-2 text-xs text-muted-fg" title={line.testimonial}>
          {line.testimonial}
        </p>
      )}
      {report && (
        <p className="text-xs text-muted-fg">
          The student reported {answerLabel({ ...line, outcome: report.outcome, score: report.score }).toLowerCase()}
          {report.year != null ? `, for ${report.year}` : ""}.
        </p>
      )}

      {editable && first.source !== "LIST" && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onEdit(first)}
            className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-brand hover:underline"
          >
            <PencilIcon className="h-3 w-3" /> Edit
          </button>
          {confirming ? (
            <>
              <button
                type="button"
                disabled={pending}
                onClick={remove}
                className="inline-flex min-h-8 items-center text-xs font-semibold text-danger-ink hover:underline"
              >
                {pending ? "Removing…" : "Remove it"}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="inline-flex min-h-8 items-center text-xs text-muted-fg hover:text-ink"
              >
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="inline-flex min-h-8 items-center gap-1 text-xs text-muted-fg hover:text-ink"
            >
              <XIcon className="h-3 w-3" /> Remove
            </button>
          )}
        </div>
      )}
      <ErrorLine error={error} />
    </li>
  );
}

/**
 * What a university on the application's list answered. A native select
 * dressed as the chip: one tap, the phone's own picker, and the answer saves
 * the moment it is chosen. It shows the list's own answer — where the student
 * has reported one and staff have not, that is still "Waiting" here, with the
 * report in the line under it.
 */
function DecisionSelect({ card, line, item }: { card: ResultCard; line: ResultLine; item: ResultItem }) {
  const { pending, error, run } = useCardAction();

  return (
    <span className="flex shrink-0 flex-col items-end">
      <span className="relative">
        <select
          aria-label={`What ${line.title} answered`}
          value={item.outcome ?? ""}
          disabled={pending}
          onChange={(e) =>
            run(setUniversityDecision, {
              studentProfileId: card.profileId,
              id: item.id,
              decision: e.target.value,
            })
          }
          className={cn(
            "cursor-pointer appearance-none rounded-full py-0.5 pl-2.5 pr-6 text-xs outline-none focus-visible:outline-2 focus-visible:outline-brand",
            chipTone({ outcome: item.outcome, score: null }),
            pending && "opacity-60"
          )}
        >
          <option value="">Waiting</option>
          {DECISIONS.map((d) => (
            <option key={d} value={d}>
              {DECISION_LABEL[d]}
            </option>
          ))}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2" />
      </span>
      <ErrorLine error={error} />
    </span>
  );
}

// ── Photos ─────────────────────────────────────────────────────────────────

function usePhotoUpload(card: ResultCard) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Let the same file be picked again after a failure.
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("studentProfileId", card.profileId);
      body.append("photo", await shrinkPhoto(file), "photo.webp");
      const result = await addResultPhoto(body);
      if (result && !result.ok) setError(result.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo couldn't be read. Try a JPEG or PNG.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, onPick };
}

/** The button that opens the file picker — a pill on an empty front, a tile on the back. */
function PhotoPicker({ card, variant }: { card: ResultCard; variant: "pill" | "tile" }) {
  const { busy, error, onPick } = usePhotoUpload(card);
  const input = (
    <input type="file" accept={RESULT_PHOTO_ACCEPT} onChange={onPick} disabled={busy} className="sr-only" />
  );
  if (variant === "pill") {
    return (
      <div className="flex flex-col items-center gap-1">
        <label
          className={cn(
            "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full bg-surface px-3 text-sm font-medium text-ink shadow-sm hover:bg-fill",
            busy && "pointer-events-none opacity-60"
          )}
        >
          {input}
          <CameraIcon className="h-4 w-4" />
          {busy ? "Uploading…" : "Add photo"}
        </label>
        {error && <p className="max-w-56 text-center text-xs text-danger-ink">{error}</p>}
      </div>
    );
  }
  return (
    <li>
      <label
        className={cn(
          "flex aspect-square cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-line-strong text-muted-fg hover:bg-fill hover:text-ink",
          busy && "pointer-events-none opacity-60"
        )}
      >
        {input}
        <CameraIcon className="h-5 w-5" />
        <span className="text-caption">{busy ? "Uploading…" : "Add"}</span>
      </label>
      {error && <p className="mt-1 text-xs text-danger-ink">{error}</p>}
    </li>
  );
}

function PhotoGrid({ card }: { card: ResultCard }) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const { pending, error, run } = useCardAction();
  const remove = (id: string) =>
    run(
      (_prev, data) => removeResultPhoto(data),
      { studentProfileId: card.profileId, id },
      () => setConfirming(null)
    );

  return (
    <div className="space-y-1">
      <ul className="grid grid-cols-3 gap-2">
        {card.photoIds.map((id, i) => (
          <li key={id} className="relative aspect-square overflow-hidden rounded-lg bg-fill">
            <a href={resultPhotoUrl(id)} target="_blank" rel="noreferrer" title="Open full size">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={resultPhotoUrl(id)}
                alt={i === 0 ? "Cover photo" : "Result photo"}
                className="h-full w-full object-cover"
                loading="lazy"
              />
            </a>
            {i === 0 && card.photoIds.length > 1 && (
              <span className="pointer-events-none absolute bottom-1 left-1 rounded-full bg-surface px-1.5 text-caption font-medium text-ink">
                Cover
              </span>
            )}
            {card.application?.writable &&
              (confirming === id ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-surface/90">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => remove(id)}
                    className="rounded-full bg-danger px-2.5 py-0.5 text-xs font-semibold text-on-danger"
                  >
                    {pending ? "…" : "Remove"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className="text-xs text-muted-fg hover:text-ink"
                  >
                    Keep
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirming(id)}
                  aria-label="Remove this photo"
                  className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface text-muted-fg shadow-sm hover:text-ink"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              ))}
          </li>
        ))}
        {card.application?.writable && card.photoIds.length < RESULT_PHOTO_LIMIT && (
          <PhotoPicker card={card} variant="tile" />
        )}
      </ul>
      {card.photoIds.length === 0 && !card.application?.writable && (
        <p className="text-sm text-muted-fg">None yet</p>
      )}
      <ErrorLine error={error} />
      {card.application?.writable && card.photoIds.length === 0 && (
        <p className="text-caption text-muted-fg">An offer letter, a score report, or them holding one. The newest is the cover.</p>
      )}
    </div>
  );
}

/**
 * Downscale and re-encode a photo in the browser, keeping its shape: a letter
 * stays a letter. A 6MB phone photo leaves as a few hundred KB of WebP, under
 * the server-action body limit, and the EXIF rotation is applied to the pixels.
 */
async function shrinkPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => {
    throw new Error("That photo couldn't be read. Try a JPEG or PNG.");
  });
  try {
    const scale = Math.min(1, RESULT_PHOTO_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser can't process images.");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encode = (type: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.82));
    const blob = (await encode("image/webp")) ?? (await encode("image/jpeg"));
    if (!blob) throw new Error("This browser can't process images.");
    return blob;
  } finally {
    bitmap.close();
  }
}
