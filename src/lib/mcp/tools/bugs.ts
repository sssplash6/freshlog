import * as z from "zod";

import { reportBug, setBugStatus } from "@/lib/actions/bugs";
import { bugsFor, triageFor } from "@/lib/api/v1/bug-view";
import { bugReportFor, bugScreenshotFor, fixedBugs } from "@/lib/bug-queries";
import {
  BUG_DESCRIPTION_MAX,
  BUG_KIND_LABELS,
  BUG_KINDS,
  BUG_REPORTS_PER_HOUR,
  BUG_RESOLUTION_MAX,
  BUG_SOURCE,
  BUG_STATUS,
  BUG_STATUS_LABELS,
  BUG_STATUSES,
  BUG_TITLE_MAX,
  isBugKind,
  isBugStatus,
  isClosingStatus,
  resolutionPrefill,
  sanitizePagePath,
  type BugKind,
  type BugStatus,
} from "@/lib/bugs";
import {
  actionRedirect,
  data,
  day,
  defineTool,
  done,
  formOf,
  fromActionState,
  id,
  image,
  MAX_IMAGE_BYTES,
  NOT_FOUND,
  pageOf,
  paging,
  refused,
  siteUrl,
  type AnyTool,
  type ToolResult,
} from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { withUpload } from "@/lib/mcp/uploads";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";

/** Bug reports: sending one, following one's own, and the platform admins' triage. */

const bugUrl = (bugId: string) => siteUrl(`/bugs/${bugId}`);

const listBugReports = defineTool({
  name: "list_bug_reports",
  title: "List bug reports",
  description:
    "Either the signed-in person's own bug reports and where each stands, or the latest 100 fixes for everybody: one line each, never who reported it or in what words. Latest first.",
  group: "bugs",
  kind: "read",
  input: z
    .object({
      list: z.enum(["mine", "fixed"]).default("mine").describe("mine: their own reports. fixed: what was fixed for everybody."),
      ...paging(50, 20),
    })
    .strict(),
  available: () => true,
  run: async ({ user }, { list, ...page }) => {
    if (list === "fixed") {
      const { items, total, next_offset } = pageOf(await fixedBugs(), page);
      return data({
        fixes: items.map((bug) => ({
          fix: bug.resolution,
          fixed_on: bug.resolvedAt && programToday(bug.resolvedAt),
          in_changelog_of: bug.changelogDate,
        })),
        total,
        next_offset,
      });
    }
    const { items, total, next_offset } = pageOf((await bugsFor(user)).mine, page);
    return data({
      reports: items.map((bug) => ({
        bug_id: bug.id,
        title: bug.title,
        status: bug.status,
        status_label: bug.statusLabel,
        open: bug.open,
        sent_on: bug.sentOn,
        url: bugUrl(bug.id),
      })),
      total,
      next_offset,
    });
  },
});

const getBugReport = defineTool({
  name: "get_bug_report",
  title: "Read a bug report",
  description:
    "One bug report: what was written, the page it is about, its status, and the team's answer once it is Done or Won't do. For the person who sent it and for platform admins, who also see who sent it. include_screenshot adds the picture, when has_screenshot is true.",
  group: "bugs",
  kind: "read",
  input: z
    .object({
      bug_id: id("The report, from list_bug_reports or list_bug_triage."),
      include_screenshot: z.boolean().default(false).describe("true sends the screenshot too."),
    })
    .strict(),
  available: () => true,
  run: async ({ user }, { bug_id, include_screenshot }) => {
    const report = await bugReportFor(user, bug_id);
    if (!report || !isBugStatus(report.status)) return refused(NOT_FOUND, "bug_id");
    const answer = data({
      bug_id: report.id,
      title: report.title,
      kind: isBugKind(report.kind) ? report.kind : "BUG",
      status: report.status,
      status_label: BUG_STATUS_LABELS[report.status],
      sent_on: programToday(report.createdAt),
      description: report.description,
      page: report.pagePath,
      drawn_on: report.diagnostics,
      // A reopened report keeps its old line, which is no longer the answer.
      answer: isClosingStatus(report.status) ? report.resolution : null,
      has_screenshot: report.hasImage,
      ...(user.platformAdmin
        ? {
            sent_by: report.reporterName,
            from_telegram_group: report.source === BUG_SOURCE.TELEGRAM,
            original_words: report.originalText,
            in_changelog_of: report.changelogDate,
          }
        : {}),
      url: bugUrl(report.id),
    });
    if (!include_screenshot || !report.hasImage) return answer;
    const shot = await bugScreenshotFor(user, bug_id);
    if (!shot) return answer;
    // Too large to send would lose the words along with it. The report's own page shows both.
    const picture: ToolResult["content"] =
      shot.bytes.byteLength > MAX_IMAGE_BYTES
        ? [{ type: "text", text: "The screenshot is too large to send here. It is on the report's page, at url." }]
        : image(shot.bytes, shot.mimeType).content;
    return { ...answer, content: [...answer.content, ...picture] };
  },
});

