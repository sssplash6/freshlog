import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Work the server does in a person's name while they are not there.
 *
 * The Google Meet sync (`lib/meet-sync.ts`) logs a call the moment it is sure
 * who the student was, and it does that from a cron run with nobody signed in.
 * Rather than a second way of logging a session — one that would have to repeat
 * every rule `logSession` keeps — it runs the ordinary action as the mentor:
 * `getCurrentUser` answers with them for the length of `actAs`, so the gates,
 * the ledger, the student's notice and their right to dispute are the ones a
 * mentor pressing Save gets.
 *
 * The MCP connector (`lib/mcp/run.ts`) does the same for the same reason: a
 * person's own Claude or ChatGPT calls a tool, and it runs the ordinary action
 * as them.
 *
 * Only server code can enter this. Nothing a browser or the app sends reaches
 * the store: it is set by `actAs` and read by `getCurrentUser`. It has two
 * callers. The sync is behind CRON_SECRET, and the connector's id comes from the
 * token it verified and never from anything else in the request.
 */
const acting = new AsyncLocalStorage<string>();

/** The user id `actAs` is running as, if any. */
export function actingUserId(): string | undefined {
  return acting.getStore();
}

/** Run `work` as this user: inside it, `getCurrentUser` is them. */
export function actAs<T>(userId: string, work: () => Promise<T>): Promise<T> {
  return acting.run(userId, work);
}
