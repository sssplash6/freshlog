import { describe, expect, it } from "vitest";

import { analyticsData } from "@/lib/analytics";
import { grantOf } from "@/lib/analytics-math";
import { programTotals } from "@/lib/hours";
import { studentsWithHours } from "@/lib/queries";
import { studentsOf } from "@/app/programs/reads";
import { allocation, mentor, program, session, student } from "@/test/db";

/**
 * A program card on Analytics and its row on Programs read the same grant
 * through two queries (`grantsIn` and `studentsWithHours`), each working out
 * forfeiture for itself. They must land on the same minutes, or the card's
 * "% of total", "left" and "expired" stop matching the row beside it.
 */
describe("Analytics grant figures", () => {
  it("are the Programs page's, expired, missed and extra time included", async () => {
    const p = await program("Flexible");
    const m = await mentor();
    const a = await student({ programId: p.id });
    // Expired with time unused: 600 granted, 240 drawn, 360 lost.
    await allocation({ studentId: a.id, mentorId: m.id, minutes: 600, deadlineInDays: -1 });
    await session({ studentId: a.id, mentorId: m.id, minutes: 240 });
    const b = await student({ programId: p.id });
    await allocation({ studentId: b.id, mentorId: m.id, minutes: 600 });
    await session({ studentId: b.id, mentorId: m.id, minutes: 60, attended: false });
    await session({ studentId: b.id, mentorId: m.id, minutes: 30, withinPlan: false });

    const rows = await studentsWithHours(
      { enrollments: { some: { programId: p.id } } },
      { programIds: [p.id] }
    );
    const row = programTotals(studentsOf(rows, p.id));
    const data = await analyticsData(undefined);
    const card = grantOf(data.rows, data.programs, data.programs.findIndex((x) => x.id === p.id));

    expect(card).toEqual({
      granted: row.allotted,
      drawn: row.completed + row.missed,
      forfeited: row.forfeited,
      remaining: row.remaining,
    });
    expect(card).toEqual({ granted: 1200, drawn: 300, forfeited: 360, remaining: 540 });
  });
});
