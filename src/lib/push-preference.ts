import "server-only";

import type { NotificationCategory } from "@/lib/constants";
import { prisma } from "@/lib/prisma";

/**
 * One category's Push switch, for `userId`'s own phones. On is the default, so
 * turning it back on deletes the row rather than keeping one that says the
 * default, as `setNotificationPreference` does for the in-app and email switches.
 */
export async function setPushPreference(userId: string, category: NotificationCategory, on: boolean): Promise<void> {
  const key = { userId_category: { userId, category } };
  if (on) await prisma.pushPreference.deleteMany({ where: { userId, category } });
  else await prisma.pushPreference.upsert({ where: key, update: { on: false }, create: { userId, category, on: false } });
}
