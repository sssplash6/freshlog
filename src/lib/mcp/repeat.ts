import "server-only";

import { isUnsure, type ToolResult } from "@/lib/mcp/define";

/**
 * Keeps one request from being done twice.
 *
 * An AI app that hears nothing back sends the same call again, and so does a
 * model that is not sure it worked: the same student then gets the same hour
 * twice. So the same person, tool and arguments, while the first is still
 * running or within 90 seconds of it working, get the FIRST answer again.
 *
 * A refusal is not kept. It changed nothing, so asking again after fixing
 * something elsewhere has to run. One that broke off may have changed something:
 * its answer is for the twins sent before it was over, and whoever asks after
 * that has been told to look first, so theirs runs.
 *
 * In memory, because the app runs as one instance (render.yaml). On globalThis,
 * because Next may load this module once per route, and a call to /mcp repeated
 * at /mcp/compact is still the same call.
 */
export const REPEAT_WINDOW_MS = 90 * 1000;

type Kept = {
  answer: Promise<ToolResult>;
  workedAt: number | null;
  /** Which of all the changes made it was (`noteChange`), once it has worked or broken off. */
  change: number | null;
  /** It broke off, and nobody knows whether it was done. */
  unsure: boolean;
  /** Asked for with `anyway`. */
  forced: boolean;
  /** The finished one this took the place of, until it has worked itself. See `once`. */
  before: Kept | null;
};

const store = globalThis as unknown as {
  mcpAnswers?: Map<string, Kept>;
  mcpChanges?: { count: number; last: Map<string, number> };
  mcpTurns?: Map<string, Promise<void>>;
};
const answers: Map<string, Kept> = (store.mcpAnswers ??= new Map());
const changes = (store.mcpChanges ??= { count: 0, last: new Map() });
const turns: Map<string, Promise<void>> = (store.mcpTurns ??= new Map());

/** How many changes have been made so far, to say later what came before and what after. */
export const changesSoFar = (): number => changes.count;

/** This person has just changed something, or may have, with whichever tool. */
export function noteChange(who: string): number {
  changes.last.set(who, ++changes.count);
  return changes.count;
}

/** How long a change waits for the ones sent before it. */
const WAIT_MS = 30 * 1000;
/** How long one change may keep the next waiting. Past it, it is taken for stuck. */
const TURN_MS = 2 * 60 * 1000;

/**
 * One person's changes, one after another in the order they came.
 *
 * A browser tab sends its saves in turn. An AI app sends as many as it likes at
 * once, and most tools read a record, put the given fields on top and save all
 * of it: two of those at once would each undo the other and both say it worked.
 *
 * Other people's changes do not wait, and neither does looking something up.
 * `late` is the answer when the earlier ones take too long; `work` is then never
 * run. In memory for the reason above.
 */
export async function inTurn<T>(
  who: string,
  work: () => Promise<T>,
  late: () => T,
  { waitMs = WAIT_MS, turnMs = TURN_MS }: { waitMs?: number; turnMs?: number } = {}
): Promise<T> {
  const before = turns.get(who);
  let end = () => {};
  const mine = new Promise<void>((resolve) => (end = resolve));
  const last = (before ?? Promise.resolve()).then(() => within(mine, turnMs)).then(() => {});
  turns.set(who, last);
  void last.then(() => {
    if (turns.get(who) === last) turns.delete(who);
  });
  try {
    if (before && !(await within(before, waitMs))) return late();
    return await work();
  } finally {
    end();
  }
}

/** Whether it ended in time. */
function within(ending: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void ending.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** The same for `{a, b}` and `{b, a}`: a model does not keep its arguments in order. */
export function repeatKey(userId: string, tool: string, args: unknown): string {
  return JSON.stringify([userId, tool, sorted(args)]);
}

/**
 * Lists and plain objects only, with a date as its text. Anything else a schema
 * may make (a Map, a File) has nothing to list, so two different ones would
 * look alike and the second would be reported as done when it was not.
 */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Date) return value.toISOString();
  const shape = Object.getPrototypeOf(value);
  if (shape !== Object.prototype && shape !== null) {
    throw new Error(`The repeat guard can't compare a ${value.constructor.name}. Have the tool's schema give text.`);
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, sorted(v)])
  );
}

type Answered = {
  result: ToolResult;
  /** The answer is a twin's, and `work` did not run. */
  repeated: boolean;
  /** That twin was itself asked for with `anyway`, so sending that again won't do it again either. */
  ofForced: boolean;
  /** The person changed something else after the twin, which may have undone it. */
  changedSince: boolean;
};

/**
 * Runs `work` unless its twin already did, in which case `repeated` is true and
 * the answer is the twin's.
 *
 * `anyway` is for a person who does mean it a second time, and passes over one
 * thing: an ordinary twin that is FINISHED. The app may send this request twice
 * as well, `anyway` and all, so one of those is still held back by another; and
 * by a twin that was not over when this was sent, since nobody can have looked yet
 * whether that one worked. A third on purpose has to wait out the 90 seconds.
 *
 * If that second time fails, the first one still happened, so its answer goes
 * back in its place. Without that, the retry after the failure would do the first
 * one's work again, and an error is exactly when a model tries again.
 */
export async function once(
  key: string,
  work: () => Promise<ToolResult>,
  {
    anyway = false,
    clock = Date.now,
    who = key,
    sentAfter = changesSoFar(),
  }: {
    anyway?: boolean;
    clock?: () => number;
    who?: string;
    /** `changesSoFar` when the request came in, which may be well before its turn. */
    sentAfter?: number;
  } = {}
): Promise<Answered> {
  for (const [other, kept] of answers) {
    if (kept.workedAt !== null && clock() - kept.workedAt > REPEAT_WINDOW_MS) answers.delete(other);
  }
  let first = answers.get(key);
  if (first?.unsure && first.change! <= sentAfter) first = first.before ?? undefined;
  const wasOver = first?.change != null && first.change <= sentAfter;
  if (first && !(anyway && wasOver && !first.forced)) {
    const result = await first.answer;
    const changedSince = first.change !== null && (changes.last.get(who) ?? 0) > first.change;
    return { result, repeated: true, ofForced: first.forced, changedSince };
  }

  const mine: Kept = { answer: work(), workedAt: null, change: null, unsure: false, forced: anyway, before: first ?? null };
  answers.set(key, mine);
  const forget = () => {
    if (mine.before) answers.set(key, mine.before);
    else answers.delete(key);
  };
  const brokeOff = () => {
    mine.unsure = true;
    mine.workedAt = clock();
    mine.change = noteChange(who);
  };
  try {
    const result = await mine.answer;
    if (isUnsure(result)) brokeOff();
    else if (result.isError) forget();
    else {
      mine.workedAt = clock();
      mine.change = noteChange(who);
      mine.before = null;
    }
    return { result, repeated: false, ofForced: false, changedSince: false };
  } catch (error) {
    brokeOff();
    throw error;
  }
}

/** For tests. */
export const forgetAnswers = (): void => answers.clear();
