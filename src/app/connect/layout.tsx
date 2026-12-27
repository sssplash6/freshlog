import { AppShell } from "@/components/app-shell";
import { getCurrentUser } from "@/lib/dal";

// Authenticated, per-user pages that read the database on every request.
// Never prerender them at build time — on Render the SQLite disk only exists
// at runtime, so build-time DB access would fail.
export const dynamic = "force-dynamic";

/**
 * Whether you may be here is each page's to ask, not this layout's: somebody
 * whose session has run out signs in and comes back to the upload they were sent
 * to, and only the page knows which one that was.
 */
export default async function ConnectLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  return user ? <AppShell user={user}>{children}</AppShell> : children;
}
