"use server";

import { revalidatePath } from "next/cache";

import { assertPlatformAdmin } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";
import { ACCESS_LEVELS, isAbility, isMentorAccess } from "@/lib/mentor-access";
import { accessRules } from "@/lib/mentor-rules";
import { prisma } from "@/lib/prisma";
import type { ActionState } from "@/lib/actions/shared";

/**
 * Switch one thing a kind of mentor may do, for every mentor of that kind.
 *
 * Platform admins only, as grants are: it widens what mentors read in every
 * program, not only in one an admin holds.
 */
export async function setMentorAccessRule(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const denied = assertPlatformAdmin(await getCurrentUser());
  if (denied) return denied;

  const level = formData.get("level");
  const ability = formData.get("ability");
  if (!isMentorAccess(level) || !isAbility(ability)) {
    return { ok: false, error: "That setting no longer exists. Reload the page." };
  }
  const on = formData.get("on") === "true";

  const now = (await accessRules())[level];
  await prisma.mentorAccessRule.upsert({
    where: { level },
    // Only the one switched: two admins on two switches must not undo each other.
    update: { [ability]: on },
    create: { level, ...now, [ability]: on },
  });
  revalidatePath("/", "layout");
  const label = ACCESS_LEVELS.find((l) => l.value === level)!.label;
  return { ok: true, message: `${label} saved.` };
}
