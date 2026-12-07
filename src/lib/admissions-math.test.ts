import { describe, expect, it } from "vitest";

import type { AnalyticsData } from "@/lib/analytics";
import { grantOf, totals } from "@/lib/analytics-math";
import {
  ADMISSIONS_GROUP,
  admissionsWindow,
  readAdmissionsPeriod,
  summarizeCohort,
  withAdmissions,
  type KnownMentor,
} from "@/lib/admissions-math";
import type { ApdashHours, ApdashProgram } from "@/lib/apdash-client";

const BASE: AnalyticsData = {
  programs: [{ id: "p-ga", name: "Global Admissions", colorIndex: 0, archived: false, granted: 600, forfeited: 0 }],
  mentors: [{ id: "u-fel", name: "Felicia", avatar: null }],
  rows: [
    // The consultation apdash pushed here, already a Freshlog session.
    [0, 0, 0, 20261207, 30, 0],
    [0, 0, 1, 20261201, 60, 0],
  ],
};

function cohort(over: Partial<ApdashProgram> = {}): ApdashProgram {
  return {
    id: "pg-nov",
    name: "November Offline Admissions Program",
    status: "active",
    month: "November",
    year: 2027,
    timezone: "Asia/Tashkent",
    weekCount: 12,
    studentCount: 15,
    mentors: [
      { email: "f@x.org", name: "Felicia" },
      { email: "t@x.org", name: "Timur" },
    ],
    entries: [
      { id: "a", date: "2026-12-07", kind: "lecture", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 80, loggedSessionId: null },
      { id: "b", date: "2026-12-07", kind: "consultation", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 30, loggedSessionId: "ls-imported" },
      { id: "c", date: "2026-12-05", kind: "consultation", mentor: { email: "o@x.org", name: "Oybek" }, minutes: 45, loggedSessionId: "ls-refused" },
    ],
    ...over,
  };
}

const HOURS: ApdashHours = { from: "2026-09-01", to: "2026-12-08", generatedAt: null, programs: [cohort()] };
const KNOWN = new Map<string, KnownMentor>([["f@x.org", { id: "u-fel", name: "Felicia", avatar: null }]]);
const IMPORTED = new Set(["ls-imported"]);

describe("withAdmissions", () => {
  it("is the ledger's data, untouched, when apdash sent nothing", () => {
    expect(withAdmissions(BASE, null, IMPORTED, KNOWN)).toBe(BASE);
    expect(withAdmissions(BASE, { ...HOURS, programs: [] }, IMPORTED, KNOWN)).toBe(BASE);
  });

  it("adds each cohort under the admissions heading, and counts an imported consultation once", () => {
    const merged = withAdmissions(BASE, HOURS, IMPORTED, KNOWN);
    expect(merged.programs[1]).toMatchObject({
      id: "apdash:pg-nov",
      group: ADMISSIONS_GROUP,
      granted: 0,
      students: 15,
    });
    // 90 of Freshlog's own, plus the lecture (80) and the consultation that
    // never became a Freshlog session (45). The imported one (30) is not added.
    expect(totals(merged.rows).hours).toBe(90 + 80 + 45);
    expect(merged.rows.filter((r) => r[0] === 1).map((r) => r[4]).sort()).toEqual([45, 80]);
    // The input is not changed.
    expect(BASE.rows).toHaveLength(2);
    expect(BASE.programs).toHaveLength(1);
  });

  it("puts a Freshlog mentor's admissions hours on their own row, and gives a stranger one", () => {
    const merged = withAdmissions(BASE, HOURS, IMPORTED, KNOWN);
    const felicia = merged.mentors.findIndex((m) => m.id === "u-fel");
    expect(merged.mentors.filter((m) => m.id === "u-fel")).toHaveLength(1);
    expect(totals(merged.rows.filter((r) => r[1] === felicia)).hours).toBe(90 + 80);
    expect(merged.mentors.find((m) => m.id === "apdash:o@x.org")?.name).toBe("Oybek");
  });

  it("keeps rows in day order and does not move the ledger's Remaining", () => {
    const merged = withAdmissions(BASE, HOURS, IMPORTED, KNOWN);
    const days = merged.rows.map((r) => r[3]);
    expect(days).toEqual([...days].sort((a, b) => a - b));
    const ledgerRows = merged.rows.filter((r) => !merged.programs[r[0]].group);
    expect(grantOf(ledgerRows, merged.programs, null)).toEqual(grantOf(BASE.rows, BASE.programs, null));
  });

  it("counts a cohort as one stand-in student, never one per entry", () => {
    const merged = withAdmissions(BASE, HOURS, IMPORTED, KNOWN);
    expect(totals(merged.rows).students).toBe(2 + 1);
  });

  it("marks an archived cohort archived", () => {
    const merged = withAdmissions(BASE, { ...HOURS, programs: [cohort({ status: "archived" })] }, IMPORTED, KNOWN);
    expect(merged.programs[1].archived).toBe(true);
  });
});

describe("summarizeCohort", () => {
  it("sums per mentor and in total, whole, and says how much Freshlog already holds", () => {
    const s = summarizeCohort(cohort(), IMPORTED);
    expect(s.minutes).toBe(155);
    expect(s.alsoInFreshlog).toBe(30);
    expect(s.byMentor.map((m) => [m.name, m.minutes, m.classes, m.consultations, m.seated])).toEqual([
      ["Felicia", 110, 1, 1, true],
      ["Oybek", 45, 0, 1, false],
      ["Timur", 0, 0, 0, true],
    ]);
  });
});

describe("admissions periods", () => {
  it("reads all time unless asked otherwise", () => {
    expect(readAdmissionsPeriod(null)).toBe("all");
    expect(readAdmissionsPeriod("30")).toBe("30");
    expect(readAdmissionsPeriod("1000")).toBe("all");
  });

  it("counts windows back from today, ends included, and the week from Monday", () => {
    expect(admissionsWindow("all", "2026-12-08", "2026-09-01")).toMatchObject({ from: "2026-09-01", to: "2026-12-08" });
    expect(admissionsWindow("30", "2026-12-08", "2026-09-01")).toMatchObject({ from: "2026-11-09", to: "2026-12-08" });
    // 8 December 2026 is a Tuesday.
    expect(admissionsWindow("week", "2026-12-08", "2026-09-01")).toMatchObject({ from: "2026-12-07" });
  });
});
