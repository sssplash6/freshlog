import { inactive, mayUse, refused, signInAgain } from "@/lib/api/v1/respond";
import { applicationAccess } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * One photo from a student's Results card, for the app: the website's
 * /api/result-photo/:id, which the proxy keeps behind its cookie check, served
 * under the bearer instead. The same rule (whoever reads the student's
 * application, `applicationAccess`; a photo they may not see is a 404, as one
 * that does not exist) and the same headers: the type sniffed on upload,
 * `nosniff`, and a private, immutable cache, since a photo is never edited.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const photo = await prisma.resultPhoto.findUnique({
    where: { id: (await params).id },
    select: {
      bytes: true,
      mimeType: true,
      student: { select: { id: true, enrollments: { select: { programId: true, exchangeId: true } } } },
    },
  });
  if (!photo || !(await applicationAccess(user, photo.student)).read) return refused("Not found.", 404);
  return new Response(photo.bytes, {
    headers: {
      "Content-Type": photo.mimeType,
      "Content-Length": String(photo.bytes.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
