import "server-only";

import type { ToolResult } from "@/lib/mcp/define";

/**
 * Keeps one request from being done twice.
 *
 * An AI app that hears nothing back sends the same call again, and so does a
 * model that is not sure it worked: the same student then gets the same hour
 * twice. So the same person, tool and arguments, while the first is still
 * running or within 90 seconds of it working, get the FIRST answer again.
 *
 * Only a success is kept. A refusal changed nothing, so asking again after
 * fixing something elsewhere has to run.
 *
 * In memory, because the app runs as one instance (render.yaml). On globalThis,
 * because Next may load this module once per route, and a call to /mcp repeated
 * at /mcp/compact is still the same call.
 */
export const REPEAT_WINDOW_MS = 90 * 1000;

type Kept = { answer: Promise<ToolResult>; workedAt: number | null };

const store = globalThis as unknown as { mcpAnswers?: Map<string, Kept> };
const answers: Map<string, Kept> = (store.mcpAnswers ??= new Map());

/** The same for `{a, b}` and `{b, a}`: a model does not keep its arguments in order. */
export function repeatKey(userId: string, tool: string, args: unknown): string {
  return JSON.stringify([userId, tool, sorted(args)]);
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, sorted(v)])
  );
}

/**
 * Runs `work` unless its twin already did, in which case `repeated` is true and
 * the answer is the twin's. `anyway` runs it whatever came before, for a person
 * who does mean it a second time.
 */
export async function once(
  key: string,
  work: () => Promise<ToolResult>,
  { anyway = false, clock = Date.now }: { anyway?: boolean; clock?: () => number } = {}
): Promise<{ result: ToolResult; repeated: boolean }> {
  for (const [other, kept] of answers) {
    if (kept.workedAt !== null && clock() - kept.workedAt > REPEAT_WINDOW_MS) answers.delete(other);
  }
  const first = answers.get(key);
  if (first && !anyway) return { result: await first.answer, repeated: true };

  const mine: Kept = { answer: work(), workedAt: null };
  answers.set(key, mine);
  const forget = () => {
    if (answers.get(key) === mine) answers.delete(key);
  };
  try {
    const result = await mine.answer;
    if (result.isError) forget();
    else mine.workedAt = clock();
    return { result, repeated: false };
  } catch (error) {
    forget();
    throw error;
  }
}

/** For tests. */
export const forgetAnswers = (): void => answers.clear();
