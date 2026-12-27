import "server-only";

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cache } from "react";

import type { User } from "@/generated/prisma/client";
import { toDateInputValue } from "@/lib/format";

/**
 * What users read at /changelog.
 *
 * The source is `CHANGELOG.md` at the repo root, written by whoever commits
 * (AGENTS.md, "Every commit writes its changelog entry") and shipped with the
 * code, so an entry is live exactly when its change is. This module turns that
 * file into entries and answers one question about them: has this person seen
 * the newest one?
 *
 * The parser SKIPS what it cannot read rather than throwing — a typo in a
 * markdown file must never take a page down. The cost is that a typo is silent,
 * which is why `changelog.test.ts` parses the real file and counts what was
 * dropped.
 */
export type ChangelogEntry = {
  /** `YYYY-MM-DD`. */
  date: string;
  new: string[];
  fixed: string[];
};

const DATE_HEADING = /^##\s+(\d{4}-\d{2}-\d{2})\s*$/;
const SECTION_HEADING = /^###\s+(New|Fixed)\s*$/;
const BULLET = /^[-*]\s+(.*\S)\s*$/;

/**
 * Where an item's change is: the website, the freshlog app, or both. The app's
 * What's new shows `app` and `both`; this page shows every item.
 */
export type ChangelogWhere = "website" | "app" | "both";

/** An item's tag, written first: `- [app] **Headline.** …`. */
export const WHERE_TAG = /^\[(website|app|both)\]\s+/;

/**
 * An item's tag, and the item without it. An item with no tag is the
 * website's: most changes are, and the app must never show a website change
 * nobody thought to tag.
 */
export function whereOf(item: string): { where: ChangelogWhere; text: string } {
  const m = WHERE_TAG.exec(item);
  return m ? { where: m[1] as ChangelogWhere, text: item.slice(m[0].length) } : { where: "website", text: item };
}

/**
 * An item is written `**Headline.** One line of detail.` and shown as a
 * headline over its detail, so a day can be skimmed. An older item with no
 * bold lead has no headline and is shown as plain text. Its tag, if any
 * (`whereOf`), is not part of either.
 */
export function splitItem(tagged: string): { headline: string | null; detail: string } {
  const item = whereOf(tagged).text;
  const m = /^\*\*(.+?)\*\*[\s.:—–-]*(.*)$/.exec(item);
  return m ? { headline: m[1].replace(/[.:]$/, ""), detail: m[2] } : { headline: null, detail: item };
}

/** `2026-02-31` matches the shape and is not a day. */
export function isRealDay(day: string): boolean {
  const d = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && toDateInputValue(d) === day;
}

export function parseChangelog(text: string): ChangelogEntry[] {
  const byDate = new Map<string, ChangelogEntry>();
  let entry: ChangelogEntry | null = null;
  let list: string[] | null = null;
  // The last line was a bullet, so an indented line after it continues it.
  let open = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();

    if (/^##(?!#)/.test(line)) {
      const day = DATE_HEADING.exec(line)?.[1];
      if (day && isRealDay(day)) {
        entry = byDate.get(day) ?? { date: day, new: [], fixed: [] };
        byDate.set(day, entry);
      } else {
        entry = null;
      }
      list = null;
      open = false;
      continue;
    }

    if (/^###(?!#)/.test(line)) {
      const section = SECTION_HEADING.exec(line)?.[1];
      list = entry && section ? (section === "New" ? entry.new : entry.fixed) : null;
      open = false;
      continue;
    }

    if (/^#\s/.test(line)) {
      entry = null;
      list = null;
      open = false;
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet && list) {
      list.push(bullet[1]);
      open = true;
    } else if (open && list && /^\s+\S/.test(line)) {
      list[list.length - 1] += ` ${line.trim()}`;
    } else {
      open = false;
    }
  }

  return [...byDate.values()]
    .filter((e) => e.new.length + e.fixed.length > 0)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** `[]` for any failure: a missing file is an empty changelog, not an outage. */
export async function loadChangelog(file: string): Promise<ChangelogEntry[]> {
  try {
    return parseChangelog(await readFile(file, "utf8"));
  } catch {
    return [];
  }
}

let parsed: { stamp: string; entries: ChangelogEntry[] } | null = null;

/**
 * Once per request: the shell and the page both ask. And parsed once per file:
 * every page asks for the menu's dot, and the text changes only with a deploy.
 */
export const readChangelog = cache(async () => {
  const file = path.join(process.cwd(), "CHANGELOG.md");
  const info = await stat(file).catch(() => null);
  if (!info) return [];
  const stamp = `${info.mtimeMs}:${info.size}`;
  if (parsed?.stamp === stamp) return parsed.entries;
  const entries = await loadChangelog(file);
  // Nothing read is a failure, not an answer to keep.
  if (entries.length > 0) parsed = { stamp, entries };
  return entries;
});

export type SeenFields = Pick<User, "changelogSeen" | "createdAt">;

const entryCount = (e: ChangelogEntry) => e.new.length + e.fixed.length;

/**
 * What the changelog held, as a person would have seen it: each day and how
 * many bullets it had. Stored on the user by `markChangelogSeen`.
 */
export function snapshotChangelog(entries: ChangelogEntry[]): string {
  return JSON.stringify(Object.fromEntries(entries.map((e) => [e.date, entryCount(e)])));
}

/** `null` for never opened, and for anything that is not the object we wrote. */
function readSeen(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Unreadable is the same as never opened: the createdAt rule below.
  }
  return null;
}

/**
 * Judged against WHAT they read, not WHEN they looked.
 *
 * An entry is dated the day it was committed, and deploys here are manual, so
 * "dated after my last visit" is the wrong question: a commit from last
 * Tuesday can go live next Friday, and a second bullet is routinely added to a
 * day somebody already read. Both are unread. So an entry is unseen when its
 * day is absent from what they saw, or has more bullets than it did.
 *
 * Somebody who has never opened the page has no record, and is shown only what
 * was written after they joined — a new user is not handed history that
 * predates them, which is judged by day, in UTC.
 */
export function isUnseen(entry: ChangelogEntry, user: SeenFields): boolean {
  const seen = readSeen(user.changelogSeen);
  if (!seen) return entry.date > toDateInputValue(user.createdAt);
  const count = seen[entry.date];
  return (typeof count === "number" ? count : 0) < entryCount(entry);
}

export function hasUnseenChangelog(entries: ChangelogEntry[], user: SeenFields): boolean {
  return entries.some((e) => isUnseen(e, user));
}
