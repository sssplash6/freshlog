import "server-only";

import * as z from "zod";

import { actAs } from "@/lib/acting-as";
import { redirectTarget } from "@/lib/api/v1/respond";
import { recordCall, type Outcome } from "@/lib/mcp/audit";
import { SCOPE } from "@/lib/mcp/config";
import type { ToolContext } from "@/lib/mcp/context";
import { NOT_FOUND, refused, TURNED_AWAY, type AnyTool, type ToolResult } from "@/lib/mcp/define";
import { CALLS_PER_MINUTE, count, overLimit } from "@/lib/mcp/limits";
import { once, repeatKey } from "@/lib/mcp/repeat";

/**
 * The one way a tool runs, whichever address and whichever protocol the call
 * came by. Everything true of every tool is here, so no tool file repeats it:
 *
 *   1. the connection may do this kind of thing, and the tool is this person's;
 *   2. they are not calling faster than a person's assistant would;
 *   3. the arguments are what the tool takes;
 *   4. a change already made is not made twice (repeat.ts);
 *   5. it runs AS the person: `getCurrentUser` answers with them, so the gates,
 *      the ledger and the notices are the website's own;
 *   6. whatever escapes the tool becomes a sentence, never a stack;
 *   7. the answer is short enough to be read;
 *   8. a row is kept of it (audit.ts).
 */
export async function runTool(tool: AnyTool, ctx: ToolContext, given: unknown): Promise<ToolResult> {
  const started = Date.now();
  const { result, outcome } = await answer(tool, ctx, given);
  await recordCall({
    userId: ctx.user.id,
    grantId: ctx.grantId,
    clientHost: ctx.clientHost,
    tool: tool.name,
    kind: tool.kind,
    outcome,
    durationMs: Date.now() - started,
    args: given,
  });
  return result;
}

type Answer = { result: ToolResult; outcome: Outcome };

const no = (message: string): Answer => ({ result: refused(message), outcome: "REFUSED" });

async function answer(tool: AnyTool, ctx: ToolContext, given: unknown): Promise<Answer> {
  if (!allowedBy(tool, ctx.scopes)) return no(LOOK_ONLY);

  const key = `calls:${tool.kind}:${ctx.user.id}`;
  if (overLimit(key, CALLS_PER_MINUTE[tool.kind])) {
    return { result: refused("Too many calls in the last minute. Wait a minute, then go on."), outcome: "LIMITED" };
  }
  count(key);

  try {
    // Asked again, although the list left it out: a tool can be called by a name
    // the app remembers from before the person lost the right to it.
    if (!(await actAs(ctx.user.id, async () => tool.available(ctx)))) return no(NOT_YOURS);

    const { args, anyway, wrong } = splitRepeat(tool, given);
    if (wrong) return no(wrong);
    const parsed = tool.input.safeParse(args);
    if (!parsed.success) return no(whatIsWrong(parsed.error));

    const work = () => actAs(ctx.user.id, () => tool.run(ctx, parsed.data));
    if (!guarded(tool)) {
      const result = await settled(tool, work);
      return { result: shortEnough(tool, result), outcome: result.isError ? "REFUSED" : "OK" };
    }
    const { result, repeated } = await once(
      repeatKey(ctx.user.id, tool.name, parsed.data),
      async () => shortEnough(tool, await settled(tool, work)),
      { anyway }
    );
    if (repeated && !result.isError) return { result: notTwice(result), outcome: "REPEATED" };
    return { result, outcome: result.isError ? "REFUSED" : "OK" };
  } catch (error) {
    // The tool's name and the error, for whoever reads the log. Never the
    // arguments: they are what people wrote about each other.
    console.error(`[mcp] ${tool.name} failed:`, error);
    return { result: refused(tool.kind === "read" ? READ_FAILED : WRITE_FAILED), outcome: "ERROR" };
  }
}

export const LOOK_ONLY =
  "This connection can only look things up. To make changes, the person connects again and leaves \"Make changes for me\" ticked.";
