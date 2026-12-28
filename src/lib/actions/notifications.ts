"use server";

import { revalidatePath } from "next/cache";

import { getCurrentUser } from "@/lib/dal";
import { countsForYou, forYouWhere } from "@/lib/for-you";
import { prisma } from "@/lib/prisma";

export async function markAllNotificationsRead(): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;

  await prisma.notification.updateMany({
    where: { userId: user.id, read: false },
    // The instant, not just the fact: "read" answers the badge, "when" is what
    // lets a feed say which of these are new since somebody last looked.
    data: { read: true, readAt: new Date() },
  });

  revalidatePath("/", "layout");
}

/** The same for what the bell counts (lib/for-you.ts); the session log stays as it was. */
export async function markForYouRead(): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  const now = new Date();

  await prisma.notification.updateMany({
    where: { userId: user.id, read: false, ...(countsForYou(user) ? forYouWhere(now) : {}) },
    data: { read: true, readAt: now },
  });

  revalidatePath("/", "layout");
}
