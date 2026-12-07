import { describe, expect, it } from "vitest";

import { importedLoggedSessions } from "@/lib/admissions-programs";
import { prisma } from "@/lib/prisma";

describe("importedLoggedSessions", () => {
  it("names the apdash consultations that became sessions here, and no others", async () => {
    await prisma.importedSession.createMany({
      data: [
        { source: "apdash", externalId: "ls-logged", sessionId: "s-1" },
        // A claim that never became a session: apdash's copy still counts.
        { source: "apdash", externalId: "ls-claimed", sessionId: null },
        // Another source's id, the same string.
        { source: "meet", externalId: "ls-meet", sessionId: "s-2" },
      ],
    });
    const found = await importedLoggedSessions(["ls-logged", "ls-claimed", "ls-meet", "ls-unknown"]);
    expect([...found]).toEqual(["ls-logged"]);
    expect(await importedLoggedSessions([])).toEqual(new Set());
  });
});
