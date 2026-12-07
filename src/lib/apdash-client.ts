import "server-only";

import { isoDayOf } from "@/lib/admissions-math";

/**
 * The other direction of the Admissions Program link: Freshlog asking the
 * Admissions Program app ("apdash", ap.freshlog.net), server to server, who
 * has an account there and what hours its programs fulfilled.
 *
 * `apdash-import.ts` is the first direction — apdash pushing consultations
 * here. This one only reads, for three things on this side: the switch to the
 * other app for people who are in both, the Admissions programs page under
 * Programs, and the admissions hours on Analytics.
 *
 *   GET {APDASH_URL}/api/integrations/freshlog/v1/people
 *   GET {APDASH_URL}/api/integrations/freshlog/v1/hours?from=YYYY-MM-DD&to=YYYY-MM-DD
 *   Authorization: Bearer <APDASH_API_SECRET>
 *
 * One secret, both directions: the value apdash already sends us. Configured
 * by APDASH_URL (where this server reaches it) and APDASH_PUBLIC_URL (where a
 * person's browser does); either unset, or the secret unset, and nothing about
 * the other app shows anywhere.
 *
 * Read-only and display-only. Any failure — apdash down, slow, refusing, or
 * answering something unreadable — reads as "no data" and is logged without
 * the secret, so a page never breaks because the other app is away. Answers
 * are kept in memory for five minutes, a failure included, so a page that
 * asks on every render does not ask apdash on every render too.
 */

/** Both apps run on one machine; a reply slower than this is not coming. */
const TIMEOUT_MS = 5_000;

/** How long an answer — or a failure — is reused. */
export const CACHE_MS = 5 * 60_000;

/** apdash refuses a window longer than this, in days, ends included. */
export const MAX_RANGE_DAYS = 400;

export type ApdashPerson = {
  /** Lowercased by apdash; lowercased again here. */
  email: string;
  name: string | null;
  staffRoles: string[];
  student: boolean;
};

export type ApdashEntryKind = "lecture" | "seminar" | "consultation";

export type ApdashEntry = {
  id: string;
  /** The program's own calendar day, `YYYY-MM-DD`. */
  date: string;
  kind: ApdashEntryKind;
  mentor: { email: string | null; name: string };
  minutes: number;
  /**
   * Set only for a consultation logged in apdash: the id it was pushed here
   * under (`ImportedSession.externalId`, source "apdash").
   */
  loggedSessionId: string | null;
};

export type ApdashProgram = {
  id: string;
  name: string;
  /** "active", "archived", or whatever apdash says next — shown, not branched on, except archived. */
  status: string;
  month: string | null;
  year: number | null;
  timezone: string | null;
  weekCount: number | null;
  studentCount: number;
  mentors: { email: string | null; name: string }[];
  entries: ApdashEntry[];
};

export type ApdashHours = {
  from: string;
  to: string;
  generatedAt: string | null;
  programs: ApdashProgram[];
};

/** All three settings, or null: the one test every caller makes. */
export function apdashConfig(): { url: string; publicUrl: string; secret: string } | null {
  const url = process.env.APDASH_URL?.trim();
  const publicUrl = process.env.APDASH_PUBLIC_URL?.trim();
  const secret = process.env.APDASH_API_SECRET;
  if (!url || !publicUrl || !secret) return null;
  return { url, publicUrl, secret };
}

/** Where a person opens the Admissions Program app, or null while it is not configured. */
export function apdashPublicUrl(): string | null {
  return apdashConfig()?.publicUrl ?? null;
}

function withSlash(base: string): string {
  return base.endsWith("/") ? base : `${base}/`;
}

/* ------------------------------------------------------------------ cache */

type Cached<T> = { at: number; value: T | null };
const cache = new Map<string, Cached<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

/** For tests: forget every answer. */
export function resetApdashCache(): void {
  cache.clear();
  inFlight.clear();
}

/**
 * The cached answer for `key`, else one call, shared by every request that
 * asks while it is running. `null` is "no data" and is cached like an answer.
 */
async function cached<T>(key: string, load: () => Promise<T | null>): Promise<T | null> {
  const hit = cache.get(key) as Cached<T> | undefined;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const running = inFlight.get(key) as Promise<T | null> | undefined;
  if (running) return running;
  const call = load()
    .catch(() => null)
    .then((value) => {
      cache.set(key, { at: Date.now(), value });
      inFlight.delete(key);
      return value;
    });
  inFlight.set(key, call);
  return call;
}

/** One GET, authorised, timed out, parsed — or null, logged without the secret. */
async function getJson(path: string): Promise<unknown | null> {
  const config = apdashConfig();
  if (!config) return null;
  const url = new URL(path, withSlash(config.url));
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${config.secret}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.error(
      `[apdash] GET ${url.pathname} failed:`,
      e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    );
    return null;
  }
}

/* ---------------------------------------------------------------- parsing */

class Unreadable extends Error {}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Unreadable(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Unreadable(`${what} is not a list`);
  return value;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The people answer, or throws `Unreadable`. People without an email are dropped. */
export function parsePeople(body: unknown): ApdashPerson[] {
  const root = record(body, "answer");
  if (root.version !== 1) throw new Unreadable("not version 1");
  const out: ApdashPerson[] = [];
  for (const raw of list(root.people, "people")) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const email = str(p.email)?.toLowerCase();
    if (!email) continue;
    out.push({
      email,
      name: str(p.name),
      staffRoles: Array.isArray(p.staffRoles) ? p.staffRoles.filter((r): r is string => typeof r === "string") : [],
      student: p.student === true,
    });
  }
  return out;
}

const KINDS: readonly ApdashEntryKind[] = ["lecture", "seminar", "consultation"];