export const NOT_YOURS = "Your account doesn't have this on Freshlog.";
export const READ_FAILED = "Something went wrong, and nothing was read. Try again.";
export const WRITE_FAILED =
  "Something went wrong. Nothing was changed, or it may have been: check before trying again.";

/** Whether a connection with these scopes may use this tool at all. */
export function allowedBy(tool: AnyTool, scopes: readonly string[]): boolean {
  return scopes.includes(SCOPE.READ) && (tool.kind === "read" || scopes.includes(SCOPE.WRITE));
}

/** Whether doing it twice is worse than doing it once, and nobody has said otherwise. */
export const guarded = (tool: AnyTool): boolean => tool.kind !== "read" && !tool.idempotent;

/** The argument every guarded tool takes besides its own. */
export const ALLOW_REPEAT = "allow_repeat";
export const ALLOW_REPEAT_SCHEMA = {
  type: "boolean",
  description:
    "Leave out. An identical call within 90 seconds is answered with the first one's result instead of being done twice. Send true only when the person really does want the same thing done again.",
} as const;

function splitRepeat(tool: AnyTool, given: unknown): { args: unknown; anyway: boolean; wrong?: string } {
  if (given === undefined || given === null) return { args: {}, anyway: false };
  if (!guarded(tool) || typeof given !== "object" || !Object.hasOwn(given, ALLOW_REPEAT)) {
    return { args: given, anyway: false };
  }
  const { [ALLOW_REPEAT]: anyway, ...args } = given as Record<string, unknown>;
  if (anyway !== undefined && typeof anyway !== "boolean") {
    return { args, anyway: false, wrong: `${ALLOW_REPEAT}: send true or leave it out.` };
  }
  return { args, anyway: anyway === true };
}

/** zod's list of what is wrong, one clause per argument, by the argument's name. */
function whatIsWrong(error: z.ZodError): string {
  const problems = error.issues.slice(0, 8).map((issue) => {
    const where = issue.path.map(String).join(".");
    return where ? `${where}: ${issue.message}` : issue.message;
  });
  return `Check the arguments. ${problems.join("; ")}`;
}

/**
 * Runs the tool, turning a redirect or a not-found that escaped it into words.
 * They are how the website's gates say no, and they throw. A tool whose action
 * redirects because it WORKED says so itself, with `actionRedirect`.
 */
async function settled(tool: AnyTool, work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work();
  } catch (error) {
    if (redirectTarget(error) !== null) return refused(TURNED_AWAY);
    if (isNotFound(error)) return refused(NOT_FOUND);
    throw error;
  }
}

/** Next's `notFound()`, by the digest it puts on the error; run.test.ts throws a real one against this. */
function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("digest" in error)) return false;
  return String(error.digest).startsWith("NEXT_HTTP_ERROR_FALLBACK;404");
}

function notTwice(result: ToolResult): ToolResult {
  return {
    ...result,
    content: [
      {
        type: "text",
        text: `This was already done a moment ago with the same arguments, so it was not done twice. What follows is the first result. Send ${ALLOW_REPEAT}: true only if the person wants it done again.`,
      },
      ...result.content,
    ],
  };
}

/** Every client shows an answer of this size whole; past it one of them cuts it off without saying so. */
export const MAX_ANSWER_CHARS = 40_000;

/**
 * An answer too long to be read is not sent cut short: half a list reads as a
 * whole one. A read is refused with how to ask for less. A change has already
 * happened, so it must never come back as a refusal: it says that it worked.
 */
function shortEnough(tool: AnyTool, result: ToolResult): ToolResult {
  const length = result.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0);
  if (length <= MAX_ANSWER_CHARS) return result;
  if (tool.kind !== "read" && !result.isError) {
    return { content: [{ type: "text", text: "Done. The full answer was too long to send, so look the record up to see it." }] };
  }
  return refused(
    `That answer is too long to send (${length.toLocaleString("en-US")} characters, ${MAX_ANSWER_CHARS.toLocaleString("en-US")} at most). Ask for less: a smaller limit, a narrower filter or a shorter period.`
  );
}
