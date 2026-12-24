import "server-only";

/**
 * How often one person's AI apps may call, and how often a token may be guessed.
 *
 * Counted in memory, which is right for this app and would be wrong for another:
 * SQLite pins it to a single instance (render.yaml), so there is one counter,
 * and a restart forgetting the last minute costs nothing.
 */

const MINUTE = 60 * 1000;

/**
 * Per person and minute, across every app they connected. A person asking
 * questions never comes near these; a model stuck in a loop does. Writes are
 * tighter because each may email somebody, destructive ones tighter still.
 */
export const CALLS_PER_MINUTE = { read: 120, write: 30, destructive: 10 } as const;

/** Refused token requests per address. High, because everybody's Claude shares a few addresses. */
export const TOKEN_FAILURES_PER_MINUTE = 60;

// On globalThis, because Next may load this module once per route and the two
// MCP routes must count together.
const store = globalThis as unknown as { mcpHits?: Map<string, number[]> };
const hits: Map<string, number[]> = (store.mcpHits ??= new Map());

const recent = (key: string, now: number): number[] => (hits.get(key) ?? []).filter((at) => now - at < MINUTE);

/** Whether `key` has already reached `limit` this minute. Counts nothing. */
export function overLimit(key: string, limit: number, now: number = Date.now()): boolean {
  return recent(key, now).length >= limit;
}

/** Counts one against `key`. */
export function count(key: string, now: number = Date.now()): void {
  if (hits.size > 5_000) for (const other of hits.keys()) if (recent(other, now).length === 0) hits.delete(other);
  hits.set(key, [...recent(key, now), now]);
}

/** For tests. */
export const forgetHits = (): void => hits.clear();
