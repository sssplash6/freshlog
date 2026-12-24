import "server-only";

import { cache } from "react";

import {
  DEFAULT_RULES,
  MENTOR_ACCESS,
  type AccessRules,
  type RulesByLevel,
} from "@/lib/mentor-access";
import { prisma } from "@/lib/prisma";

/** What each kind of mentor may do now: the saved row, else the default. */
export const accessRules = cache(async (): Promise<RulesByLevel> => {
  const rows = await prisma.mentorAccessRule.findMany();
  const of = (level: keyof RulesByLevel): AccessRules => {
    const row = rows.find((r) => r.level === level);
    if (!row) return DEFAULT_RULES[level];
    const { programStudents, applications, studentTasks, exchanges } = row;
    return { programStudents, applications, studentTasks, exchanges };
  };
  return { GENERAL: of("GENERAL"), LIMITED: of("LIMITED") };
});

/**
 * What THIS mentor may do. Anything but GENERAL is read as LIMITED, so a value
 * this code does not know narrows rather than widens.
 */
export const mentorRules = cache(async (mentorId: string): Promise<AccessRules> => {
  const [mentor, rules] = await Promise.all([
    prisma.user.findUnique({ where: { id: mentorId }, select: { mentorAccess: true } }),
    accessRules(),
  ]);
  return mentor?.mentorAccess === MENTOR_ACCESS.GENERAL ? rules.GENERAL : rules.LIMITED;
});
