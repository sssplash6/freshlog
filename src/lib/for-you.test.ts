import { beforeEach, describe, expect, it } from "vitest";

import { closeSignupNotices, countsForYou, FOR_YOU_DAYS, forYouWhere, IN_YOUR_NAME } from "@/lib/for-you";
import { prisma } from "@/lib/prisma";
import { bellHref, summarizeUnread, unreadLabel } from "@/lib/unread";

const NOW = new Date("2026-12-28T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

let userId: string;

beforeEach(async () => {
  const user = await prisma.user.create({
    data: { email: `for-you-${Math.random()}@example.com`, name: "Reader", role: "ADMIN" },
  });
  userId = user.id;
});

const notice = (type: string, href: string | null, message = "x", createdAt = daysAgo(1)) =>
  prisma.notification.create({
    data: { userId, type, category: "SESSIONS", href, message, createdAt },
  });

const counted = async () =>
  (
    await prisma.notification.findMany({
      where: { userId, read: false, ...forYouWhere(NOW) },
      select: { message: true },
      orderBy: { message: "asc" },
    })
  ).map((n) => n.message);

describe("what the bell counts for staff", () => {
  it("leaves out what happened to other people's sessions", async () => {
    for (const t of ["SESSION_LOGGED", "SESSION_EDITED", "SESSION_VOIDED", "SESSION_DELETED"])
      await notice(t, "/students/abc", t);
    expect(await counted()).toEqual([]);
  });

  it("keeps what happened to the reader's own sessions", async () => {
    await notice("SESSION_EDITED", "/student", "corrected your session");
    await notice("SESSION_VOIDED", "/student", "voided your session");
    await notice("SESSION_LOGGED", "/sessions?edit=1#session-1", "logged from your Meet call");
    await notice("SESSION_LOGGED", "/students/abc", `A logged 1h with B${IN_YOUR_NAME} Correct it.`);
    expect(await counted()).toHaveLength(4);
  });

  it("keeps every other kind of notice, also one without a link", async () => {
    await notice("SESSION_ANSWERED", "/students/abc", "disputes");
    await notice("STUDENT_SIGNUP", "/students/abc", "signed up");
    await notice("TASK_SET", null, "task");
    expect(await counted()).toEqual(["disputes", "signed up", "task"]);
  });

  it("reads a sign-up's notice for everyone once it is decided, and no other", async () => {
    await notice("STUDENT_SIGNUP", "/students/abc", "A signed up");
    await notice("STUDENT_SIGNUP", "/students/def", "B signed up");
    await closeSignupNotices(prisma, "abc");
    expect(await counted()).toEqual(["B signed up"]);
  });

  it("lets go of what is older than two weeks", async () => {
    await notice("TASK_SET", null, "old", daysAgo(FOR_YOU_DAYS + 1));
    await notice("TASK_SET", null, "recent", daysAgo(FOR_YOU_DAYS - 1));
    expect(await counted()).toEqual(["recent"]);
  });

  it("is for staff; a student's bell counts everything", () => {
    expect(countsForYou({ role: "ADMIN" })).toBe(true);
    expect(countsForYou({ role: "MENTOR" })).toBe(true);
    expect(countsForYou({ role: "STUDENT" })).toBe(false);
  });
});

describe("the bell's words and its link", () => {
  const rows = [{ category: "TASKS", count: 2 }];
  it("says for you and opens those notices", () => {
    const unread = summarizeUnread(rows, true);
    expect(unreadLabel(unread)).toBe("Notifications: 2 new for you");
    expect(bellHref(unread)).toBe("/notifications?for=you");
    expect(bellHref(unread, "TASKS")).toBe("/notifications?for=you&category=TASKS");
    expect(unreadLabel(summarizeUnread([], true))).toBe("Notifications: nothing new for you");
  });
  it("stays as it was for a student", () => {
    const unread = summarizeUnread(rows);
    expect(unreadLabel(unread)).toBe("Notifications: 2 unread");
    expect(bellHref(unread)).toBe("/notifications");
  });
});
