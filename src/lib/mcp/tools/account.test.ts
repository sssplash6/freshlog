import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sealToken } from "@/lib/google";
import { TOOLS } from "@/lib/mcp/tools";
import { keepUpload, withUpload } from "@/lib/mcp/uploads";
import { done, refused } from "@/lib/mcp/define";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { admin, level, mentor, pairing, platformAdmin, PNG_BYTES, program, student } from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const png = () => new Blob([PNG], { type: "image/png" });

const notify = (userId: string, title: string) =>
  prisma.notification.create({ data: { userId, type: "TASK_SET", message: title } });

describe("get_me", () => {
  it("is the person whose connection it is", async () => {
    const m = await mentor("Test Person");
    const result = await callTool(m, "get_me");
    expect(result.structuredContent).toMatchObject({ id: m.id, name: "Test Person", email: m.email, platform_admin: false });
  });

  it("gives a student the id the student tools take", async () => {
    const p = await program();
    const s = await student({ programId: p.id });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
    const me = (await callTool(user, "get_me")).structuredContent!;
    expect(me.student_profile_id).toBe(s.id);
    expect(me.roles).toEqual(["student"]);
  });
});

describe("notifications", () => {
  it("lists one's own and nobody else's, a page at a time, and marks nothing read", async () => {
    const [m, other] = [await mentor(), await mentor()];
    for (const title of ["One", "Two", "Three"]) await notify(m.id, title);
    await notify(other.id, "Not yours");

    const first = (await callTool(m, "list_notifications", { limit: 2 })).structuredContent!;
    expect(first.notifications).toHaveLength(2);
    expect(first.unread).toBe(3);
    const second = (await callTool(m, "list_notifications", { limit: 2, cursor: first.next_cursor })).structuredContent!;
    expect(second.notifications).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    expect(JSON.stringify([first, second])).not.toContain("Not yours");
    expect(await prisma.notification.count({ where: { userId: m.id, read: false } })).toBe(3);
  });

  it("says which argument is wrong", async () => {
    const result = await callTool(await mentor(), "list_notifications", { cursor: "not a cursor" });
    expect(result.isError).toBe(true);
    expect(wordsOf(result)).toMatch(/^cursor: /);
  });

  it("marks one's own read, and leaves everybody else's", async () => {
    const [m, other] = [await mentor(), await mentor()];
    await notify(m.id, "One");
    await notify(other.id, "Theirs");
    expect(wordsOf(await callTool(m, "mark_all_notifications_read"))).toBe("Marked 1 notification read.");
    expect(wordsOf(await callTool(m, "mark_all_notifications_read"))).toBe("There was nothing unread.");
    expect(await prisma.notification.count({ where: { userId: other.id, read: false } })).toBe(1);
  });
});

