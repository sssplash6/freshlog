import { applicationAccess } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";

// Reads the session and the database on every request; never prerender.
export const dynamic = "force-dynamic";

/**
 * Serve one photo from a student's Results card.
 *
 * Unlike an avatar, a photo here is an offer letter or a score report, so it
 * is read by exactly the people who read the student's application
 * (`applicationAccess`) — and a photo they may not see answers 404, the same
 * as one that does not exist.
 *
 * Cached hard and privately: a photo is never edited, only added or removed,
 * so its id is its version.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const viewer = await getCurrentUser();
  if (!viewer) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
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
  if (!photo || !(await applicationAccess(viewer, photo.student)).read) {
    return new Response("Not found", { status: 404 });
  }

  return new Response(photo.bytes, {
    headers: {
      "Content-Type": photo.mimeType,
      "Content-Length": String(photo.bytes.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