const reportABug = defineTool({
  name: "report_bug",
  title: "Report a bug",
  description: `Sends a bug report about Freshlog in the signed-in person's name and tells the platform admins, the only others who can read it. It can't be edited or taken back. At most ${BUG_REPORTS_PER_HOUR} an hour.`,
  group: "bugs",
  // Nobody can edit it or take it back.
  kind: "destructive",
  openWorld: true,
  input: z
    .object({
      title: z.string().trim().min(1).max(BUG_TITLE_MAX).describe("What went wrong, in a few words."),
      description: z
        .string()
        .trim()
        .min(1)
        .max(BUG_DESCRIPTION_MAX)
        .describe("What they did, what they expected, and what happened instead."),
      page: z.string().trim().max(300).optional().describe('The page it happened on, as a path: "/students". Leave out when unknown.'),
      upload_id: id("A screenshot, from create_upload_link with purpose bug_screenshot. Leave out for none.").optional(),
    })
    .strict(),
  available: () => true,
  run: async ({ user }, { title, description, page, upload_id }) => {
    // The action drops a page it can't use without a word.
    if (page && !sanitizePagePath(page)) return refused('Write the page as a path on Freshlog, like "/students".', "page");
    const send = (screenshot?: File) =>
      actionRedirect(() => reportBug(null, formOf({ title, description, from: page, screenshot })), {
        to: "/bugs/",
        worked: (bugId) => done("Reported. Thank you.", { bug_id: bugId, url: bugUrl(bugId!) }),
      });
    return upload_id ? withUpload(user.id, upload_id, "bug_screenshot", send) : send();
  },
});

const listBugTriage = defineTool({
  name: "list_bug_triage",
  title: "List reports to triage",
  description:
    "Every bug report and feature request, from the app and the team's Telegram group, with who sent it, latest first. Platform admins only. open is New, In progress and In review; finished is the 30 last marked Done or Won't do.",
  group: "bugs",
  kind: "read",
  input: z
    .object({
      list: z.enum(["open", "finished"]).default("open").describe("Which half of the board."),
      kind: z.enum(BUG_KINDS as [BugKind, ...BugKind[]]).optional().describe("Only bugs, or only feature requests. Leave out for both."),
      ...paging(50, 25),
    })
    .strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async ({ user }, { list, kind, ...page }) => {
    const board = await triageFor(user, kind ?? "all");
    if (!board) return refused("Only platform admins can triage reports.");
    const { items, total, next_offset } = pageOf(board[list], page);
    return data({
      reports: items.map((bug) => ({
        bug_id: bug.id,
        title: bug.title,
        kind: bug.kind,
        status: bug.status,
        status_label: bug.statusLabel,
        sent_by: bug.reporter,
        from_telegram_group: bug.fromTelegram,
        sent_on: bug.sentOn,
        finished_on: bug.resolvedOn,
        url: bugUrl(bug.id),
      })),
      total,
      next_offset,
    });
  },
});

