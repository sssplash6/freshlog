import { readdirSync, readFileSync } from "node:fs";

import { redirect } from "next/navigation";
import { describe, expect, it, vi } from "vitest";

import { actionRedirect, data, day, done, formOf, fromActionState, image, link, pageOf, refused, siteUrl, TURNED_AWAY, turnedAway } from "@/lib/mcp/define";
import { wordsOf } from "@/test/mcp";

vi.mock("@/lib/auth", () => ({ auth: async () => null }));

describe("answers", () => {
  it("sends an object both ways, and the same both ways", () => {
    const at = new Date("2026-12-24T10:00:00.000Z");
    const result = data({ at, gone: undefined }, "1 of 1.");
    expect(result.structuredContent).toEqual({ at: at.toISOString() });
    expect(JSON.parse(wordsOf(result).split("\n")[0])).toEqual(result.structuredContent);
    expect(wordsOf(result)).toContain("1 of 1.");
    expect(data([1, 2]).structuredContent).toBeUndefined();
  });

  it("says what was done, what was refused and which argument", () => {
    expect(done("Saved.").content).toEqual([{ type: "text", text: "Saved." }]);
    expect(done("Saved.", { id: "x" }).structuredContent).toEqual({ message: "Saved.", id: "x" });
    expect(refused("Too long.", "note")).toEqual({ isError: true, content: [{ type: "text", text: "note: Too long." }] });
    expect(image(new Uint8Array([1, 2]), "image/png").content[0]).toEqual({ type: "image", data: "AQI=", mimeType: "image/png" });
  });

  it("links to this site and to no other", () => {
    expect(link("/students/x", "Open it.").structuredContent).toEqual({ note: "Open it.", url: siteUrl("/students/x") });
    for (const url of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)"]) {
      expect(() => link(url, "Open it.")).toThrow("Not an address on this site");
    }
  });
});

describe("actionRedirect", () => {
  const goes = (to: string) => async () => redirect(to);
  const made = { to: ["/admin/students/", "/admin/students"], worked: (id: string | null) => done(id ? `Made ${id}.` : "Deleted.") };

  it("reads the address an action goes to when it works as success", async () => {
    expect(wordsOf(await actionRedirect(goes("/admin/students/abc?tab=work"), made))).toBe("Made abc.");
    expect(wordsOf(await actionRedirect(goes("/admin/students?deleted=1"), made))).toBe("Deleted.");
  });

  it("reads any other address as being turned away", async () => {
    for (const to of ["/login", "/", "/mentor", "/admin/students/abc/more", "/admin/students/"]) {
      const result = await actionRedirect(goes(to), made);
      expect(result.isError, to).toBe(true);
      expect(wordsOf(result)).toBe(TURNED_AWAY);
    }
  });

  it("marks an address no gate sends people to, since the work may be done by then", async () => {
    const mark = async (to: string) => (await actionRedirect(goes(to), made)).structuredContent;
    for (const gate of ["/login", "/login?next=%2Fx", "/", "/onboarding", "/admin", "/mentor", "/student"]) expect(await mark(gate), gate).toBeUndefined();
    for (const other of ["/admin/students/abc/more", "/programs/x", "/settings"]) expect(await mark(other), other).toEqual({ outcome: "unknown" });
  });

  // `turnedAway` reads a gate's address as "nothing was done". So an action that
  // goes to one when it is FINISHED belongs here, and its tool has to name that
  // address as the one that means it worked, or never let the redirect happen.
  it("knows every action that ends where a gate sends people", () => {
    const folder = "src/lib/actions";
    const ends = readdirSync(folder)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) => [...readFileSync(`${folder}/${file}`, "utf8").matchAll(/\bredirect\((.*)\);/g)].map(([, to]) => `${file} ${to}`))
      .filter((end) => {
        // An address that is worked out counts, unless what it begins with is no gate's.
        const start = / ["`](\/[^"`$]*)/.exec(end)?.[1];
        return start === undefined || turnedAway(start).structuredContent === undefined;
      });
    expect(ends.sort()).toEqual([
      // These two go to a page of the interviews, which is no gate's.
      "interviews.ts `${interviewsBase({ mentorId }, me.user.id)}/${interviewId}`",
      "interviews.ts interviewsBase(interview, me.user.id)",
      "mentors.ts \"/mentor\"",
      "profile.ts homeFor(user, next)",
      "programs.ts \"/admin\"",
      "students.ts \"/student\"",
      "students.ts \"/student\"",
    ]);
  });

  it("passes on a refusal, and a crash", async () => {
    const result = await actionRedirect(async () => ({ ok: false, error: "No.", field: "name" }), made);
    expect(wordsOf(result)).toBe("name: No.");
    await expect(
      actionRedirect(async () => {
        throw new Error("boom");
      }, made)
    ).rejects.toThrow("boom");
  });
});

describe("the small helpers", () => {
  it("passes on what an action says, and nothing it only echoes", () => {
    const state = { ok: true as const, message: "Logged.", receipt: { id: "r1", headline: "Logged.", notes: ["Emailed."], extra: "x" } };
    expect(fromActionState(state as never).structuredContent).toEqual({ message: "Logged.", id: "r1", headline: "Logged.", notes: ["Emailed."] });
    expect(() => fromActionState(null)).toThrow();
  });

  it("builds a form as a browser would", () => {
    const form = formOf({ a: "1", on: true, off: false, gone: undefined, none: null, ids: ["x", "y"], n: 0, empty: "" });
    expect([...form.entries()]).toEqual([["a", "1"], ["on", "on"], ["ids", "x"], ["ids", "y"], ["n", "0"], ["empty", ""]]);
  });

  it("knows a day that exists", () => {
    expect(day("When.").safeParse("2028-02-29").success).toBe(true);
    for (const bad of ["2026-02-29", "2026-02-31", "2026-13-01", "24.12.2026", ""]) expect(day("When.").safeParse(bad).success).toBe(false);
  });

  it("pages, and says where the next one starts", () => {
    expect(pageOf([1, 2, 3], { limit: 2, offset: 0 })).toEqual({ items: [1, 2], total: 3, next_offset: 2 });
    expect(pageOf([1, 2, 3], { limit: 2, offset: 2 })).toEqual({ items: [3], total: 3, next_offset: null });
    expect(pageOf([1, 2, 3], { limit: 2, offset: 9 })).toEqual({ items: [], total: 3, next_offset: null });
  });
});
