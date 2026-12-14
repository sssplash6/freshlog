import { AppShell } from "@/components/app-shell";
import { requireAdminAccess } from "@/lib/dal";

// Authenticated, per-user pages that read the database on every request.
// Never prerender them at build time — the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

export default async function ResultsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireAdminAccess();
  return <AppShell user={user}>{children}</AppShell>;
}