describe("uploads", () => {
  const link = async (user: Awaited<ReturnType<typeof mentor>>, purpose = "result_photo", label = "Offer letter") =>
    (await callTool(user, "create_upload_link", { purpose, label })).structuredContent as { upload_id: string; url: string };
  const statusOf = async (user: Awaited<ReturnType<typeof mentor>>, upload_id: string) =>
    (await callTool(user, "get_upload_status", { upload_id })).structuredContent?.status;

  it("goes from waiting to ready to used, and is used once", async () => {
    const m = await mentor();
    const { upload_id, url } = await link(m);
    expect(url).toMatch(new RegExp(`/connect/upload/${upload_id}$`));
    expect(await statusOf(m, upload_id)).toBe("waiting");
    expect((await withUpload(m.id, upload_id, "result_photo", async () => done("Never"))).isError).toBe(true);

    expect(await keepUpload(m.id, upload_id, png())).toEqual({ ok: true });
    expect(await statusOf(m, upload_id)).toBe("ready");

    let got: File | undefined;
    const result = await withUpload(m.id, upload_id, "result_photo", async (file) => {
      got = file;
      return done("Saved.");
    });
    expect(result.isError).toBeUndefined();
    expect(got?.type).toBe("image/png");
    expect(new Uint8Array(await got!.arrayBuffer())).toEqual(PNG);
    expect(await statusOf(m, upload_id)).toBe("used");
    expect((await prisma.mcpUpload.findUniqueOrThrow({ where: { id: upload_id } })).bytes).toBeNull();
    expect((await withUpload(m.id, upload_id, "result_photo", async () => done("Twice"))).isError).toBe(true);
    expect((await keepUpload(m.id, upload_id, png())).ok).toBe(false);
  });

  it("gives the file back when the tool that took it refused or crashed", async () => {
    const m = await mentor();
    const { upload_id } = await link(m);
    await keepUpload(m.id, upload_id, png());
    await withUpload(m.id, upload_id, "result_photo", async () => refused("The card is full."));
    expect(await statusOf(m, upload_id)).toBe("ready");
    await expect(
      withUpload(m.id, upload_id, "result_photo", async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(await statusOf(m, upload_id)).toBe("ready");
  });

  it("is spent by one of two calls at the same moment", async () => {
    const m = await mentor();
    const { upload_id } = await link(m);
    await keepUpload(m.id, upload_id, png());
    const work = vi.fn(async () => done("Saved."));
    await Promise.all([1, 2].map(() => withUpload(m.id, upload_id, "result_photo", work)));
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("is one person's: to anybody else it is a link that does not exist", async () => {
    const [m, other] = [await mentor(), await mentor()];
    const { upload_id } = await link(m);
    const theirs = wordsOf(await callTool(other, "get_upload_status", { upload_id }));
    expect(theirs).toBe(wordsOf(await callTool(other, "get_upload_status", { upload_id: "no-such-upload" })));
    expect((await keepUpload(other.id, upload_id, png())).ok).toBe(false);
    await keepUpload(m.id, upload_id, png());
    expect((await withUpload(other.id, upload_id, "result_photo", async () => done("Taken"))).isError).toBe(true);
  });

  it("refuses the wrong purpose, a file that is not a picture, one too large, and a link that ran out", async () => {
    const m = await mentor();
    const { upload_id } = await link(m, "profile_picture");
    expect(await keepUpload(m.id, upload_id, new Blob(["<svg/>"], { type: "image/png" }))).toMatchObject({ ok: false });
    expect(await keepUpload(m.id, upload_id, new Blob([PNG, new Uint8Array(400 * 1024)]))).toMatchObject({ ok: false });
    await keepUpload(m.id, upload_id, png());
    expect((await withUpload(m.id, upload_id, "result_photo", async () => done("No"))).isError).toBe(true);
    const later = new Date(Date.now() + 31 * 60 * 1000);
    expect((await withUpload(m.id, upload_id, "profile_picture", async () => done("No"), later)).isError).toBe(true);
  });

  it("gives a new link for the same words once the last one has its picture or was used", async () => {
    const m = await mentor();
    const first = await link(m);
    expect((await link(m)).upload_id).toBe(first.upload_id);
    await keepUpload(m.id, first.upload_id, png());
    const second = await link(m);
    expect(second.upload_id).not.toBe(first.upload_id);
    await keepUpload(m.id, second.upload_id, png());
    await withUpload(m.id, second.upload_id, "result_photo", async () => done("Saved."));
    const third = await link(m);
    expect([first.upload_id, second.upload_id]).not.toContain(third.upload_id);
    expect(await statusOf(m, third.upload_id)).toBe("waiting");
    // The first is still there to be used: asking again took nothing away.
    expect(await statusOf(m, first.upload_id)).toBe("ready");
  });

  it("makes a second link for a second picture, and not for the same request sent twice", async () => {
    const m = await mentor();
    const [a, b] = [await link(m, "result_photo", "Front"), await link(m, "result_photo", "Back")];
    expect(a.upload_id).not.toBe(b.upload_id);
    await callTool(m, "create_upload_link", { purpose: "result_photo", label: "Front" });
    expect(await prisma.mcpUpload.count({ where: { userId: m.id } })).toBe(2);
  });
});

const userOf = (s: { userId: string }) => prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
const offered = async (user: Parameters<typeof contextOf>[0], name: string) =>
  TOOLS.find((tool) => tool.name === name)!.available(await contextOf(user));

describe("signing up", () => {
  it("takes a student with no program through name, handle, program and level", async () => {
    const p = await program("Research");
    const l = await level({ programId: p.id, name: "Emerging" });
    const user = await prisma.user.create({ data: { email: "new@test.invalid", role: "STUDENT" } });
    const setup = (await callTool(user, "get_me")).structuredContent!.setup as { needs: string[]; programs: { id: string }[] };
    expect(setup.needs).toEqual(["name", "telegram", "program_id"]);
    expect(setup.programs.map((row) => row.id)).toContain(p.id);

    const result = await callTool(user, "complete_onboarding", { name: "Test Person", telegram: "@test_person", program_id: p.id, level_id: l.id });
    expect(wordsOf(result)).toContain("Registered.");
    const profile = await prisma.studentProfile.findUniqueOrThrow({ where: { userId: user.id }, include: { enrollments: true } });
    expect(profile).toMatchObject({ telegramUsername: "test_person", enrollments: [{ programId: p.id, levelId: l.id }] });
  });

  it("asks a mentor for a name, refuses one word, and is gone once it is given", async () => {
    const m = await prisma.user.create({ data: { email: "m@test.invalid", role: "MENTOR" } });
    expect((await callTool(m, "complete_onboarding", { name: "Test" })).isError).toBe(true);
    expect((await callTool(m, "complete_onboarding", { name: "Test Person" })).isError).toBeUndefined();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.id } })).name).toBe("Test Person");
    expect(await offered(m, "complete_onboarding")).toBe(false);
    expect((await callTool(m, "get_me")).structuredContent).not.toHaveProperty("setup");
  });
});

