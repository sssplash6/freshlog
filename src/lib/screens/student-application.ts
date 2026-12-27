import "server-only";

import { adminWriteScope, scopeCovers } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

/**
 * A student's university application, read once for `/students/[id]` and for
 * the connector (`lib/mcp/tools/applications.ts`): the snapshot, their
 * universities, the shared list to pick from, whether the reader may correct a
 * word count, and their AP scores, in that order. Moved here from the page,
 * unchanged.
 *
 * It asks nobody's permission: `access` is `applicationAccess`'s answer, and the
 * caller reads this only when that says they may.
 */
export function applicationRecord(me: User, profile: { id: string }, access: { write: boolean }) {
  return Promise.all([
    prisma.studentApplication.findUnique({ where: { studentId: profile.id } }),
    prisma.studentUniversity.findMany({
      where: { studentId: profile.id },
      include: {
        university: { select: { id: true, name: true, supplementalWords: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    access.write
      ? prisma.university.findMany({
          orderBy: { name: "asc" },
          select: { id: true, name: true, supplementalWords: true },
        })
      : Promise.resolve([]),
    // A word count is the university's, for every student who lists it, so
    // correcting one is an admin's — of any program that tracks them.
    access.write
      ? adminWriteScope(me).then(async (scope) =>
          (
            await prisma.program.findMany({
              where: { tracksAdmissions: true },
              select: { id: true },
            })
          ).some((p) => scopeCovers(scope, p.id))
        )
      : Promise.resolve(false),
    prisma.studentApScore.findMany({
      where: { studentId: profile.id },
      select: { id: true, subject: true, score: true },
      orderBy: { subject: "asc" },
    }),
  ]);
}
