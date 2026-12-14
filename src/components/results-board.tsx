"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";

import {
  ArrowRightIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  FlipIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "@/components/icons";
import { Select } from "@/components/select";
import { Input } from "@/components/ui/field";
import {
  addResultPhoto,
  removeApScore,
  removeResultPhoto,
  saveApScore,
  saveSat,
  setUniversityDecision,
} from "@/lib/actions/applications";
import type { ActionState } from "@/lib/actions/shared";
import { AP_SUBJECTS, DECISION_LABEL, DECISIONS, type Decision } from "@/lib/applications";
import { cn } from "@/lib/cn";
import { initials, personTone } from "@/lib/person-tone";
import {
  RESULT_PHOTO_ACCEPT,
  RESULT_PHOTO_LIMIT,
  RESULT_PHOTO_PX,
  resultPhotoUrl,
} from "@/lib/result-photos";

export type ResultCard = {
  profileId: string;
  person: { id: string; name: string | null; email: string; avatarUpdatedAt: Date | null };
  /** Their program's name, when the board spans more than one. */
  program: string | null;
  sat: number | null;
  ap: { id: string; subject: string; score: number }[];
  universities: { id: string; name: string; decision: Decision | null; isPrimary: boolean }[];
  photoIds: string[];
  /** May this reader change their results — an admin of one of their programs. */
  editable: boolean;
};

/** A decision's chip: an offer in ink with a ✓, the rest quieter. No green (DESIGN.md). */
const DECISION_CHIP: Record<Decision | "WAITING", string> = {
  ADMITTED: "bg-fill text-ink font-semibold",
  WAITLISTED: "bg-warn-soft text-warn-ink",
  DEFERRED: "bg-warn-soft text-warn-ink",
  REJECTED: "bg-fill text-muted-fg",
  WAITING: "bg-fill text-muted-fg",
};

/** Offers first, then what is still open, then what is closed, then waiting. */
const ORDER: Record<Decision | "WAITING", number> = {
  ADMITTED: 0,
  WAITLISTED: 1,
  DEFERRED: 2,
  REJECTED: 3,
  WAITING: 4,
};

type Filter = "all" | "admitted" | "waiting" | "empty";

const offersOf = (c: ResultCard) => c.universities.filter((u) => u.decision === "ADMITTED");
const hasAnything = (c: ResultCard) =>
  c.sat != null || c.ap.length > 0 || c.universities.some((u) => u.decision);

function matches(c: ResultCard, filter: Filter): boolean {
  if (filter === "admitted") return offersOf(c).length > 0;
  if (filter === "waiting") return c.universities.some((u) => !u.decision);
  if (filter === "empty") return !hasAnything(c);
  return true;
}

/**
 * The Results board: a card per student. The front is who they are and what
 * they got — their photo, their offers, SAT, AP and offers in a strip. The
 * back is everything, and for an admin it is also where it is entered.
 */
export function ResultsBoard({ cards }: { cards: ResultCard[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  const counts: Record<Filter, number> = useMemo(
    () => ({
      all: cards.length,
      admitted: cards.filter((c) => matches(c, "admitted")).length,
      waiting: cards.filter((c) => matches(c, "waiting")).length,
      empty: cards.filter((c) => matches(c, "empty")).length,
    }),
    [cards]
  );

  const shown = cards.filter((c) => {
    if (!matches(c, filter)) return false;
    const q = query.trim().toLowerCase();
    return !q || (c.person.name ?? c.person.email).toLowerCase().includes(q);
  });

  const FILTERS: { value: Filter; label: string }[] = [
    { value: "all", label: "Everyone" },
    { value: "admitted", label: "Admitted" },
    { value: "waiting", label: "Waiting" },
    { value: "empty", label: "No results" },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Show" className="scroll-x flex gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                "inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm transition-colors",
                filter === f.value
                  ? "bg-brand-soft font-semibold text-brand"
                  : "bg-surface text-ink shadow-sm hover:bg-fill"
              )}
            >
              {f.label}
              <span className="tabular-nums text-muted-fg">{counts[f.value]}</span>
            </button>
          ))}
        </div>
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
      </div>

      {shown.length === 0 ? (
        <p className="rounded-xl bg-surface px-4 py-3 text-sm text-muted-fg shadow-sm">
          No student matches that.
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {shown.map((card) => (
            <li key={card.profileId}>
              <FlipCard card={card} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FlipCard({ card }: { card: ResultCard }) {
  const [flipped, setFlipped] = useState(false);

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
          <Front card={card} onFlip={() => setFlipped(true)} />
        </div>
        <div
          aria-hidden={!flipped}
          inert={!flipped}
          className="absolute inset-0 rotate-y-180 backface-hidden"
        >
          <Back card={card} onFlip={() => setFlipped(false)} />
        </div>
      </div>
    </div>
  );
}

/** Clicks on empty card turn it over; a click on a control does that control's job. */
function flipOnEmpty(onFlip: () => void) {
  return (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest("a, button, input, label, select, [role=combobox], [role=listbox]")) return;
    onFlip();
  };
}

// ── Front ──────────────────────────────────────────────────────────────────

function Front({ card, onFlip }: { card: ResultCard; onFlip: () => void }) {
  const name = card.person.name ?? card.person.email;
  const cover = card.photoIds[0];
  const tone = personTone(card.person.id);
  const offers = offersOf(card).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  const waiting = card.universities.filter((u) => !u.decision).length;
  const fives = card.ap.filter((a) => a.score === 5).length;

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
            {card.editable && <PhotoPicker card={card} variant="pill" />}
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
            {card.editable ? "Edit results" : "All results"}
            <ArrowRightIcon className="h-3 w-3" />
          </button>
        </div>
        {card.program && <p className="-mt-1.5 text-xs text-muted-fg">{card.program}</p>}

        {/* What they got, in words — the line people open the board for. */}
        {offers.length > 0 ? (
          <ul className="flex min-w-0 flex-wrap gap-1">
            {offers.slice(0, 2).map((u) => (
              <li
                key={u.id}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-fill px-2 py-0.5 text-xs font-semibold text-ink"
              >
                <CheckIcon className="h-3 w-3 shrink-0" />
                <span className="min-w-0 truncate">{u.name}</span>
              </li>
            ))}
            {offers.length > 2 && (
              <li className="rounded-full px-1 py-0.5 text-xs text-muted-fg">+{offers.length - 2}</li>
            )}
          </ul>
        ) : (
          <p className="text-xs text-muted-fg">
            {waiting > 0
              ? `Waiting to hear from ${waiting} ${waiting === 1 ? "university" : "universities"}`
              : card.universities.length > 0
                ? "No offers yet"
                : "No universities yet"}
          </p>
        )}

        {/* The trading-card strip: three figures, read at a glance. */}
        <dl className="grid grid-cols-3 divide-x divide-line rounded-lg bg-fill py-2 text-center">
          <Figure label="SAT" value={card.sat?.toString() ?? "—"} />
          <Figure
            label={fives > 0 ? `AP · ${fives} × 5` : "AP"}
            value={card.ap.length > 0 ? String(card.ap.length) : "—"}
          />
          <Figure label="Offers" value={offers.length > 0 ? String(offers.length) : "—"} />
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

function Back({ card, onFlip }: { card: ResultCard; onFlip: () => void }) {
  const name = card.person.name ?? card.person.email;
  const unis = [...card.universities].sort(
    (a, b) => ORDER[a.decision ?? "WAITING"] - ORDER[b.decision ?? "WAITING"]
  );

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

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        <Block title="SAT">
          <SatField card={card} />
        </Block>

        <Block title="AP exams" count={card.ap.length}>
          {card.ap.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {card.ap.map((a) => (
                <ApPill key={a.id} card={card} ap={a} />
              ))}
            </ul>
          )}
          {card.editable ? (
            <AddAp card={card} />
          ) : (
            card.ap.length === 0 && <p className="text-sm text-muted-fg">None yet</p>
          )}
        </Block>

        <Block title="Universities" count={unis.length}>
          {unis.length === 0 ? (
            <p className="text-sm text-muted-fg">None on their list yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {unis.map((u) => (
                <li key={u.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0 text-sm text-ink wrap-anywhere">
                    {u.name}
                    {u.isPrimary && <span className="text-muted-fg"> · first choice</span>}
                  </span>
                  <DecisionChip card={card} uni={u} />
                </li>
              ))}
            </ul>
          )}
          {card.editable && (
            <Link
              href={`/students/${card.profileId}`}
              className="mt-1 inline-flex min-h-9 items-center gap-1 text-xs font-medium text-brand hover:underline"
            >
              <PlusIcon className="h-3.5 w-3.5" /> Add a university on their page
            </Link>
          )}
        </Block>

        {(card.photoIds.length > 0 || card.editable) && (
          <Block title="Photos" count={card.photoIds.length}>
            <PhotoGrid card={card} />
          </Block>
        )}
      </div>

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

function SatField({ card }: { card: ResultCard }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(card.sat?.toString() ?? "");
  const { pending, error, run } = useCardAction();

  if (!editing) {
    return (
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "text-figure-md font-semibold tabular-nums",
            card.sat != null ? "text-ink" : "text-disabled"
          )}
        >
          {card.sat ?? "—"}
        </span>
        {card.editable && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            aria-label="Change the SAT"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-fg hover:bg-fill hover:text-ink"
          >
            <PencilIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  const save = () =>
    run(saveSat, { studentProfileId: card.profileId, sat: value }, () => setEditing(false));

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          inputMode="numeric"
          aria-label="SAT score"
          placeholder="1450"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") setEditing(false);
          }}
          className="w-28"
        />
        <button
          type="button"
          disabled={pending}
          onClick={save}
          className="inline-flex min-h-9 items-center rounded-lg bg-brand px-3 text-sm font-semibold text-on-brand disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="inline-flex min-h-9 items-center rounded-lg px-2 text-sm text-muted-fg hover:text-ink"
        >
          Cancel
        </button>
      </div>
      <ErrorLine error={error} />
    </div>
  );
}

function ApPill({ card, ap }: { card: ResultCard; ap: ResultCard["ap"][number] }) {
  const { pending, error, run } = useCardAction();
  return (
    <li className={cn("inline-flex items-center gap-1.5 rounded-full bg-fill py-0.5 pl-2.5 text-xs text-ink", card.editable ? "pr-0.5" : "pr-0.5")}>
      <span>{ap.subject}</span>
      <span
        className={cn(
          "grid h-5 w-5 place-items-center rounded-full text-caption font-bold tabular-nums",
          ap.score === 5 ? "bg-ink text-surface" : "bg-surface text-ink"
        )}
      >
        {ap.score}
      </span>
      {card.editable && (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(removeApScore, { studentProfileId: card.profileId, id: ap.id })}
          aria-label={`Remove AP ${ap.subject}`}
          title={error ?? "Remove"}
          className="-ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-fg hover:text-ink"
        >
          <XIcon className="h-3 w-3" />
        </button>
      )}
    </li>
  );
}

function AddAp({ card }: { card: ResultCard }) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [resets, setResets] = useState(0);
  const { pending, error, run } = useCardAction();
  const taken = new Set(card.ap.map((a) => a.subject));

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-9 items-center gap-1 text-xs font-medium text-brand hover:underline"
      >
        <PlusIcon className="h-3.5 w-3.5" /> Add an AP score
      </button>
    );
  }

  const add = (score: number) =>
    run(saveApScore, { studentProfileId: card.profileId, subject, score: String(score) }, () => {
      setSubject("");
      setResets((n) => n + 1);
    });

  return (
    <div className="space-y-1.5 rounded-lg bg-fill p-2">
      <Select
        key={resets}
        name="subject"
        ariaLabel="AP subject"
        placeholder="Pick a subject"
        searchable
        onChange={setSubject}
        options={AP_SUBJECTS.map((s) => ({
          value: s,
          label: s,
          hint: taken.has(s) ? "Has a score — this replaces it" : undefined,
        }))}
      />
      <div className="flex items-center gap-1">
        <span className="mr-1 text-xs text-muted-fg">Score</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            disabled={!subject || pending}
            onClick={() => add(n)}
            aria-label={`Score ${n}`}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface text-sm font-semibold tabular-nums text-ink shadow-sm hover:bg-brand-soft hover:text-brand disabled:text-disabled disabled:shadow-none"
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Done adding AP scores"
          className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-full text-muted-fg hover:text-ink"
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <p className="text-caption text-muted-fg">
        {pending ? "Saving…" : subject ? `Tap ${subject}'s score to save it.` : "Pick a subject, then tap its score."}
      </p>
      <ErrorLine error={error} />
    </div>
  );
}

