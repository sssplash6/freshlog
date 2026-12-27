import type { Reader } from "@/lib/api/v1/sessions";
import type { ApiPlanItem, ApiTask } from "@/lib/api/v1/types";
import { planItemFor, taskFor } from "@/lib/api/v1/work";
import { canManageStudent, scopeCovers } from "@/lib/authz";
import { prisma } from "@/lib/prisma";

/**
 * One task or plan item, for whom the student's page shows it to.
 *
 * That page reads somebody as staff or as a mentor and never as both: whoever
 * runs one of the student's programs is shown the rows of the programs they run
 * (`studentScope`), though they mentor the student in another. So `get_task`
 * answers exactly the rows `get_student_work` lists. A row that is their own to
 * do, or their own to look after, is theirs wherever it is.
 */
async function onTheirPage(reader: Reader, row: ApiTask | ApiPlanItem): Promise<boolean> {
  if (row.student.userId === reader.user.id || row.mentor?.id === reader.user.id) return true;
  if (scopeCovers(reader.read, row.program.id)) return true;
  const profile = await prisma.studentProfile.findUnique({
    where: { id: row.student.id },
    select: { id: true, enrollments: { select: { programId: true } } },
  });
  return profile !== null && !(await canManageStudent(reader.user, profile));
}

/** The task as this person may see it; null for one that isn't there and one that isn't theirs. */
export async function taskToRead(reader: Reader, id: string): Promise<ApiTask | null> {
  const task = await taskFor(reader, id);
  return task && (await onTheirPage(reader, task)) ? task : null;
}

/** The plan item, by the same rule. */
export async function planItemToRead(reader: Reader, id: string): Promise<ApiPlanItem | null> {
  const item = await planItemFor(reader, id);
  return item && (await onTheirPage(reader, item)) ? item : null;
}
