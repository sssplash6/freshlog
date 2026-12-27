import * as z from "zod";

import type { ActionState } from "@/lib/actions/shared";
import { redirectTarget } from "@/lib/api/v1/respond";
import { ROLE_HOME } from "@/lib/constants";
import { mcpOrigin } from "@/lib/mcp/config";
import type { ToolContext } from "@/lib/mcp/context";
import { toDateInputValue } from "@/lib/format";

/**
 * What a tool is, and the few ways one can answer.
 *
 * A tool file says what the tool does and calls the website's own function for
 * it. Everything that is true of every tool (who is asking, the scope, the
 * repeat guard, the audit row, a crash) is `runTool`'s in run.ts, so a tool
 * file never repeats it and cannot forget it.
 */

/** destructive: deletes, revokes, replaces, moves money, lets somebody in or shows them more, or cannot be undone. */
export type ToolKind = "read" | "write" | "destructive";

export type ToolDef<I extends z.ZodObject = z.ZodObject> = {
  /** `^[a-z][a-z0-9_]{2,63}$` */
  name: string;
  /** "Log a session" */
  title: string;
  /** Under 1000 characters: what it does, units, rules a caller must know, side effects ("emails the student"). */
  description: string;
  /** "sessions" */
  group: string;
  /** Words people ask for it by that are in none of the above: "homework". Only `find_tools` reads them. */
  keywords?: string;
  kind: ToolKind;
  /** Writes only. Doing it twice is the same as once. False, the default, turns the repeat guard on. */
  idempotent?: boolean;
  /** It emails or messages people, or calls an outside service. */
  openWorld?: boolean;
  /** `z.object({...}).strict()`, every field `.describe()`d. */
  input: I;
  /** Whether this person could EVER use it; decides the list. Not the permission check, which is the tool's own. */
  available: (ctx: ToolContext) => boolean | Promise<boolean>;
  run: (ctx: ToolContext, input: z.output<I>) => Promise<ToolResult>;
};

/** Any tool, for a list of them: what `run` takes differs with each one's `input`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDef<any>;

export function defineTool<I extends z.ZodObject>(def: ToolDef<I>): ToolDef<I> {
  return def;
}

/* ------------------------------------------------------------------ *
 * Answers
 * ------------------------------------------------------------------ */

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export type ToolResult = {
  content: Content[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const text = (words: string): Content => ({ type: "text", text: words });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What was asked for, as JSON. `note` is for the reader: "20 of 143. Ask again with offset 20." */
export function data(value: unknown, note?: string): ToolResult {
  const json = JSON.stringify(value) ?? "null";
  // Read back, so both halves of the answer say the same: a Date is text in one
  // and must not be an object in the other.
  const plain: unknown = JSON.parse(json);
  return {
    content: note ? [text(json), text(note)] : [text(json)],
    ...(isObject(plain) ? { structuredContent: plain } : {}),
  };
}

/** A write that worked, in the website's own words. */
export function done(message: string, value?: unknown): ToolResult {
  if (value === undefined) return { content: [text(message)] };
  const answer = data(value);
  return {
    content: [text(message), ...answer.content],
    ...(answer.structuredContent ? { structuredContent: { message, ...answer.structuredContent } } : {}),
  };
}

/** Not done, in words the person can act on. `field` names the argument that is wrong. */
export function refused(message: string, field?: string): ToolResult {
  return { isError: true, content: [text(field ? `${field}: ${message}` : message)] };
}

/**
 * A change that broke off, or may have gone through although it looks like a no.
 *
 * An app reads the mark and not the words: with it the person is told to look
 * before trying again. Any other refusal of a change is a promise that nothing
 * was changed, so a tool that got halfway answers with this.
 */
export function unsure(message: string): ToolResult {
  return { ...refused(message), structuredContent: { outcome: "unknown" } };
}

export const isUnsure = (result: ToolResult): boolean =>
  result.isError === true && result.structuredContent?.outcome === "unknown";

/** What one answer may carry in pictures. The apps cut off or refuse more than this, and it is sent as text a third longer. */
export const MAX_IMAGE_BYTES = 1_000_000;

/** A small picture. Over `MAX_IMAGE_BYTES`, answer with `link` to it instead: the whole answer would be refused. */
export function image(bytes: Uint8Array, mimeType: string, note?: string): ToolResult {
  const picture: Content = { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType };
  return { content: note ? [picture, text(note)] : [picture] };
}

/**
 * An address on this site for the person to open, signed in as they are. Takes a
 * path ("/students/x") or a whole address. Never another site's: a link in an
 * answer is one the person is about to trust.
 */
export function link(url: string, note: string): ToolResult {
  const address = siteUrl(url);
  return { content: [text(`${note}\n${address}`)], structuredContent: { note, url: address } };
}

/** `path` as a whole address on this site. */
export function siteUrl(path: string): string {
  const address = new URL(path, mcpOrigin());
  if (address.origin !== mcpOrigin()) throw new Error(`Not an address on this site: ${path}`);
  return address.href;
}

/** The one answer for "not yours" and "does not exist", so it cannot be used to find out which. */
export const NOT_FOUND = "There's nothing with that id that you can see.";

/* ------------------------------------------------------------------ *
 * Calling the website's own actions
 * ------------------------------------------------------------------ */

/**
 * The FormData an action takes. `undefined` and `null` are left out, `true` is
 * "on" as a ticked box sends it, `false` is left out as an unticked one is, and a
 * list repeats its name.
 */
export function formOf(
  fields: Record<string, string | number | boolean | Blob | readonly string[] | null | undefined>
): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === false) continue;
    if (value === true) form.set(name, "on");
    else if (value instanceof Blob) form.set(name, value);
    else if (typeof value === "object") for (const item of value) form.append(name, item);
    else form.set(name, String(value));
  }
  return form;
}