describe("get_my_account", () => {
  it("shows a mentor their links and a student their handle, and neither the other's", async () => {
    const p = await program("Research");
    const m = await mentor();
    const pair = await pairing({ mentorId: m.id, programId: p.id });
    const s = await student({ programId: p.id });
    const mine = (await callTool(m, "get_my_account")).structuredContent!;
    expect(mine).toMatchObject({ booking_links: [{ pairing_id: pair.id, url: null }], weekly_summary: true });
    expect(mine).not.toHaveProperty("telegram");
    const theirs = (await callTool(await userOf(s), "get_my_account")).structuredContent!;
    expect(theirs).toMatchObject({ telegram: null });
    expect(theirs).not.toHaveProperty("booking_links");
    expect(theirs).not.toHaveProperty("google");
  });
});

describe("one's own profile", () => {
  it("changes a name and a handle, in the website's words when it won't", async () => {
    const user = await userOf(await student());
    expect(wordsOf(await callTool(user, "set_my_name", { name: "Single" }))).toContain("full name");
    expect(wordsOf(await callTool(user, "set_my_name", { name: "Test Renamed" }))).toBe("Name saved.");
    expect((await callTool(user, "set_my_telegram", { telegram: "ab" })).isError).toBe(true);
    expect((await callTool(user, "set_my_telegram", { telegram: "@renamed_1" })).isError).toBeUndefined();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { studentProfile: true } })).toMatchObject({
      name: "Test Renamed",
      studentProfile: { telegramUsername: "renamed_1" },
    });
    expect(await offered(await mentor(), "set_my_telegram")).toBe(false);
  });

  it("puts a picture on, shows it to anybody signed in, and takes it off", async () => {
    const [m, other] = [await mentor(), await userOf(await student())];
    const none = wordsOf(await callTool(other, "get_avatar", { user_id: m.id }));
    expect(wordsOf(await callTool(other, "get_avatar", { user_id: "nobody" }))).toBe(none);

    const { upload_id } = (await callTool(m, "create_upload_link", { purpose: "profile_picture", label: "Your picture" })).structuredContent as { upload_id: string };
    await keepUpload(m.id, upload_id, new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" }));
    // Another person's link is not theirs to use.
    expect((await callTool(other, "set_my_avatar", { upload_id })).isError).toBe(true);
    expect((await callTool(m, "set_my_avatar", { upload_id })).isError).toBeUndefined();
    expect((await callTool(other, "get_avatar", { user_id: m.id })).content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect((await callTool(m, "get_my_account")).structuredContent!.has_picture).toBe(true);

    expect((await callTool(m, "remove_my_avatar")).isError).toBeUndefined();
    expect(await prisma.avatarImage.count()).toBe(0);
  });

  it("switches sides for whoever has two, and for nobody else", async () => {
    const both = await prisma.user.create({ data: { email: "both@test.invalid", name: "Test Both", role: "ADMIN", isMentor: true } });
    expect((await callTool(both, "switch_side", { side: "student" })).isError).toBe(true);
    expect((await callTool(both, "switch_side", { side: "mentor" })).isError).toBeUndefined();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: both.id } })).profile).toBe("mentor");
    expect(await offered(await mentor(), "switch_side")).toBe(false);
  });
});