const triageBug = defineTool({
  name: "set_bug_status",
  title: "Triage a bug report",
  description:
    "Moves a bug report along, or corrects its kind or its words. Platform admins only. FIXED (Done) needs a fix line that every Freshlog user reads, so no names in it; a report from the Telegram group is also answered there with it. CLOSED (Won't do) needs a note only the reporter reads. The reporter is notified of either. What is left out stays.",
  group: "bugs",
  kind: "write",
  openWorld: true,
  input: z
    .object({
      bug_id: id("The report, from list_bug_triage."),
      status: z
        .enum(BUG_STATUSES as [BugStatus, ...BugStatus[]])
        .optional()
        .describe(`${BUG_STATUSES.map((status) => `${status}: ${BUG_STATUS_LABELS[status]}`).join(", ")}. Leave out to keep it.`),
      answer: z
        .string()
        .trim()
        .min(1)
        .max(BUG_RESOLUTION_MAX)
        .optional()
        .describe("The public fix line for FIXED, or the private note for CLOSED. Required when moving to either."),
      changelog_date: day("FIXED only: the changelog day it shipped in, today when left out.").optional(),
      kind: z
        .enum(BUG_KINDS as [BugKind, ...BugKind[]])
        .optional()
        .describe(`${BUG_KINDS.map((kind) => `${kind}: ${BUG_KIND_LABELS[kind]}`).join(", ")}. Leave out to keep it.`),
    })
    .strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async ({ user, facts }, { bug_id, status, answer, changelog_date, kind }) => {
    // Its reporter may read a report, and the read below would answer them.
    const report = facts.platformAdmin ? await bugReportFor(user, bug_id) : null;
    if (!report || !isBugStatus(report.status)) return refused(NOT_FOUND, "bug_id");
    if ([status, answer, changelog_date, kind].every((given) => given === undefined)) return refused("Say what to change.");
    const next = status ?? report.status;
    if (answer && !isClosingStatus(next)) return refused("An answer goes with FIXED or CLOSED. A report still open has none.", "answer");
    if (changelog_date && next !== BUG_STATUS.FIXED) return refused("Only a FIXED report has a changelog day.", "changelog_date");
    const saved = await setBugStatus(
      null,
      formOf({
        id: bug_id,
        status: next,
        kind,
        // As the form opens: the words it has, unless they were written for
        // the other status. A note to one reporter must not become a line for everybody.
        resolution: answer ?? resolutionPrefill(next, report.status, report.resolution),
        changelogDate: changelog_date ?? report.changelogDate,
      })
    );
    // Its own names for two of the fields are not this tool's.
    if (saved && !saved.ok) {
      return fromActionState({ ...saved, field: { resolution: "answer", changelogDate: "changelog_date" }[saved.field ?? ""] });
    }
    const now = await prisma.bugReport.findUnique({
      where: { id: bug_id },
      select: { status: true, kind: true, resolution: true, changelogDate: true, reporterId: true },
    });
    if (!now || !isBugStatus(now.status)) return fromActionState(saved);
    const moved = now.status !== report.status;
    const wasPublic = report.status === BUG_STATUS.FIXED;
    const isPublic = now.status === BUG_STATUS.FIXED;
    return withLines(fromActionState(saved), [
      ...whatChanged([
        ["Status", BUG_STATUS_LABELS[report.status], BUG_STATUS_LABELS[now.status]],
        ["Kind", report.kind, now.kind],
        [isPublic ? "Public fix line" : "Answer", report.resolution, now.resolution],
        ["Changelog day", report.changelogDate, now.changelogDate],
      ]),
      ...(isPublic && moved ? ["Every Freshlog user can read the fix line now."] : []),
      ...(wasPublic && moved ? ["Its fix line is off the public list."] : []),
      ...(moved && isClosingStatus(now.status)
        ? [now.reporterId === null ? "It has no reporter on Freshlog to tell." : now.reporterId === user.id ? "Nobody was told: you sent it." : "The reporter was told."]
        : ["Nobody was told."]),
    ]);
  },
});

export const bugs: AnyTool[] = [listBugReports, getBugReport, reportABug, listBugTriage, triageBug];