/**
 * An action's own result as the tool's answer: its message and the id, headline
 * and notes of its receipt. Whatever else it echoes is for the website's form
 * and stays here, as in `fromAction` in lib/api/v1/respond.ts: `editSession`
 * echoes the mentor's private note, and the person asking may be the student.
 */
export function fromActionState(state: ActionState, fallback = "Done."): ToolResult {
  // `null` is the state before anything was submitted, so nobody said what happened.
  if (state === null) throw new Error("An action finished without saying what happened.");
  if (!state.ok) return refused(state.error, state.field);
  const { receipt } = state;
  const message = state.message ?? receipt?.headline ?? fallback;
  return receipt
    ? done(message, { id: receipt.id, headline: receipt.headline, notes: receipt.notes })
    : done(message);
}

/**
 * For an action that ends in `redirect()` when it works: Next's redirect throws,
 * so that throw is the success.
 *
 * But a gate that turns somebody away redirects as well, to /login or to their
 * own home, and reading that as success would tell a person something was deleted
 * that was not. So the tool says which address means it worked: a path, matched
 * whole or, ending in "/", as what comes before the id of the thing just made.
 * `worked` is given that id. Any other address is a refusal, and one that no gate
 * sends people to is marked as `unsure`.
 */
export async function actionRedirect(
  run: () => Promise<ActionState>,
  success: { to: string | readonly string[]; worked: (id: string | null) => ToolResult }
): Promise<ToolResult> {
  let state: ActionState;
  try {
    state = await run();
  } catch (error) {
    const target = redirectTarget(error);
    if (target === null) throw error;
    const path = new URL(target, mcpOrigin()).pathname;
    for (const to of typeof success.to === "string" ? [success.to] : success.to) {
      if (path === to && !(to.length > 1 && to.endsWith("/"))) return success.worked(null);
      const id = to.length > 1 && to.endsWith("/") && path.startsWith(to) ? path.slice(to.length) : "";
      if (id && !id.includes("/")) return success.worked(decodeURIComponent(id));
    }
    return turnedAway(target);
  }
  return fromActionState(state);
}

/** Where the gates in lib/dal.ts send somebody: to sign in, to finish signing up, or to their own home. */
const GATES = new Set(["/", "/login", "/onboarding", ...Object.values(ROLE_HOME)]);

/**
 * The answer to a change that was sent to `target`, which nobody said means it
 * worked. A gate stands before the work, so its address means nothing was done.
 * Any other is where an action goes when it is finished. The few actions that
 * finish at one of the gates' addresses need a tool that says so, with
 * `actionRedirect`; define.test.ts has the list of them.
 */
export function turnedAway(target: string): ToolResult {
  return GATES.has(new URL(target, mcpOrigin()).pathname) ? refused(TURNED_AWAY) : unsure(TURNED_AWAY);
}

/** For a gate that sent the person somewhere else instead of answering. */
export const TURNED_AWAY = "Your account can't do that on Freshlog.";

/* ------------------------------------------------------------------ *
 * Fields more than one tool takes
 * ------------------------------------------------------------------ */

/** The id of something, from another tool's answer. */
export const id = (what: string) => z.string().trim().min(1).max(64).describe(what);

/** A day that exists, as YYYY-MM-DD. `new Date` would turn 31 February into 3 March without a word. */
export const day = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Write the date as YYYY-MM-DD.")
    .refine((value) => {
      const at = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(at.getTime()) && toDateInputValue(at) === value;
    }, "There is no such day.")
    .describe(`${what} YYYY-MM-DD.`);

/** Where a list starts and how much of it to send. */
export const paging = (most: number, usual: number) => ({
  limit: z.number().int().min(1).max(most).default(usual).describe(`How many to return, 1 to ${most}.`),
  offset: z.number().int().min(0).default(0).describe("How many to skip, to read on from an earlier answer."),
});

/** One page of a list held in memory, and the words that say how to get the next. */
export function pageOf<T>(
  rows: readonly T[],
  { limit, offset }: { limit: number; offset: number }
): { items: T[]; total: number; next_offset: number | null } {
  const items = rows.slice(offset, offset + limit);
  const end = offset + items.length;
  return { items, total: rows.length, next_offset: items.length > 0 && end < rows.length ? end : null };
}
