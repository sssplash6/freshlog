import "server-only";

import { canActAsMentor } from "@/lib/constants";
import { googleConfigured } from "@/lib/google";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

/**
 * Whether Settings offers this person Google Calendar and Meet, and how their
 * own connection stands. Mentors only, and only once Google is configured on
 * this deployment. The stored token and Google's last error are not selected:
 * neither is for the person to read.
 */
export async function googleConnectionFor(user: Pick<User, "id" | "role" | "isMentor">) {
  const offered = canActAsMentor(user) && googleConfigured();
  const connection = offered
    ? await prisma.googleConnection.findUnique({
        where: { userId: user.id },
        select: { googleEmail: true, failedAt: true, lastSyncAt: true },
      })
    : null;
  return { offered, connection };
}
