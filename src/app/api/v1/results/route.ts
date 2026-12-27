import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import { resultsBoardFor } from "@/lib/api/v1/results";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * The website's Results page (`resultsBoardFor`), filtered by `?program=`,
 * `?category=` and `?year=` as its URL is. A 404 to anybody the page is one
 * to: no program they read records results.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const query = new URL(request.url).searchParams;
  const board = await resultsBoardFor(user, {
    program: query.get("program"),
    category: query.get("category"),
    year: query.get("year"),
  });
  if (!board) return refused("Not found.", 404);
  return ok(board);
}
