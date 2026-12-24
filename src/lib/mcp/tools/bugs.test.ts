import { beforeEach, describe, expect, it, vi } from "vitest";

import { BUG_REPORTS_PER_HOUR, BUG_STATUS } from "@/lib/bugs";
import { MAX_IMAGE_BYTES } from "@/lib/mcp/define";
import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { TOOLS } from "@/lib/mcp/tools";
import { keepUpload } from "@/lib/mcp/uploads";
import { prisma } from "@/lib/prisma";
import { admin, bugReport, mentor, platformAdmin, PNG_BYTES } from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

const WORDS = { title: "The total is wrong", description: "I logged 4h and it says 3h." };
const FIXED = { status: BUG_STATUS.FIXED, resolution: "Totals add up again", resolvedAt: new Date(), changelogDate: "2026-10-01" };

describe("reading reports", () => {
  it("lists one's own, and of everybody's only the fix line", async () => {
    const [m, other] = [await mentor(), await mentor("Another Person")];
    const mine = await bugReport({ reporterId: m.id, title: "Mine" });
    await bugReport({ reporterId: other.id, title: "Their words", description: "Their description", ...FIXED });
    await bugReport({ reporterId: other.id, title: "Closed words", status: BUG_STATUS.CLOSED, resolution: "Private note", resolvedAt: new Date() });

    expect((await callTool(m, "list_bug_reports")).structuredContent).toMatchObject({ total: 1, reports: [{ bug_id: mine.id, open: true }] });
    const fixed = await callTool(m, "list_bug_reports", { list: "fixed" });
    expect(fixed.structuredContent).toMatchObject({ total: 1, fixes: [{ fix: "Totals add up again", in_changelog_of: "2026-10-01" }] });
    expect(wordsOf(fixed)).not.toMatch(/Their|Another|Closed|Private/);
  });

  it("opens to its reporter and a platform admin, and to everybody else as if it weren't there", async () => {
    const [m, other, staff, boss] = [await mentor("Test Reporter"), await mentor(), await admin(), await platformAdmin()];
    const report = await bugReport({ reporterId: m.id, image: true, originalText: "raw words" });
    const args = { bug_id: report.id, include_screenshot: true };

    const own = await callTool(m, "get_bug_report", args);
    expect(own.content.at(-1)).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(own.structuredContent).toMatchObject({ has_screenshot: true, answer: null });
    expect(own.structuredContent).not.toHaveProperty("original_words");
    expect((await callTool(m, "get_bug_report", { bug_id: report.id })).content).toHaveLength(1);
    expect((await callTool(boss, "get_bug_report", args)).structuredContent).toMatchObject({ sent_by: "Test Reporter", original_words: "raw words" });

    const none = wordsOf(await callTool(other, "get_bug_report", { bug_id: "none" }));
    for (const reader of [other, staff]) expect(wordsOf(await callTool(reader, "get_bug_report", args))).toBe(none);
  });

  it("keeps the words when the screenshot is too large to send", async () => {
    const m = await mentor();
    const report = await bugReport({ reporterId: m.id, image: true });
    await prisma.bugReportImage.update({ where: { reportId: report.id }, data: { bytes: new Uint8Array(MAX_IMAGE_BYTES + 1) } });
    const result = await callTool(m, "get_bug_report", { bug_id: report.id, include_screenshot: true });
    expect(result.isError).toBeUndefined();
    expect(wordsOf(result)).toContain("too large to send");
    expect(wordsOf(result)).toContain(report.description);
  });
});

