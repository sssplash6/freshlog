import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CACHE_MS,
  apdashHours,
  apdashHoursBetween,
  apdashPeople,
  parseHours,
  resetApdashCache,
} from "@/lib/apdash-client";

const PEOPLE = {
  version: 1,
  people: [
    { email: "Sega@Freshman.Academy", name: "Sega", staffRoles: ["admin"], student: false },
    { email: "", name: "No email", staffRoles: ["mentor"], student: false },
    { email: "kid@example.com", name: "Kid", staffRoles: [], student: true },
  ],
};

const HOURS = {
  version: 1,
  generatedAt: "2026-12-08T10:00:00.000Z",
  from: "2026-11-01",
  to: "2026-12-08",
  programs: [
    {
      id: "pg-nov",
      name: "November Offline Admissions Program",
      status: "active",
      month: "November",
      year: 2027,
      timezone: "Asia/Tashkent",
      weekCount: 12,
      studentCount: 15,
      mentors: [{ email: "F@x.org", name: "Felicia" }],
      entries: [
        { id: "a", date: "2026-12-07", kind: "lecture", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 80 },
        { id: "b", date: "2026-12-07", kind: "consultation", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 30, loggedSessionId: "ls1" },
        // Unreadable entries are dropped, never guessed.
        { id: "c", date: "7 Dec", kind: "lecture", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 80 },
        { id: "d", date: "2026-12-07", kind: "party", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 80 },
        { id: "e", date: "2026-12-07", kind: "seminar", mentor: { email: "f@x.org", name: "Felicia" }, minutes: -5 },
      ],
    },
  ],
};

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (..._args: unknown[]) =>
    typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function configure() {
  vi.stubEnv("APDASH_URL", "http://127.0.0.1:3002");
  vi.stubEnv("APDASH_PUBLIC_URL", "https://ap.freshlog.net");
  vi.stubEnv("APDASH_API_SECRET", "s3cret");
}

beforeEach(() => {
  resetApdashCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apdash client", () => {
  it("asks nobody while any of the three settings is unset", async () => {
    configure();
    vi.stubEnv("APDASH_PUBLIC_URL", "");
    const fetchMock = answer(PEOPLE);
    expect(await apdashPeople()).toBeNull();
    expect(await apdashHours("2026-11-01", "2026-12-08")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the shared secret as a bearer token, and reads people lowercased", async () => {
    configure();
    const fetchMock = answer(PEOPLE);
    const people = await apdashPeople();
    expect(people?.map((p) => p.email)).toEqual(["sega@freshman.academy", "kid@example.com"]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://127.0.0.1:3002/api/integrations/freshlog/v1/people");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer s3cret");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("gives up after five seconds and treats it as no data", async () => {
    configure();
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
          })
      )
    );
    const pending = apdashPeople();
    controller.abort();
    expect(await pending).toBeNull();
    expect(timeout).toHaveBeenCalledWith(5_000);
    // Logged, and never with the secret.
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).toContain("TimeoutError");
    expect(logged).not.toContain("s3cret");
  });

  it("keeps an answer for five minutes, then asks again", async () => {
    configure();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
    const fetchMock = answer(PEOPLE);
    await apdashPeople();
    await apdashPeople();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(Date.now() + CACHE_MS + 1));
    await apdashPeople();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caches hours per window", async () => {
    configure();
    const fetchMock = answer(HOURS);
    await apdashHours("2026-11-01", "2026-12-08");
    await apdashHours("2026-11-01", "2026-12-08");
    await apdashHours("2026-11-02", "2026-12-08");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "http://127.0.0.1:3002/api/integrations/freshlog/v1/hours?from=2026-11-01&to=2026-12-08"
    );
  });

  it("reads a refusal, a wrong version or a page of HTML as no data", async () => {
    configure();
    answer({ error: "Unauthorized." }, 401);
    expect(await apdashPeople()).toBeNull();
    resetApdashCache();
    answer({ version: 2, people: [] });
    expect(await apdashPeople()).toBeNull();
    resetApdashCache();
    answer("<html>Bad gateway</html>");
    expect(await apdashHours("2026-11-01", "2026-12-08")).toBeNull();
    resetApdashCache();
    answer({ version: 1, from: "2026-11-01", to: "2026-12-08", programs: "nope" });
    expect(await apdashHours("2026-11-01", "2026-12-08")).toBeNull();
  });

  it("drops entries it cannot read and keeps the rest", () => {
    const hours = parseHours(HOURS);
    const [p] = hours.programs;
    expect(p.entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect(p.entries[1].loggedSessionId).toBe("ls1");
    expect(p.entries[0].loggedSessionId).toBeNull();
    expect(p.mentors).toEqual([{ email: "f@x.org", name: "Felicia" }]);
    expect(p.studentCount).toBe(15);
  });

  it("never asks for more than 400 days at once", async () => {
    configure();
    const fetchMock = answer(HOURS);
    expect(await apdashHours("2026-01-01", "2027-02-05")).toBeNull(); // 401 days
    expect(fetchMock).not.toHaveBeenCalled();
    const all = await apdashHoursBetween("2026-01-01", "2027-03-01");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const windows = fetchMock.mock.calls.map((c) => new URL(String(c[0])).search);
    expect(windows).toEqual(["?from=2026-01-01&to=2027-02-04", "?from=2027-02-05&to=2027-03-01"]);
    // Both pieces' entries, under one program.
    expect(all?.programs).toHaveLength(1);
    expect(all?.programs[0].entries).toHaveLength(4);
  });

  it("is no data when any piece of a long window is", async () => {
    configure();
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => (n++ === 0 ? Response.json(HOURS) : new Response("down", { status: 502 })))
    );
    expect(await apdashHoursBetween("2026-01-01", "2027-03-01")).toBeNull();
  });
});
