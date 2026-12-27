import "server-only";

import { NOT_YOUR_PROGRAM } from "@/lib/api/v1/admin-gates";
import { scopeCovers, scopeIsEmpty } from "@/lib/authz";
import type { ToolContext } from "@/lib/mcp/context";
import { NOT_FOUND, refused, type ToolResult } from "@/lib/mcp/define";
import { prisma } from "@/lib/prisma";
import type { Program } from "@/generated/prisma/client";

/** What the program and mentor tools ask before they read or change anything. */

/** Staff of at least one program, at any level: who the admin's pages open for. */
export const readsPrograms = async ({ facts }: ToolContext) => !scopeIsEmpty(await facts.adminScope());

/** An admin of at least one program. */
export const runsPrograms = async ({ facts }: ToolContext) => !scopeIsEmpty(await facts.writeScope());

/**
 * The program, or what to answer instead. A platform admin's scope covers any
 * id at all, so the row is looked up as well; and somebody who reads a program
 * without administering it knows it exists, so they are told which it is.
 */
export async function programFor(
  { facts }: ToolContext,
  programId: string,
  need: "read" | "write"
): Promise<{ program: Program; writes: boolean } | { refusal: ToolResult }> {
  const program = scopeCovers(await facts.adminScope(), programId)
    ? await prisma.program.findUnique({ where: { id: programId } })
    : null;
  if (!program) return { refusal: refused(NOT_FOUND, "program_id") };
  const writes = scopeCovers(await facts.writeScope(), programId);
  if (need === "write" && !writes) return { refusal: refused(NOT_YOUR_PROGRAM, "program_id") };
  return { program, writes };
}

/** The same for a level or a cohort: gated on the program its row names. */
export async function gateOn(
  { facts }: ToolContext,
  row: { programId: string } | null,
  field: string
): Promise<ToolResult | null> {
  if (!row || !scopeCovers(await facts.adminScope(), row.programId)) return refused(NOT_FOUND, field);
  return scopeCovers(await facts.writeScope(), row.programId) ? null : refused(NOT_YOUR_PROGRAM, field);
}