describe("set_notification_settings", () => {
  const taskRow = (userId: string) => prisma.notificationPreference.findUnique({ where: { userId_category: { userId, category: "TASKS" } } });

  it("changes what it is told and keeps every other switch", async () => {
    const m = await mentor();
    await callTool(m, "set_notification_settings", { category: "TASKS", email: false });
    expect(await taskRow(m.id)).toMatchObject({ inApp: true, email: false });
    await callTool(m, "set_notification_settings", { category: "TASKS", in_app: false, phone_push: false });
    expect(await taskRow(m.id)).toMatchObject({ inApp: false, email: false });
    expect(await prisma.pushPreference.findMany()).toMatchObject([{ userId: m.id, category: "TASKS", on: false }]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.id } })).weeklyDigest).toBe(true);

    await callTool(m, "set_notification_settings", { weekly_summary: false, category: "TASKS", phone_push: true });
    expect(await prisma.pushPreference.count()).toBe(0);
    const now = (await callTool(m, "get_my_account")).structuredContent!;
    expect(now.weekly_summary).toBe(false);
    expect(now.notifications).toContainEqual(expect.objectContaining({ category: "TASKS", in_app: false, email: false, phone_push: true }));
  });

  it("refuses an email nobody sends, before saving the rest", async () => {
    const m = await mentor();
    const silent = ((await callTool(m, "get_my_account")).structuredContent!.notifications as { category: string; email: boolean | null }[]).find(
      (row) => row.email === null
    )!;
    const result = await callTool(m, "set_notification_settings", { weekly_summary: false, category: silent.category, email: true });
    expect(wordsOf(result)).toMatch(/^email: Freshlog sends no emails/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.id } })).weeklyDigest).toBe(true);
    for (const args of [{}, { category: "TASKS" }, { in_app: false }]) {
      expect((await callTool(m, "set_notification_settings", args)).isError).toBe(true);
    }
  });
});

describe("switches sent at once", () => {
  it("keeps both, though the action saves a pair", async () => {
    const m = await mentor();
    await Promise.all([
      callTool(m, "set_notification_settings", { category: "TASKS", email: false }),
      callTool(m, "set_notification_settings", { category: "TASKS", in_app: false }),
    ]);
    expect(await prisma.notificationPreference.findFirstOrThrow({ where: { userId: m.id } })).toMatchObject({ inApp: false, email: false });
  });
});

describe("set_my_booking_link", () => {
  it("is one's own pairing's, and another mentor's reads as none at all", async () => {
    const p = await program();
    const [m, other] = [await mentor(), await mentor()];
    const [mine, theirs] = [await pairing({ mentorId: m.id, programId: p.id }), await pairing({ mentorId: other.id, programId: p.id })];
    const url = "https://calendly.com/test-mentor";
    expect((await callTool(m, "set_my_booking_link", { pairing_id: mine.id, url: "http://calendly.com/x" })).isError).toBe(true);
    expect((await callTool(m, "set_my_booking_link", { pairing_id: mine.id, url })).isError).toBeUndefined();
    const notYours = wordsOf(await callTool(m, "set_my_booking_link", { pairing_id: theirs.id, url }));
    expect(wordsOf(await callTool(m, "set_my_booking_link", { pairing_id: "none", url }))).toBe(notYours);
    expect(await prisma.mentorAssignment.findMany({ where: { calendlyUrl: { not: null } } })).toMatchObject([{ id: mine.id, calendlyUrl: url }]);
  });
});

