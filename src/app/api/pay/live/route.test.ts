import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The card's poll: the viewer's own pay, and FreshWeek asked only for a mentor with a rate. */
const viewer = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; role: string; isMentor: boolean },
}));
const rates = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/lib/dal", () => ({ getCurrentUser: async () => viewer.user }));
vi.mock("@/lib/pay-data", () => ({
  ratesOf: async () =>
    Array.from({ length: rates.count }, (_, i) => ({
      id: `r${i}`,
      centsPerHour: 2500,
      effectiveFrom: new Date("2026-12-01T00:00:00Z"),
      createdAt: new Date(),
    })),
}));

const { GET } = await import("@/app/api/pay/live/route");

const fetchMock = vi.fn(async () => Response.json({ state: "blocked", message: "Ask finance." }));

beforeEach(() => {
  viewer.user = { id: "u1", email: "mira@freshman.academy", role: "MENTOR", isMentor: false };
  rates.count = 1;
  vi.stubEnv("FRESHWEEK_URL", "https://www.freshweek.org");
  vi.stubEnv("PAYROLL_API_SECRET", "s3cret");
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /api/pay/live", () => {
  it("refuses without a session", async () => {
    viewer.user = null;
    expect((await GET()).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers FreshWeek's card for a mentor with a rate, uncached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ state: "blocked", message: "Ask finance." });
    expect(String((fetchMock.mock.calls[0] as unknown as [URL])[0])).toContain(
      "email=mira%40freshman.academy"
    );
  });

  it("has no card, and asks FreshWeek nothing, for a mentor without a rate or a non-mentor", async () => {
    rates.count = 0;
    expect(await (await GET()).json()).toEqual({ state: "none" });
    rates.count = 1;
    viewer.user = { id: "s1", email: "kid@x.org", role: "STUDENT", isMentor: false };
    expect(await (await GET()).json()).toEqual({ state: "none" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
