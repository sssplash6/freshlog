import "server-only";

import { prisma } from "@/lib/prisma";

/**
 * One person's stored picture, by their user id, or null. Any signed-in reader
 * may see any face (the same faces are chips everywhere), so whoever calls this
 * asks only that somebody is signed in.
 */
export function avatarImageOf(userId: string) {
  return prisma.avatarImage.findUnique({
    where: { userId },
    select: { bytes: true, mimeType: true },
  });
}
