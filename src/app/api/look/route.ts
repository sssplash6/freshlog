import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";

// Reads the session and writes the database; never prerender.
export const dynamic = "force-dynamic";

/**
 * "I have read that freshlog was updated": `POST /api/look` with the word
 * `told`, from components/new-version-notice.tsx. It writes the caller's own
 * row and nothing else. A page left open from before the update still sends
 * "new" or "old", which says nothing about the notice, so those are refused.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  if ((await request.text()) !== "told") return new Response(null, { status: 400 });

  await prisma.user.update({ where: { id: user.id }, data: { look: "told", lookAt: new Date() } });
  return new Response(null, { status: 204 });
}
