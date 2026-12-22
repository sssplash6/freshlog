import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import type { InterviewTemplateRow, InterviewTemplates } from "@/lib/api/v1/types";
import { adminScope, scopeIsEmpty } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";
import { allInterviewTemplates, type StoredTemplate } from "@/lib/interview-template-store";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

const row = (t: StoredTemplate): InterviewTemplateRow => ({
  id: t.id,
  name: t.name,
  summary: t.summary,
  questions: [...t.questions],
});

/**
 * The practice-interview templates with their questions, as the website's
 * /interviews/templates lists them, for anybody who administers a program
 * (its `requireAdminAccess`); anyone else is answered like a page that does
 * not exist. Read-only: platform admins change them on the website.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  if (scopeIsEmpty(await adminScope(user))) return refused("Not found.", 404);
  const templates = await allInterviewTemplates();
  return ok({
    canEdit: user.platformAdmin,
    live: templates.filter((t) => t.retiredAt === null).map(row),
    retired: templates.filter((t) => t.retiredAt !== null).map(row),
  } satisfies InterviewTemplates);
}
