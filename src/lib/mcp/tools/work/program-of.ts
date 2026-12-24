import { scopeCovers } from "@/lib/authz";
import type { ToolContext } from "@/lib/mcp/context";
import { NOT_FOUND, refused, type ToolResult } from "@/lib/mcp/define";
import { prisma } from "@/lib/prisma";

export type StaffProgram = { id: string; name: string; canWrite: boolean };

/**
 * A program this person is staff of, or the refusal: the same words for one that
 * isn't theirs and one that was never made. `need` "write" also turns away
 * somebody whose level only reads.
 */
export async function programOf(
  { facts }: ToolContext,
  id: string,
  need: "read" | "write"
): Promise<{ program: StaffProgram } | { refusal: ToolResult }> {
  // A platform admin's scope covers an id nobody has, so the row is asked for as well.
  const program = scopeCovers(await facts.adminScope(), id)
    ? await prisma.program.findUnique({ where: { id }, select: { id: true, name: true } })
    : null;
  if (!program) return { refusal: refused(NOT_FOUND, "program_id") };
  const canWrite = scopeCovers(await facts.writeScope(), id);
  if (need === "write" && !canWrite) {
    return { refusal: refused(`This person's level in ${program.name} reads and changes nothing.`, "program_id") };
  }
  return { program: { ...program, canWrite } };
}
