import "server-only";

import { programTotals, totalsByLevel } from "@/lib/hours";
import { prisma } from "@/lib/prisma";
import type { StudentWithHours } from "@/lib/queries";

/**
 * An institute's home, broken down by level: moved here from
 * `app/admin/page.tsx`, unchanged. `students` are the reader's, read with the
 * reader's scope, which for an institute's home is this one program.
 */
export async function instituteHome(programId: string, students: readonly StudentWithHours[]) {
  const levels = await prisma.programLevel.findMany({
    where: { programId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, standardMinutes: true, standardDays: true },
  });
  const programStandard = await prisma.program.findUniqueOrThrow({
    where: { id: programId },
    select: { standardMinutes: true, standardDays: true },
  });
  const enrolled = students.flatMap((s) => {
    const figures = s.byProgram.get(programId);
    return figures ? [figures] : [];
  });
  return { levels, programStandard, overall: programTotals(enrolled), split: totalsByLevel(enrolled) };
}
