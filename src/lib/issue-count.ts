import "server-only";

import { attentionFor } from "@/lib/attention";
import { prisma } from "@/lib/prisma";
import type { Profile } from "@/lib/profile";
import type { User } from "@/generated/prisma/client";

/**
 * How many active issues the bell shows: the rows `/notifications` lists,
 * without the "all clear" line.
 *
 * Every page wears the bell, and the menu loads its pages in full ahead of a
 * tap, so one click used to count the same issues seven times, each time from
 * every student's hours. The count is kept until something is written.
 */

/**
 * Longest a count is kept while nothing is written. The rows also turn on the
 * clock (a use-by date passes at midnight), so it cannot be kept for good.
 */
const KEEP_MS = 15_000;

type Kept = { stamp: string; at: number; count: Promise<number> };
const kept = new Map<string, Kept>();

/**
 * A value that moves with every write to the database: `total_changes` counts
 * the rows this process has written, `data_version` moves when any other
 * process (a script, the other colour during a deploy) commits.
 */
async function writeStamp(): Promise<string> {
  const [own, others] = await Promise.all([
    prisma.$queryRaw<{ n: number | bigint }[]>`SELECT total_changes() AS n`,
    prisma.$queryRaw<{ data_version: number | bigint }[]>`PRAGMA data_version`,
  ]);
  return `${own[0].n}:${others[0].data_version}`;
}

export async function issueCount(user: User, profile: Profile): Promise<number> {
  const stamp = await writeStamp();
  const key = `${user.id}:${profile}`;
  const now = Date.now();

  const held = kept.get(key);
  if (held && held.stamp === stamp && now - held.at < KEEP_MS) return held.count;

  // Nothing older than KEEP_MS is ever read again, so it need not be held.
  for (const [k, v] of kept) if (now - v.at >= KEEP_MS) kept.delete(k);

  // The promise is kept, not the number: pages loaded in the same moment wait
  // for one count instead of each starting their own.
  const count = attentionFor(user, profile).then(
    ({ statuses }) => statuses.filter((s) => s.type !== "ALL_CLEAR").length
  );
  const mine = { stamp, at: now, count };
  kept.set(key, mine);
  // A count that failed is nobody's answer: the next page asks again.
  count.catch(() => {
    if (kept.get(key) === mine) kept.delete(key);
  });
  return count;
}
