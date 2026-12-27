"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/lib/actions/shared";
import { assertPlatformAdmin } from "@/lib/authz";
import { isArchived } from "@/lib/constants";
import { getCurrentUser } from "@/lib/dal";
import { TEAM } from "@/lib/mcp/access";
import { endGrantsOf } from "@/lib/mcp/oauth/grants";
import { prisma } from "@/lib/prisma";

/**
 * Let one person connect their own Claude or ChatGPT, or stop them.
 *
 * Platform admins only. Turning it off ends what they had connected as well, so
 * turning it on again later never brings an old connection back to life.
 */
export async function setAiAccess(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const denied = assertPlatformAdmin(await getCurrentUser());
  if (denied) return denied;

  const userId = String(formData.get("userId") ?? "");
  const on = formData.get("on") === "true";
  const person = await prisma.user.findFirst({ where: { id: userId, ...(on ? TEAM : {}) } });
  if (!person || (on && isArchived(person))) return { ok: false, error: "That person isn't on the team any more. Reload the page." };

  await prisma.$transaction([
    prisma.user.update({ where: { id: person.id }, data: { aiAccess: on } }),
    ...(on ? [] : endGrantsOf(person.id)),
  ]);
  revalidatePath("/", "layout");
  const name = person.name ?? person.email;
  return { ok: true, message: on ? `${name} can connect Claude or ChatGPT now.` : `${name} can't use Claude or ChatGPT here any more.` };
}