function DecisionChip({ card, uni }: { card: ResultCard; uni: ResultCard["universities"][number] }) {
  const { pending, error, run } = useCardAction();
  const key = uni.decision ?? "WAITING";
  const label = uni.decision ? DECISION_LABEL[uni.decision] : "Waiting";

  if (!card.editable) {
    return (
      <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs", DECISION_CHIP[key])}>
        {uni.decision === "ADMITTED" && <CheckIcon className="h-3 w-3" />}
        {label}
      </span>
    );
  }

  // A native select dressed as the chip: one tap, the phone's own picker, and
  // the answer saves the moment it is chosen.
  return (
    <span className="flex shrink-0 flex-col items-end">
      <span className="relative">
        <select
          aria-label={`What ${uni.name} answered`}
          value={uni.decision ?? ""}
          disabled={pending}
          onChange={(e) =>
            run(setUniversityDecision, {
              studentProfileId: card.profileId,
              id: uni.id,
              decision: e.target.value,
            })
          }
          className={cn(
            "cursor-pointer appearance-none rounded-full py-0.5 pl-2.5 pr-6 text-xs outline-none focus-visible:outline-2 focus-visible:outline-brand",
            DECISION_CHIP[key],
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
            {card.editable &&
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
        {card.editable && card.photoIds.length < RESULT_PHOTO_LIMIT && (
          <PhotoPicker card={card} variant="tile" />
        )}
      </ul>
      {card.photoIds.length === 0 && !card.editable && (
        <p className="text-sm text-muted-fg">None yet</p>
      )}
      <ErrorLine error={error} />
      {card.editable && card.photoIds.length === 0 && (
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