describe("report_bug", () => {
  it("files it in one's own name with its page and screenshot, and tells the platform admins", async () => {
    const [m, boss] = [await mentor(), await platformAdmin()];
    const { upload_id } = (await callTool(m, "create_upload_link", { purpose: "bug_screenshot", label: "The screenshot" })).structuredContent as { upload_id: string };
    await keepUpload(m.id, upload_id, new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" }));

    const result = await callTool(m, "report_bug", { ...WORDS, page: "/students", upload_id });
    const { bug_id } = result.structuredContent as { bug_id: string };
    expect(await prisma.bugReport.findUniqueOrThrow({ where: { id: bug_id }, include: { image: true } })).toMatchObject({
      ...WORDS,
      reporterId: m.id,
      pagePath: "/students",
      image: { mimeType: "image/png" },
    });
    expect(await prisma.notification.count({ where: { userId: boss.id } })).toBe(1);
  });

  it("refuses a page that isn't one of ours, and the one over the hour's limit", async () => {
    const m = await mentor();
    expect(wordsOf(await callTool(m, "report_bug", { ...WORDS, page: "https://example.com" }))).toMatch(/^page: /);
    for (let n = 0; n < BUG_REPORTS_PER_HOUR; n++) await bugReport({ reporterId: m.id });
    expect((await callTool(m, "report_bug", WORDS)).isError).toBe(true);
    expect(await prisma.bugReport.count()).toBe(BUG_REPORTS_PER_HOUR);
  });
});

describe("triage", () => {
  it("is offered to platform admins only", async () => {
    for (const name of ["list_bug_triage", "set_bug_status"]) {
      const tool = TOOLS.find((t) => t.name === name)!;
      expect(await tool.available(await contextOf(await admin()))).toBe(false);
      expect(await tool.available(await contextOf(await platformAdmin()))).toBe(true);
    }
  });

  it("won't let a reporter triage their own report", async () => {
    const m = await mentor();
    const report = await bugReport({ reporterId: m.id });
    expect((await callTool(m, "set_bug_status", { bug_id: report.id, status: "FIXED", answer: "Done" })).isError).toBe(true);
    expect((await prisma.bugReport.findUniqueOrThrow({ where: { id: report.id } })).status).toBe("PENDING");
  });

  it("lists open and finished, by kind", async () => {
    const boss = await platformAdmin();
    await bugReport({ title: "A bug" });
    await bugReport({ title: "A wish", kind: "FEATURE" });
    await bugReport({ title: "An old one", ...FIXED });
    const titles = async (args: object) =>
      ((await callTool(boss, "list_bug_triage", args)).structuredContent!.reports as { title: string }[]).map((row) => row.title).sort();
    expect(await titles({})).toEqual(["A bug", "A wish"]);
    expect(await titles({ kind: "FEATURE" })).toEqual(["A wish"]);
    expect(await titles({ list: "finished" })).toEqual(["An old one"]);
  });

  it("asks for the public line, then tells the reporter once", async () => {
    const [boss, m] = [await platformAdmin(), await mentor()];
    const report = await bugReport({ reporterId: m.id });
    expect(wordsOf(await callTool(boss, "set_bug_status", { bug_id: report.id, status: "FIXED" }))).toMatch(/^answer: /);
    const fixed = wordsOf(await callTool(boss, "set_bug_status", { bug_id: report.id, status: "FIXED", answer: "Totals add up again" }));
    expect(fixed).toMatch(/Status: \S.* before, Done now\./);
    expect(fixed).toMatch(/Changelog day: nothing before, \d{4}-\d{2}-\d{2} now\./);
    expect(fixed).toMatch(/Every Freshlog user can read[\s\S]*The reporter was told\./);
    const reworded = wordsOf(await callTool(boss, "set_bug_status", { bug_id: report.id, answer: "Totals add up" }));
    expect(reworded).toContain("Public fix line: Totals add up again before, Totals add up now.\nNobody was told.");
    expect(wordsOf(await callTool(boss, "set_bug_status", { bug_id: report.id, status: "PENDING" }))).toContain("off the public list");
    expect(await prisma.notification.count({ where: { userId: m.id } })).toBe(1);
  });

  it("keeps the line and its changelog day when only the kind changes", async () => {
    const boss = await platformAdmin();
    const report = await bugReport({ ...FIXED });
    await callTool(boss, "set_bug_status", { bug_id: report.id, kind: "FEATURE" });
    expect(await prisma.bugReport.findUniqueOrThrow({ where: { id: report.id } })).toMatchObject({ kind: "FEATURE", ...FIXED });
  });

  it("never publishes the note one reporter was written", async () => {
    const boss = await platformAdmin();
    const report = await bugReport({ status: BUG_STATUS.CLOSED, resolution: "Private note", resolvedAt: new Date() });
    expect((await callTool(boss, "set_bug_status", { bug_id: report.id, status: "FIXED" })).isError).toBe(true);
    expect((await callTool(boss, "set_bug_status", { bug_id: report.id })).isError).toBe(true);
    expect((await callTool(boss, "set_bug_status", { bug_id: report.id, changelog_date: "2026-10-01" })).isError).toBe(true);
    expect((await prisma.bugReport.findUniqueOrThrow({ where: { id: report.id } })).status).toBe("CLOSED");
  });
});
