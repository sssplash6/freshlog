import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetApdashCache } from "@/lib/apdash-client";
import { admissionsSwitchHref, inBothApps } from "@/lib/apdash-switch";
import { scopeSeesAdmissions } from "@/lib/admissions-programs";

const PEOPLE = {
  version: 1,
  people: [{ email: "sega@freshman.academy", name: "Sega", staffRoles: ["admin"], student: false }],
};

beforeEach(() => {
  resetApdashCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("who sees the Consultations | Admissions programs switch", () => {
  it("is somebody whose email is in apdash's people, in any case", () => {
    const people = [{ email: "sega@freshman.academy" }];
    expect(inBothApps("Sega@Freshman.Academy ", people)).toBe(true);
    expect(inBothApps("valera@freshman.academy", people)).toBe(false);
    expect(inBothApps(null, people)).toBe(false);
    expect(inBothApps("sega@freshman.academy", null)).toBe(false);
  });

  it("links to the public address for them, and to nothing for anybody else", async () => {
    vi.stubEnv("APDASH_URL", "http://127.0.0.1:3002");
    vi.stubEnv("APDASH_PUBLIC_URL", "https://ap.freshlog.net");
    vi.stubEnv("APDASH_API_SECRET", "s3cret");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(PEOPLE)));
    expect(await admissionsSwitchHref({ email: "SEGA@freshman.academy" })).toBe("https://ap.freshlog.net");
    expect(await admissionsSwitchHref({ email: "valera@freshman.academy" })).toBeNull();
  });

  it("is nobody while the link is not configured, or apdash does not answer", async () => {
    const fetchMock = vi.fn(async () => Response.json(PEOPLE));
    vi.stubGlobal("fetch", fetchMock);
    expect(await admissionsSwitchHref({ email: "sega@freshman.academy" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("APDASH_URL", "http://127.0.0.1:3002");
    vi.stubEnv("APDASH_PUBLIC_URL", "https://ap.freshlog.net");
    vi.stubEnv("APDASH_API_SECRET", "s3cret");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 502 })));
    expect(await admissionsSwitchHref({ email: "sega@freshman.academy" })).toBeNull();
  });
});

describe("who reads the admissions cohorts under Programs", () => {
  it("is a platform admin, or an admin of a program the consultations land in", () => {
    expect(scopeSeesAdmissions("ALL", [])).toBe(true);
    expect(scopeSeesAdmissions(new Set(["p-ga"]), ["p-ga"])).toBe(true);
    expect(scopeSeesAdmissions(new Set(["p-masters"]), ["p-ga"])).toBe(false);
    expect(scopeSeesAdmissions(new Set(), ["p-ga"])).toBe(false);
  });
});
