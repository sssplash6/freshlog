import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetApdashCache } from "@/lib/apdash-client";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import { admin, grant, mentor, platformAdmin, program } from "@/test/db";

/** Admissions programs and the app switch, with the other app answering (or not) through `fetch`. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { GET } = await import("@/app/api/v1/admissions/route");
const { GET: APP } = await import("@/app/api/v1/admissions/app/route");

const today = programToday();
const HOURS = {
  version: 1,
  generatedAt: `${today}T05:00:00.000Z`,
  from: "2026-09-01",
  to: today,
  programs: [
    {
      id: "pg-old",
      name: "August Cohort",
      status: "archived",
      month: "August",
      year: 2026,
      timezone: "Asia/Tashkent",
      weekCount: 8,
      studentCount: 4,
      mentors: [],
      entries: [],
    },
    {
      id: "pg-nov",
      name: "November Offline Admissions Program",
      status: "active",
      month: "November",
      year: 2027,
      timezone: "Asia/Tashkent",
      weekCount: 12,
      studentCount: 15,
      mentors: [{ email: "f@x.org", name: "Felicia" }],
      entries: [
        { id: "a", date: today, kind: "lecture", mentor: { email: "f@x.org", name: "Felicia" }, minutes: 80 },
        { id: "b", date: today, kind: "consultation", mentor: { email: "g@x.org", name: "Gulnora" }, minutes: 30 },
      ],
    },
  ],
};
const PEOPLE = { version: 1, people: [{ email: "both@freshman.academy", name: "Both", staffRoles: ["admin"], student: false }] };

let apdash: ReturnType<typeof vi.fn>;
function answers(status = 200) {
  apdash = vi.fn(async (url: URL | string) =>
    status !== 200 ? new Response("down", { status }) : Response.json(String(url).includes("/people") ? PEOPLE : HOURS)
  );
  vi.stubGlobal("fetch", apdash);
}
function link() {
  vi.stubEnv("APDASH_URL", "http://127.0.0.1:3002");
  vi.stubEnv("APDASH_PUBLIC_URL", "https://ap.freshlog.net");
  vi.stubEnv("APDASH_API_SECRET", "s3cret");
}
const get = (query = "") => GET(new Request(`http://localhost/api/v1/admissions${query}`));

beforeEach(() => {
  actor.value = null;
  resetApdashCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
  answers();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/v1/admissions", () => {
  it("answers 404 to everybody while the apps are not linked, and asks the other app nothing", async () => {
    expect((await get()).status).toBe(401);
    actor.value = { id: (await platformAdmin()).id };
    expect(await (await get()).json()).toEqual({ ok: false, error: "Not found." });
    expect(apdash).not.toHaveBeenCalled();
  });

  it("answers 404 to a mentor and to an admin of a program the consultations don't land in", async () => {
    link();
    vi.stubEnv("APDASH_PROGRAMS", JSON.stringify({ ga: "Global Admissions" }));
    await program("Global Admissions");
    actor.value = { id: (await mentor()).id };
    expect((await get()).status).toBe(404);
    const other = await admin("Masters Admin");
    await grant({ userId: other.id, programId: (await program("Master's Program")).id });
    actor.value = { id: other.id };
    expect((await get()).status).toBe(404);
  });

  it("sends every cohort as the website sums it, active first, for an admin of the program they land in", async () => {
    link();
    vi.stubEnv("APDASH_PROGRAMS", JSON.stringify({ ga: "Global Admissions" }));
    const ga = await program("Global Admissions");
    const valera = await admin("Valera");
    await grant({ userId: valera.id, programId: ga.id });
    actor.value = { id: valera.id };
    const body = await (await get("?period=30")).json();
    expect(body).toMatchObject({
      url: "https://ap.freshlog.net",
      period: "30",
      phrase: "in the last 30 days",
      answered: true,
      periods: [
        { key: "all", label: "All time" },
        { key: "90", label: "Last 90 days" },
        { key: "30", label: "Last 30 days" },
        { key: "week", label: "This week" },
      ],
    });
    expect(body.cohorts.map((c: { name: string }) => c.name)).toEqual(["November Offline Admissions Program", "August Cohort"]);
    expect(body.cohorts[0]).toEqual({
      id: "pg-nov",
      name: "November Offline Admissions Program",
      archived: false,
      students: 15,
      mentors: 1,
      weekCount: 12,
      minutes: 110,
      alsoInFreshlog: 0,
      byMentor: [
        { name: "Felicia", seated: true, classes: 1, consultations: 0, minutes: 80 },
        { name: "Gulnora", seated: false, classes: 0, consultations: 1, minutes: 30 },
      ],
    });
    expect(String(apdash.mock.calls[0][0])).toContain(`to=${today}`);
  });

  it("says the other app didn't answer, with no cohorts, rather than failing", async () => {
    link();
    answers(502);
    actor.value = { id: (await platformAdmin()).id };
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ answered: false, cohorts: [], period: "all", phrase: "to date" });
  });
});

describe("GET /api/v1/admissions/app", () => {
  it("links somebody with an account in the other app, and nobody else, or anybody while not linked", async () => {
    expect((await APP()).status).toBe(401);
    const both = await prisma.user.create({ data: { email: "both@freshman.academy", name: "Both", role: "ADMIN" } });
    actor.value = { id: both.id };
    expect(await (await APP()).json()).toEqual({ url: null });
    link();
    expect(await (await APP()).json()).toEqual({ url: "https://ap.freshlog.net" });
    actor.value = { id: (await mentor()).id };
    expect(await (await APP()).json()).toEqual({ url: null });
  });
});
