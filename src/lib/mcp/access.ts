import { ROLES } from "@/lib/constants";
import type { Prisma } from "@/generated/prisma/client";

/** Whom AI access can be turned on for: staff, mentors, and anybody who administers a program. Not students. */
export const TEAM = {
  OR: [{ role: { not: ROLES.STUDENT } }, { isMentor: true }, { staffGrants: { some: {} } }],
} satisfies Prisma.UserWhereInput;
