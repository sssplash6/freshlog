import "server-only";

import { prisma } from "@/lib/prisma";
import type { ToolKind } from "@/lib/mcp/define";

/**
 * One row for every tool an AI app ran, so "who did this, and through what" has
 * an answer after the fact. The change itself is recorded where the website
 * records it; this says it came from an app.
 *
 * Ids and nothing else out of the arguments. A note, an email, an amount or a
 * bank detail belongs in the record it was written to, not copied to a table
 * nobody guards.
 */

export type Outcome = "OK" | "REFUSED" | "REPEATED" | "LIMITED" | "ERROR";

export type AuditEntry = {
  userId: string;
  grantId: string;
  clientHost: string;
  tool: string;
  kind: ToolKind;
  outcome: Outcome;
  durationMs: number;
  args: unknown;
};

const IS_ID_NAME = /^id$|^ids$|_ids?$|[a-z]Ids?$/;
/**
 * Our ids are cuids, or 43 characters of base64url for an upload. No spaces, dots
 * or "@", so never prose or an email; and always a digit, so a name a model sent
 * where an id goes is not kept either.
 */
const IS_ID = /^(?=.*\d)[A-Za-z0-9_-]{1,64}$/;
const MAX_IDS = 50;

/** The ids among a tool's arguments, by argument name, as JSON; null when there are none. */
export function idsAmong(args: unknown): string | null {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return null;
  const found: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(args)) {
    if (name.length > 64 || !IS_ID_NAME.test(name)) continue;
    if (typeof value === "string" && IS_ID.test(value)) found[name] = value;
    if (Array.isArray(value)) {
      const ids = value.filter((v): v is string => typeof v === "string" && IS_ID.test(v)).slice(0, MAX_IDS);
      if (ids.length > 0) found[name] = ids;
    }
  }
  return Object.keys(found).length > 0 ? JSON.stringify(found) : null;
}

/** Never throws: the work is done by now, and a full disk must not turn it into a failure the app retries. */
export async function recordCall({ args, ...entry }: AuditEntry): Promise<void> {
  try {
    await prisma.mcpCall.create({ data: { ...entry, ids: idsAmong(args) } });
  } catch (error) {
    console.error("[mcp] call not recorded:", error);
  }
}
