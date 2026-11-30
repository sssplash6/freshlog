import { afterEach, describe, expect, it, vi } from "vitest";

import { freshweekPayrollUrl, liveHoursFromFreshWeek } from "@/lib/payroll-api/freshweek";

/** What FreshWeek answers for a mentor with one filed session. */
const OK = {
  state: "ok",
  data: {
    generatedAt: "2026-12-10T05:00:00.000Z",
    today: "2026-12-10",
    startsOn: "2026-12-01",
    rates: [{ effectiveFrom: "2026-12-01", centsPerHour: 2500 }],
    sessions: [
      {
        id: "s1",
        date: "2026-12-02",
        minutes: 60,
        centsPerHour: 2500,
        student: "Aziza",
        program: "SAT",
        noShow: false,
        extra: false,
        disputed: false,
        status: "filed",
      },
    ],
    next: { salary: 0, minutes: 0 },
  },
};

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn(async () =>
    typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("liveHoursFromFreshWeek", () => {
  it("asks nobody while FreshWeek isn't configured", async () => {
    vi.stubEnv("FRESHWEEK_URL", "");
    vi.stubEnv("PAYROLL_API_SECRET", "s3cret");
    const fetchMock = answer(OK);
    expect(await liveHoursFromFreshWeek("m@x.org")).toEqual({ state: "none" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for the mentor by email, with the shared secret, and reads the card", async () => {
    vi.stubEnv("FRESHWEEK_URL", "https://www.freshweek.org");
    vi.stubEnv("PAYROLL_API_SECRET", "s3cret");
    const fetchMock = answer(OK);
    expect(await liveHoursFromFreshWeek(" Mira@Freshman.Academy ")).toEqual(OK);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://www.freshweek.org/api/hours/v1/live?email=mira%40freshman.academy");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer s3cret");
  });

  it("turns a failure or an unreadable answer into 'couldn't reach', never a figure", async () => {
    vi.stubEnv("FRESHWEEK_URL", "https://www.freshweek.org/");
    vi.stubEnv("PAYROLL_API_SECRET", "s3cret");
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer("down", 502);
    expect(await liveHoursFromFreshWeek("m@x.org")).toMatchObject({ state: "unavailable" });
    answer({ ...OK, data: { ...OK.data, sessions: [{ ...OK.data.sessions[0], minutes: -5 }] } });
    expect(await liveHoursFromFreshWeek("m@x.org")).toMatchObject({ state: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await liveHoursFromFreshWeek("m@x.org")).toMatchObject({ state: "unavailable" });
  });

  it("files pay requests at FreshWeek's payroll page", () => {
    vi.stubEnv("FRESHWEEK_URL", "https://www.freshweek.org");
    expect(freshweekPayrollUrl()).toBe("https://www.freshweek.org/payroll");
  });
});
