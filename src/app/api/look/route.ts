import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";

// Reads the session and writes the database; never prerender.
export const dynamic = "force-dynamic";

/**
 * "I have the new version open", or the old one: `POST /api/look`, the word
 * itself as the body. Sent by the browser (noteLook in lib/look.ts) because
 * only the browser knows; it writes the caller's own row and nothing else.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });

  const look = await request.text();
  if (look !== "new" && look !== "old") return new Response(null, { status: 400 });

  await prisma.user.update({ where: { id: user.id }, data: { look, lookAt: new Date() } });
  return new Response(null, { status: 204 });
}
