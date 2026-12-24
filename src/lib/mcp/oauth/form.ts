import "server-only";

import { count, overLimit, TOKEN_FAILURES_PER_MINUTE } from "@/lib/mcp/limits";
import { OPEN_CORS } from "@/lib/mcp/oauth/metadata";

/**
 * What /oauth/token and /oauth/revoke have in common: a form in, JSON out, no
 * cookie looked at, and an answer nobody keeps.
 */

const NO_STORE = { ...OPEN_CORS, "Cache-Control": "no-store", Pragma: "no-cache" };

export const answer = (body: unknown, status = 200): Response => Response.json(body, { status, headers: NO_STORE });

/** An OAuth refusal: a word from RFC 6749, and a sentence for whoever reads the app's log. */
export const refusal = (error: string, description: string, status = 400): Response =>
  answer({ error, error_description: description }, status);

/** Asked by a browser before it posts from another site. No credentials are allowed, so there is nothing to lose. */
export const preflight = (): Response =>
  new Response(null, {
    status: 204,
    headers: {
      ...OPEN_CORS,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
      "Access-Control-Max-Age": "3600",
    },
  });

const MAX_FORM_CHARS = 16_000;

/** The form's fields, or null when it is not a form, is absurdly long, or says one thing twice. */
export async function readForm(request: Request): Promise<Record<string, string> | null> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FORM_CHARS) return null;
  const text = await request.text();
  if (text.length > MAX_FORM_CHARS) return null;
  const fields: Record<string, string> = Object.create(null);
  for (const [name, value] of new URLSearchParams(text)) {
    if (name in fields) return null;
    // A field left blank is a field left out (RFC 6749 §3.2).
    if (value !== "") fields[name] = value;
  }
  return fields;
}

/**
 * Who is guessing. The first address the proxy in front of us was told, which a
 * caller could make up: this only slows somebody down, and what stops them is
 * that a token is 256 random bits.
 */
const failuresOf = (request: Request): string =>
  `token-failures:${(request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64) || "unknown"}`;

export const tooManyFailures = (request: Request): boolean => overLimit(failuresOf(request), TOKEN_FAILURES_PER_MINUTE);
export const countFailure = (request: Request): void => count(failuresOf(request));
