import "server-only";

import type { ApiChangelog } from "@/lib/api/v1/types";
import { isUnseen, readChangelog, splitItem, whereOf, type SeenFields } from "@/lib/changelog";
import { pastWeek } from "@/lib/screens/changelog";

/**
 * What's new, as /changelog reads it: `CHANGELOG.md`'s days, newest first (the
 * parser's order), each item split into its headline and detail, and each day
 * marked unseen by `isUnseen`, which judges what this person read rather than
 * when they looked; and the page's figures for the past seven days (`pastWeek`).
 * Each item says where its change is (`whereOf`: untagged is the website's), so
 * the app can leave out what it doesn't have.
 */
export async function changelogFor(user: SeenFields): Promise<ApiChangelog> {
  const entries = await readChangelog();
  const week = pastWeek(entries);
  return {
    week: { added: week.new, fixed: week.fixed },
    days: entries.map((e) => ({
      day: e.date,
      unseen: isUnseen(e, user),
      new: e.new.map((text) => ({ ...splitItem(text), where: whereOf(text).where })),
      fixed: e.fixed.map((text) => ({ ...splitItem(text), where: whereOf(text).where })),
    })),
  };
}
