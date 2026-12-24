import "server-only";

import { adminScope, adminWriteScope, scopeIsEmpty, type AdminScope } from "@/lib/authz";
import { canActAsMentor, ROLES } from "@/lib/constants";
import { mcpOrigin } from "@/lib/mcp/config";
import type { User } from "@/generated/prisma/client";

/**
 * Who is asking, handed to every tool.
 *
 * `user` comes from the token and from nowhere else: no tool takes an argument
 * that says whose name to act in.
 */
export type ToolContext = {
  user: User;
  scopes: readonly string[];
  /** The connection this call came through, and the app at the other end of it. */
  grantId: string;
  clientId: string;
  clientHost: string;
  /** This site's address, no slash on the end. */
  origin: string;
  facts: Facts;
};

/**
 * What the website's own functions say about this person. Asked at most once a
 * request, and only if a tool wants to know: every tool asks whether it is this
 * person's at all when the list is made.
 */
export type Facts = {
  platformAdmin: boolean;
  isMentor: boolean;
  isStudent: boolean;
  /** The programs they may read as staff: any level of grant. */
  adminScope: () => Promise<AdminScope>;
  /** The programs they may change: an ADMIN grant. */
  writeScope: () => Promise<AdminScope>;
  /** Whether /admin is theirs to open, as `requireStaff` decides it (src/lib/dal.ts). */
  isStaff: () => Promise<boolean>;
};

const STAFF = new Set<string>([ROLES.ADMIN, ROLES.DEPT_LEADER, ROLES.SALES]);

function lazily<T>(ask: () => Promise<T>): () => Promise<T> {
  let answer: Promise<T> | undefined;
  return () => (answer ??= ask());
}

export function factsFor(user: User): Facts {
  const readScope = lazily(() => adminScope(user));
  return {
    platformAdmin: user.platformAdmin,
    isMentor: canActAsMentor(user),
    isStudent: user.role === ROLES.STUDENT,
    adminScope: readScope,
    writeScope: lazily(() => adminWriteScope(user)),
    isStaff: lazily(async () => STAFF.has(user.role) || !scopeIsEmpty(await readScope())),
  };
}

export function contextFor(caller: Omit<ToolContext, "origin" | "facts">): ToolContext {
  return { ...caller, origin: mcpOrigin(), facts: factsFor(caller.user) };
}