/** The hours answer, or throws `Unreadable`. An entry that cannot be read is dropped, never guessed. */
export function parseHours(body: unknown): ApdashHours {
  const root = record(body, "answer");
  if (root.version !== 1) throw new Unreadable("not version 1");
  const from = str(root.from);
  const to = str(root.to);
  if (!from || !to || !DAY.test(from) || !DAY.test(to)) throw new Unreadable("from/to missing");
  const programs: ApdashProgram[] = [];
  for (const raw of list(root.programs, "programs")) {
    const p = record(raw, "program");
    const id = str(p.id);
    const name = str(p.name);
    if (!id || !name) continue;
    const entries: ApdashEntry[] = [];
    for (const rawEntry of Array.isArray(p.entries) ? p.entries : []) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const e = rawEntry as Record<string, unknown>;
      const entryId = str(e.id);
      const date = str(e.date);
      const minutes = num(e.minutes);
      const kind = KINDS.find((k) => k === e.kind);
      const mentor = e.mentor && typeof e.mentor === "object" ? (e.mentor as Record<string, unknown>) : null;
      const mentorName = str(mentor?.name);
      const mentorEmail = str(mentor?.email)?.toLowerCase() ?? null;
      if (!entryId || !date || !DAY.test(date) || minutes == null || minutes <= 0 || !kind) continue;
      if (!mentorName && !mentorEmail) continue;
      entries.push({
        id: entryId,
        date,
        kind,
        mentor: { email: mentorEmail, name: mentorName ?? mentorEmail ?? "" },
        minutes: Math.round(minutes),
        loggedSessionId: str(e.loggedSessionId),
      });
    }
    const mentors: ApdashProgram["mentors"] = [];
    for (const rawMentor of Array.isArray(p.mentors) ? p.mentors : []) {
      if (!rawMentor || typeof rawMentor !== "object") continue;
      const m = rawMentor as Record<string, unknown>;
      const email = str(m.email)?.toLowerCase() ?? null;
      const mName = str(m.name) ?? email;
      if (mName) mentors.push({ email, name: mName });
    }
    programs.push({
      id,
      name,
      status: str(p.status) ?? "active",
      month: str(p.month),
      year: num(p.year),
      timezone: str(p.timezone),
      weekCount: num(p.weekCount),
      studentCount: Math.max(0, Math.round(num(p.studentCount) ?? 0)),
      mentors,
      entries,
    });
  }
  return { from, to, generatedAt: str(root.generatedAt), programs };
}

/* ------------------------------------------------------------------ reads */

/** Everybody with an account in apdash, or null when it cannot be asked. */
export async function apdashPeople(): Promise<ApdashPerson[] | null> {
  if (!apdashConfig()) return null;
  return cached("people", async () => {
    const body = await getJson("api/integrations/freshlog/v1/people");
    if (body == null) return null;
    try {
      return parsePeople(body);
    } catch (e) {
      console.error("[apdash] people answer unreadable:", e instanceof Error ? e.message : e);
      return null;
    }
  });
}

/** Days between two `YYYY-MM-DD`, ends included. */
export function daysSpanned(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** `day` moved by `n` days, `YYYY-MM-DD` in and out. */
export function shiftDay(day: string, n: number): string {
  return isoDayOf(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000);
}

/**
 * One window's hours (at most `MAX_RANGE_DAYS` days), or null when it cannot
 * be asked. Cached per window.
 */
export async function apdashHours(from: string, to: string): Promise<ApdashHours | null> {
  if (!apdashConfig()) return null;
  if (!DAY.test(from) || !DAY.test(to) || from > to || daysSpanned(from, to) > MAX_RANGE_DAYS) return null;
  return cached(`hours:${from}:${to}`, async () => {
    const body = await getJson(`api/integrations/freshlog/v1/hours?from=${from}&to=${to}`);
    if (body == null) return null;
    try {
      return parseHours(body);
    } catch (e) {
      console.error("[apdash] hours answer unreadable:", e instanceof Error ? e.message : e);
      return null;
    }
  });
}

/**
 * Hours for any window, asked in pieces apdash accepts: the programs as the
 * last piece describes them, and every piece's entries. Null if any piece
 * cannot be read — a total missing a stretch is worse than no total.
 */
export async function apdashHoursBetween(from: string, to: string): Promise<ApdashHours | null> {
  if (!apdashConfig()) return null;
  if (!DAY.test(from) || !DAY.test(to) || from > to) return null;
  const pieces: [string, string][] = [];
  for (let start = from; start <= to; start = shiftDay(start, MAX_RANGE_DAYS)) {
    const end = shiftDay(start, MAX_RANGE_DAYS - 1);
    pieces.push([start, end < to ? end : to]);
  }
  const answers = await Promise.all(pieces.map(([a, b]) => apdashHours(a, b)));
  if (answers.some((a) => a == null)) return null;
  const read = answers as ApdashHours[];
  const latest = read[read.length - 1];
  const entries = new Map<string, ApdashEntry[]>();
  for (const answer of read) {
    for (const p of answer.programs) {
      const seen = entries.get(p.id) ?? [];
      entries.set(p.id, [...seen, ...p.entries]);
    }
  }
  // Every program any piece named, described by the newest piece that names it.
  const programs = new Map<string, ApdashProgram>();
  for (const answer of read) for (const p of answer.programs) programs.set(p.id, p);
  return {
    from,
    to,
    generatedAt: latest.generatedAt,
    programs: [...programs.values()].map((p) => ({ ...p, entries: entries.get(p.id) ?? [] })),
  };
}

/**
 * The first day Freshlog asks apdash about. The Admissions Program app went
 * live in November 2026, so nothing it counts is older; a fixed start keeps
 * "all time" one or two windows long for years.
 */
export const APDASH_EPOCH = "2026-09-01";
