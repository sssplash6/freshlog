import { describe, expect, it } from "vitest";

import { hoursLine, recapFigures, type RecapRow } from "@/lib/recap";

const row = (day: string, person = "a", more: Partial<RecapRow> = {}): RecapRow => ({
  day,
  minutes: 60,
  person,
  program: "p",
  purpose: null,
  ...more,
});

describe("recapFigures", () => {
  it("has no story below three sessions", () => {
    expect(recapFigures("student", [row("2026-09-01"), row("2026-09-02")])).toBeNull();
  });

  it("counts a run in weeks that turn over on Monday", () => {
    // Sunday 6 September and Monday 7 September are two weeks; the 21st leaves a gap.
    const f = recapFigures("student", [row("2026-09-06"), row("2026-09-07"), row("2026-09-21")])!;
    expect(f.streak).toBe(2);
    expect(f.days).toHaveLength(3);
  });

  it("names no busiest month or weekday on a tie", () => {
    const f = recapFigures("student", [row("2026-09-01"), row("2026-10-01"), row("2026-11-04")])!;
    expect(f.busiestMonth).toBeNull();
    expect(f.guess).toBeNull();
    expect(f.weekday).toBeNull();
  });

  it("asks about the busiest month among three real ones", () => {
    const f = recapFigures("student", [row("2026-08-04"), row("2026-09-01"), row("2026-10-06"), row("2026-10-07"), row("2026-11-10")])!;
    expect(f.busiestMonth).toBe(9);
    expect(f.months).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 1, 0]);
    expect(f.week).toEqual([0, 0, 4, 1, 0, 0, 0]);
    expect(f.guess).toEqual([8, 9, 10]);
    expect(f.weekday).toEqual({ day: 2, sessions: 4 });
  });

  it("puts the person met most first, and time breaks a tie", () => {
    const f = recapFigures("student", [row("2026-09-01", "a"), row("2026-09-02", "b", { minutes: 90 }), row("2026-09-03", "a"), row("2026-09-04", "b")])!;
    expect(f.people.map((p) => p.id)).toEqual(["b", "a"]);
  });

  it("leaves a paragraph out of the topics", () => {
    const f = recapFigures("student", [
      row("2026-09-01", "a", { purpose: "Main essay" }),
      row("2026-09-02", "a", { purpose: "x".repeat(200) }),
      row("2026-09-03"),
    ])!;
    expect(f.topics).toEqual(["Main essay"]);
  });

  it("gives everyone a type", () => {
    const three = [row("2026-09-01", "a"), row("2026-10-07", "b"), row("2026-11-12", "c")];
    expect(recapFigures("student", three)!.type.name).toBe("The Spark");
    expect(recapFigures("mentor", three)!.type.name).toBe("The Guide");
    expect(recapFigures("student", three, 4)!.type.name).toBe("The Finisher");
  });
});

it("compares hours only when the comparison flatters", () => {
  expect(hoursLine(100)).toBeNull();
  expect(hoursLine(14 * 60)).toContain("9 football matches");
  expect(hoursLine(31 * 60)).toContain("more than a full day");
  expect(hoursLine(60 * 60)).toContain("2 full days");
});