describe("Google", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const configure = () => {
    vi.stubEnv("GOOGLE_CONNECT_CLIENT_ID", "client");
    vi.stubEnv("GOOGLE_CONNECT_CLIENT_SECRET", "secret");
    vi.stubEnv("GOOGLE_TOKEN_KEY", randomBytes(32).toString("base64"));
  };
  const connect = (user: { id: string; email: string }, failedAt: Date | null = null) =>
    prisma.googleConnection.create({
      data: { userId: user.id, googleEmail: user.email, refreshToken: sealToken("kept-secret"), scope: "calendar", failedAt, lastError: "raw words" },
    });

  it("is a mentor's alone, and only where it is set up", async () => {
    const m = await mentor();
    expect(await offered(m, "disconnect_google")).toBe(false);
    configure();
    expect(await offered(m, "disconnect_google")).toBe(true);
    expect(await offered(await admin(), "disconnect_google")).toBe(false);
    expect((await callTool(m, "get_my_account")).structuredContent!.google).toMatchObject({
      status: "not_connected",
      connect_url: expect.stringMatching(/\/settings#google$/),
    });
    expect((await callTool(m, "disconnect_google")).isError).toBe(true);
  });

  it("disconnects one's own, gives the access up, and never shows the token or Google's error", async () => {
    configure();
    const google = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", google);
    const [m, other] = [await mentor(), await mentor()];
    await connect(m);
    await connect(other, new Date());

    const shown = JSON.stringify([await callTool(m, "get_my_account"), await callTool(other, "get_my_account")]);
    expect(shown).toContain("needs_reconnecting");
    expect(shown).not.toMatch(/refreshToken|raw words|kept-secret/);

    expect((await callTool(m, "disconnect_google")).isError).toBeUndefined();
    expect(google).toHaveBeenCalledTimes(1);
    expect((await callTool(other, "disconnect_google")).isError).toBe(true);
    expect((await prisma.googleConnection.findMany()).map((row) => row.userId)).toEqual([other.id]);
  });
});

describe("deleting one's account", () => {
  it("only asks, tells the platform admins once, and can be taken back", async () => {
    const boss = await platformAdmin();
    const m = await mentor();
    const again = async () => prisma.user.findUniqueOrThrow({ where: { id: m.id } });
    expect(wordsOf(await callTool(m, "request_account_deletion"))).toContain("within 30 days");
    const { deletionRequestedAt } = await again();
    expect(deletionRequestedAt).not.toBeNull();

    forgetAnswers();
    expect(wordsOf(await callTool(m, "request_account_deletion", {}))).toContain("already asked");
    expect((await again()).deletionRequestedAt).toEqual(deletionRequestedAt);
    expect(await prisma.notification.count({ where: { userId: boss.id } })).toBe(1);

    expect(wordsOf(await callTool(m, "cancel_account_deletion"))).toBe("Your account will not be deleted.");
    expect((await again()).deletionRequestedAt).toBeNull();
    expect(wordsOf(await callTool(m, "cancel_account_deletion"))).toContain("Nothing changed");
  });
});

describe("mark_notification_read", () => {
  it("is one's own, and somebody else's reads as none at all", async () => {
    const [m, other] = [await mentor(), await mentor()];
    const [mine, theirs] = [await notify(m.id, "One"), await notify(other.id, "Theirs")];
    expect(wordsOf(await callTool(m, "mark_notification_read", { notification_id: mine.id }))).toBe("Marked read.");
    const refusal = wordsOf(await callTool(m, "mark_notification_read", { notification_id: theirs.id }));
    expect(wordsOf(await callTool(m, "mark_notification_read", { notification_id: "none" }))).toBe(refusal);
    expect(await prisma.notification.findMany({ where: { read: true } })).toMatchObject([{ id: mine.id }]);
  });
});
