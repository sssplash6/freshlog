import "server-only";

import { analyticsWithAdmissions } from "@/lib/admissions-programs";
import { analyticsData, instituteAnalyticsData } from "@/lib/analytics";
import { analyticsRatings } from "@/lib/analytics-ratings";
import type { Frame } from "@/lib/analytics-view";
import { canActAsMentor } from "@/lib/constants";
import type { Profile } from "@/lib/profile";
import { spaceOf } from "@/lib/space";
import type { User } from "@/generated/prisma/client";

/**
 * What `/analytics` reads for one reader, for the page and for the connector
 * (`lib/mcp/tools/insights.ts`): moved here from the page, unchanged. Who may
 * open it at all is the caller's to ask (`requireRole` there).
 */
export async function analyticsView(viewer: User, lens: Profile, wantsSchool: boolean) {
  const asMentor = lens === "mentor" && canActAsMentor(viewer);

  // Somebody whose whole work is one institute starts in it, with its levels
  // where the programs would be — and keeps the school one link away, since
  // the school-wide read is everybody's (lib/space.ts). The rows are a
  // narrower read of the same ledger, never a different one.
  const space = await spaceOf(viewer, lens);
  const inInstitute = space.kind === "institute" && !wantsSchool;
  // The school's frame adds the Admissions Program app's cohorts, each hour
  // once (`admissions-programs.ts`) — exactly the ledger's data while the two
  // apps are not linked. An institute's frame is its levels and nothing else.
  const data = inInstitute
    ? await instituteAnalyticsData(space.programId)
    : await analyticsWithAdmissions(await analyticsData(undefined));
  // A mentor's rating beside their rank, through /feedback's own gate. Not in
  // an institute's frame: its "programs" are levels, which no rating names.
  const ratings = inInstitute ? null : await analyticsRatings(viewer, data);

  const frame: Frame = inInstitute ? { kind: "institute", name: space.name } : { kind: "school" };
  return { asMentor, space, inInstitute, frame, data, ratings };
}
