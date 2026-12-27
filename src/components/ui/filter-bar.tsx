import Link from "next/link";

import { SearchIcon } from "@/components/icons";
import { Select } from "@/components/select";
import { TidyForm } from "@/components/ui/tidy-form";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Disclosure } from "@/components/ui/disclosure";
import { SearchField } from "@/components/ui/search-field";
import { cn } from "@/lib/cn";
import {
  PAGE_PARAMS,
  SEARCH_LABEL,
  SEARCH_PLACEHOLDER,
  activeFilterCount,
  presetHref,
  presetIsActive,
  readParam,
  resetHref,
  type DateWindow,
  type FilterOption,
  type FilterPreset,
  type SearchParams,
  type SearchSurface,
} from "@/lib/filters";

/**
 * One bar above every list: what you are looking for, and what the list is
 * showing you now.
 *
 * It replaces four things that did this job in four shapes.
 * `mentor-hours-filter.tsx` was 322 lines in which the URL contract, the date
 * arithmetic and the markup were a single lump — two rows of link-pills, a
 * nested `<details>`, its own second `<form>`, and a hand-rolled
 * preset/custom/all state machine, none of it reachable by a test. Beside it,
 * `ui/search-form.tsx` and the hand-rolled cards on `/admin/students` and
 * `/mentor/sessions` each re-derived a subset of the same rules and each got a
 * different piece wrong: one lost the program when you searched, one carried
 * the page number into a new filter, one filtered in JavaScript over every row
 * in the school.
 *
 * So the rules moved to `lib/filters.ts`, which is provable, and what is left
 * here is only the drawing. This file computes no dates, decides no
 * precedence, and invents no words.
 *
 * TWO KINDS OF CONTROL, and the difference is the reason the bar is legible.
 *
 * A **value** — the search box, a select, a date — is something you compose,
 * so it lives in one GET form with one Apply. A phone keyboard makes three
 * separate submits for three fields intolerable, and a select that navigated on
 * change would fire a page load in the middle of typing a name.
 *
 * A **chip** is a single fact you either want or do not, so it is a plain link
 * that acts on one click. Chips are `brand-soft` when lit and never orange:
 * orange is hours, and a lit filter is chrome.
 *
 * Both write the same URL, so a filtered list is a link a person can send, the
 * back button steps through filters, and every narrowing is in the query rather
 * than in a pass over rows already fetched.
 *
 * ONE ROW BEFORE THE FOLD, at every width. Laid out flat, the feedback bar's
 * five controls stand 440px tall on a 390px screen — the whole phone, spent
 * before the first rated mentor. So only the search box and Apply are always
 * up: the selects and the date range live behind a `Disclosure` labelled
 * "Filters" (with a count when any is set) that opens itself whenever one of
 * them is set, which is every filtered URL a person arrives on or lands on
 * after pressing Apply. Not a breakpoint, because the admin reads this on a
 * phone too and a control that moves between widths cannot be described to
 * someone over the phone.
 *
 * The chips stay out in the open. They are one tap for the narrowing a reader
 * most often wants, and folding away the cheap control to save the room the
 * expensive one wastes would be the wrong half.
 */

/**
 * The chip strip. It scrolls sideways rather than wrapping, so on a phone it
 * has to LOOK like it scrolls: it bleeds to the screen's edge (the page
 * gutter is 1rem) so the chip that does not fit is seen cut off by the glass
 * and not by an invisible line 16px short of it, it snaps chip by chip, and
 * `scroll-x` fades its trailing edge while there is more to see. The vertical
 * padding is the room the chips' 44px touch targets spill into.
 */
const CHIP_STRIP =
  "scroll-x -mx-1 flex flex-nowrap snap-x gap-1.5 px-1 max-sm:-my-1.5 max-sm:py-1.5";
const CHIP_STRIP_BLEED = "max-sm:-mx-4 max-sm:px-4 max-sm:scroll-px-4";

/** One select in the bar. Its `name` must be in `FILTER_PARAMS`. */
export type FilterSelect = {
  /** The param it owns: `program`, `student`, `mentor`, `category`. */
  name: string;
  /** Above the control. Two words. */
  label: string;
  /** What choosing nothing means: "All programs". */
  all: string;
  options: readonly FilterOption[];
  /** Force the list's own search box on or off; defaults to on past eight. */
  searchable?: boolean;
  /** Float this control's last few picks to the top, under "Recent". */
  recentKey?: string;
};

