import { USER_STATUS } from "@/lib/constants";
import { prisma } from "@/lib/prisma";

/**
 * How many students a task for everyone in a program reaches: `setProgramTask`'s
 * own set, said to whoever is about to set one. The caller gates.
 */
export function programTaskReach(programId: string): Promise<number> {
  return prisma.studentEnrollment.count({
    where: { programId, student: { user: { status: USER_STATUS.ACTIVE } } },
  });
}
