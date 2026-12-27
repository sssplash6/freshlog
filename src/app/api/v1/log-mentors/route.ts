import { logMentorsFor, logOptionsFor, onBehalfMentor } from "@/lib/api/v1/log";
import { inactive, mayUse, ok, refused, signInAgain } from "@/lib/api/v1/respond";
import { readerFor } from "@/lib/api/v1/sessions";
import { scopeIsEmpty, scopeProgramFilter } from "@/lib/authz";
import { getCurrentUser } from "@/lib/dal";

// Reads the token and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/**
 * Who an admin may log a session for: the mentors of the programs they may
 * change (`logMentorsFor`), narrowed to one with `?program=`. A reader who may
 * change no program logs for nobody but themselves, and is answered like a
 * page that does not exist.
 *
 * A list of one is that mentor picked, so their row carries their options too,
 * as `log-options?mentor=<id>` answers them with the same `?program=`: the
 * app's sheet has its form without a second round trip (`LogMentor`).
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return signInAgain();
  if (!mayUse(user)) return inactive();
  const reader = await readerFor(user);
  if (scopeIsEmpty(reader.write)) return refused("Not found.", 404);
  const program = new URL(request.url).searchParams.get("program")?.trim() || undefined;
  const mentors = await logMentorsFor(reader, program);
  if (mentors.length !== 1) return ok(mentors);
  const mentor = await onBehalfMentor(reader, mentors[0].id);
  if (!mentor) return ok(mentors);
  const options = await logOptionsFor(mentor, new Date(), { programIds: scopeProgramFilter(reader.write), program });
  return ok([{ ...mentors[0], options }]);
}