export function FilterBar({
  basePath,
  params,
  q,
  selects = [],
  presets = [],
  dateRange,
  summary,
  reset = true,
  framed = true,
  className,
}: {
  /** The list's own path, which every link and the form point back at. */
  basePath: string;
  /** The page's `searchParams`, awaited. Everything the bar knows comes from it. */
  params: SearchParams;
  /**
   * Which surface's search box, or none. The surface — not a placeholder —
   * because the fields it looks in are a decision `lib/filters.ts` makes once
   * (REDESIGN.md 5.5) and the box's own words are generated from that list. A
   * box that named fields it did not search was the defect being removed.
   */
  q?: SearchSurface;
  selects?: readonly FilterSelect[];
  /** Chips, including `DATE_PRESETS` on the lists that want them. */
  presets?: readonly FilterPreset[];
  /** The window from `readDateWindow`, on a list that filters by date. */
  dateRange?: DateWindow;
  /** "12 students for “aziza”", from `filterSummary`. */
  summary?: React.ReactNode;
  /** Offer a Reset once something is on. */
  reset?: boolean;
  /**
   * `false` when the bar sits inside the panel it narrows, which owns the
   * frame. A filter in its own separate card reads as unrelated chrome — the
   * numbers it produced look like they arrived on their own.
   */
  framed?: boolean;
  className?: string;
}) {
  // Which params the visible controls will re-post, so everything else has to
  // ride along hidden. A GET form replaces the whole query string, which is
  // how three of the four cards this replaces silently dropped a filter the
  // moment you touched another one.
  //
  // Page numbers are the deliberate exception: they are simply not carried, so
  // narrowing the list always lands on its own first page instead of on page
  // four of one result, which is a blank screen that reads as data loss.
  const posted = new Set<string>([
    ...(q ? ["q"] : []),
    ...selects.map((s) => s.name),
    ...(dateRange ? ["from", "to"] : []),
  ]);
  const carried = Object.keys(params).filter(
    (key) => !posted.has(key) && !PAGE_PARAMS.includes(key) && readParam(params, key)
  );

  // What the SELECTS and DATES are currently showing, as a signature. They are
  // uncontrolled — `defaultValue` — so React happily leaves a chosen value in
  // a control while the URL under it changes: pressing Reset cleared the query
  // string, reloaded the unfiltered list, and left the old choice on screen
  // with nothing filtered by it. Keying the form on the values it was rendered
  // from remounts them the moment the URL disagrees.
  //
  // `q` is deliberately NOT in the signature: the search box writes the URL as
  // it is typed and follows it back by itself (`SearchField`), and a remount
  // per keystroke would take the cursor with it.
  const shown = [...posted]
    .filter((name) => name !== "q")
    .map((name) => `${name}=${readParam(params, name)}`)
    .join("&");

  const count = activeFilterCount(params);
  const showValues = Boolean(q || selects.length > 0 || dateRange);
  const showFoot = Boolean(summary) || (reset && count > 0);

  // A select on its own is not worth a fold. Opening "Program" only to reveal
  // a control also labelled Program is two taps to reach one dropdown, and the
  // word was the only thing behind the disclosure. So one or two selects with
  // no date range sit on the surface, and the fold is kept for what genuinely
  // needs hiding — a date range, or more controls than a row can hold.
  const inlineSelects = !dateRange && selects.length <= 2 ? selects : [];
  const foldedSelects = inlineSelects.length > 0 ? [] : selects;

  // What is behind the fold, named on the summary so it can be opened on
  // purpose rather than on spec. Open already when one of them is on: a
  // filtered list must show the control that filtered it, or the reader has to
  // go hunting for the reason their list is short.
  const folded = [...foldedSelects.map((s) => s.label), ...(dateRange ? ["dates"] : [])];
  const foldOpen =
    selects.some((s) => readParam(params, s.name)) ||
    Boolean(dateRange && (dateRange.fromValue || dateRange.toValue));

  // Built once and placed in exactly one of two rows: beside the fold's summary
  // when there is a fold, otherwise beside the selects on the controls row.
  // Never a row of its own — three pills made the bar taller than the table.
  //
  // On a phone the strip scrolls sideways rather than wrapping: five wrapped
  // pills are two ragged rows of chrome; one flickable row is the shape every
  // native app gives a filter strip.
  const chips =
    presets.length > 0 ? (
      <div className={cn(CHIP_STRIP, "min-w-0 max-w-full max-sm:basis-full", framed && !folded.length && CHIP_STRIP_BLEED)}>
        {presets.map((preset) => (
          <Chip
            key={Object.entries(preset.params).map(([k, v]) => `${k}=${v}`).join("&")}
            href={presetHref(basePath, params, preset)}
            label={preset.label}
            hint={preset.hint}
            active={presetIsActive(params, preset)}
          />
        ))}
      </div>
    ) : null;

  return (
    <div
      className={cn(
        // No card. A search bar and its chips sit on the page ground, the
        // way iOS puts a search field under a large title — a filter wrapped
        // in its own white box read as one more card in a stack of them.
        framed && "space-y-2",
        className
      )}
    >
      {showValues && (
        <TidyForm
          key={shown}
          action={basePath}
          role={q ? "search" : undefined}
          aria-label="Filters"
          className="space-y-2"
        >
          {carried.map((key) => (
            <input key={key} type="hidden" name={key} value={readParam(params, key)} />
          ))}

          {/* ONE ROW: what you are looking for, what you are looking in, and
              what you want it narrowed to. They were two stacked rows — the box
              on the first, the selects and the chips on the second — so a bar
              whose whole job is to sit above a table was three rows tall before
              the table started. The box takes the leftover width and the
              selects are fixed, so the row reads left to right at any size and
              stacks on a phone without either of them going narrow. */}
          {(q ||
            inlineSelects.length > 0 ||
            (presets.length > 0 && folded.length === 0)) && (
            <div className="flex flex-wrap items-center gap-2">
              {q && (
                <div className="flex min-w-56 flex-1 items-center gap-2">
                  <SearchField
                    basePath={basePath}
                    label={SEARCH_LABEL[q]}
                    placeholder={SEARCH_PLACEHOLDER[q]}
                  />
                  {/* The magnifier IS the button, and it is the only one on the
                      row: the glyph used to sit inside the box saying what the
                      box was, next to a button spelling "Apply" — a word for a
                      gesture every search field on earth draws as this icon.
                      Square and 44px, the same target the word had. */}
                  {/* Visually hidden, still the form's submit: Enter in the
                      box and the no-JavaScript path both need one, and the
                      box already searches as you type, so a blue square
                      beside it was a second button for the same act. */}
                  <Button
                    type="submit"
                    size="md"
                    title={SEARCH_LABEL[q]}
                    className="sr-only focus:not-sr-only focus:w-11 focus:px-0"
                  >
                    <SearchIcon className="h-4 w-4" />
                    <span className="sr-only">{SEARCH_LABEL[q]}</span>
                  </Button>
                </div>
              )}
              {inlineSelects.map((select) => (
                <span key={select.name} className="min-w-0 basis-full sm:w-48 sm:basis-auto">
                  <Select
                    name={select.name}
                    ariaLabel={select.label}
                    options={[...select.options]}
                    placeholder={select.all}
                    defaultValue={readParam(params, select.name)}
                    required={false}
                    searchable={select.searchable}
                    recentKey={select.recentKey}
                  />
                </span>
              ))}
              {/* Apply is the select's only way to the URL: the search box
                  debounces its own `q` and nothing else submits this form, so
                  a program picked beside it used to sit in the control forever
                  — displayed, never applied. */}
              {inlineSelects.length > 0 && (
                <Button type="submit" size="md">
                  Apply
                </Button>
              )}
              {folded.length === 0 && chips}
            </div>
          )}

          {folded.length > 0 && (
            <Disclosure
              // "Filters", not the sentence of every field behind it: that
              // ("Program, attendance, kind, status and dates") was the
              // longest label on the page and read as a paragraph beside
              // one-word chips. The fields are named inside, and the count
              // says when any of them is on.
              label={count > 0 ? `Filters · ${count}` : "Filters"}
              defaultOpen={foldOpen}
              aside={chips}
              className={cn(q && "mt-1")}
            >
              {/* items-end so the captions line up along the controls' bottom
                  edge, and wrap so the fold grows downward on a phone instead
                  of pushing the page sideways. */}
              <div className="flex flex-wrap items-end gap-3 pt-1">
                {/*
                  A <div> and not a <label>, unlike the fields either side of
                  it. `Select` carries its own `ariaLabel`, and its value rides
                  a 1px transparent input so a required select can be caught by
                  the browser — which is also the first labelable element inside
                  it. Wrapping it in a label therefore points the caption at
                  something invisible: clicking the word "Program" focused a
                  hidden input instead of opening the list, in all three of the
                  cards this replaces.
                */}
                {foldedSelects.map((select) => (
                  <div
                    key={select.name}
                    className="min-w-0 basis-full text-sm sm:basis-auto"
                  >
                    <span className="block text-muted-fg">{select.label}</span>
                    <span className="mt-1 block sm:w-48">
                      <Select
                        name={select.name}
                        ariaLabel={select.label}
                        options={[...select.options]}
                        placeholder={select.all}
                        defaultValue={readParam(params, select.name)}
                        required={false}
                        searchable={select.searchable}
                        recentKey={select.recentKey}
                      />
                    </span>
                  </div>
                ))}

                {dateRange && (
                  <div className="flex min-w-0 basis-full items-end gap-2 sm:basis-auto">
                    <div className="min-w-0 flex-1 text-sm sm:w-40 sm:flex-none">
                      <span className="block text-muted-fg">From</span>
                      {/* The value has to be YYYY-MM-DD — the field posts
                          nothing else — and it is the string out of the URL,
                          never a Date reformatted here. It shows only what was
                          picked: a preset leaves these empty so nobody submits a
                          range they never chose. */}
                      <DateField
                        name="from"
                        defaultValue={dateRange.fromValue}
                        label="Filter from"
                        className="mt-1"
                      />
                    </div>
                    <div className="min-w-0 flex-1 text-sm sm:w-40 sm:flex-none">
                      <span className="block text-muted-fg">To</span>
                      <DateField
                        name="to"
                        defaultValue={dateRange.toValue}
                        label="Filter to"
                        className="mt-1"
                      />
                    </div>
                  </div>
                )}

                {/* Apply follows the controls it applies, search box or no:
                    only `q` debounces itself into the URL, so a select or a
                    date picked here has no other gesture that submits. */}
                <Button type="submit" size="md">
                  Apply
                </Button>
              </div>
            </Disclosure>
          )}
        </TidyForm>
      )}

      {/* Only reached when there is no form to carry them — otherwise the
          chips sit on the controls row beside the selects they narrow. */}
      {presets.length > 0 && !showValues && (
        <div className={cn(CHIP_STRIP, framed && CHIP_STRIP_BLEED)}>
          {presets.map((preset) => (
            <Chip
              key={Object.entries(preset.params).map(([k, v]) => `${k}=${v}`).join("&")}
              href={presetHref(basePath, params, preset)}
              label={preset.label}
              hint={preset.hint}
              active={presetIsActive(params, preset)}
            />
          ))}
        </div>
      )}

      {showFoot && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 px-3 sm:px-4",
            (showValues || presets.length > 0) && "border-t border-line"
          )}
        >
          {/* aria-live, so a reader who filters with the keyboard is told how
              many rows are left without going hunting for the number. */}
          <p className="min-w-0 py-2.5 text-xs text-muted-fg" aria-live="polite">
            {summary}
          </p>
          {reset && count > 0 && (
            <Link
              href={resetHref(basePath, params)}
              scroll={false}
              className="inline-flex min-h-11 items-center text-xs font-semibold text-brand hover:text-brand-dark"
            >
              Reset
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One chip: a filter you either want or do not.
 *
 * `aria-current`, not `aria-pressed`: the chip is a link, and `aria-pressed` is
 * not allowed on one (it belongs to a button). The lit chip is the current
 * choice among its siblings, and the link's own href is what turns it off.
 */
function Chip({
  href,
  label,
  hint,
  active,
}: {
  href: string;
  label: string;
  hint?: string;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      // Filtering is not going somewhere: the reader stays where they were
      // looking. See the same note on `TabLinks`.
      scroll={false}
      title={hint}
      aria-current={active ? "true" : undefined}
      className={cn(
        // rounded-lg, not rounded-full. A pill reads as a status, and these are
        // controls: they sit beside a select and a button that are both 8px,
        // and a full radius next to those looks like a different design system.
        //
        // 32px, and the same 32px `TabLinks` uses, which is the app's other
        // filter. It was 44px — the rule for a form field, where a mis-tap
        // writes something wrong — and five of them across the top of a list
        // made a band of chrome as tall as the masthead over rows half their
        // height. `segmented.tsx` already states the distinction: a wrong tap
        // here shows the wrong list and you tap again, so the target does not
        // have to be bought with height.
        // A pill on the grey fill, iOS's filter chip. (The note above was
        // written against bordered 8px controls; the fields are fills now,
        // and a fill chip beside a fill field is one family.)
        //
        // A REAL 44px on a phone (October 2026). The extra height used to be
        // a pseudo-element reaching past a 32px chip — but the strip scrolls
        // sideways on a phone, and a scrolling box clips whatever pokes out of
        // it, so the thumb got the 32px the eye saw. Same rule as `TabLinks`.
        "preset inline-flex min-h-11 shrink-0 snap-start items-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium transition-colors sm:min-h-8",
        active
          ? "bg-brand text-on-brand"
          : "bg-fill text-ink hover:bg-fill-strong"
      )}
    >
      {label}
    </Link>
  );
}
