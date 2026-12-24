import "server-only";

import { applicationAccess } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

/**
 * One photo from a student's Results card, for the address that serves it and
 * for the connector: to exactly the people who read the student's application
 * (`applicationAccess`), and null alike for a photo they may not see and one
 * that does not exist.
 */
export async function resultPhotoFor(viewer: User, id: string) {
  const photo = await prisma.resultPhoto.findUnique({
    where: { id },
    select: {
      bytes: true,
      mimeType: true,
      student: {
        select: { id: true, enrollments: { select: { programId: true, exchangeId: true } } },
      },
    },
  });
  if (!photo || !(await applicationAccess(viewer, photo.student)).read) return null;
  return { bytes: photo.bytes, mimeType: photo.mimeType };
}
