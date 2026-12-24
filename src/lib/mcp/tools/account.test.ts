import { beforeEach, describe, expect, it, vi } from "vitest";

import { keepUpload, withUpload } from "@/lib/mcp/uploads";
import { done, refused } from "@/lib/mcp/define";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import { mentor, program, student } from "@/test/db";
import { callTool, wordsOf } from "@/test/mcp";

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
