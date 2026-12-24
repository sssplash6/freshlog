import * as z from "zod";

import { markAllNotificationsRead } from "@/lib/actions/notifications";
import { inboxPage, markRead, unreadOf } from "@/lib/api/v1/inbox";
import { meFor } from "@/lib/api/v1/me";
import { onboardingFor } from "@/lib/api/v1/onboarding";
import { avatarImageOf } from "@/lib/avatar-image";
import { NOTIFICATION_CATEGORY } from "@/lib/constants";
import { data, defineTool, done, id, image, NOT_FOUND, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { settings } from "@/lib/mcp/tools/account/settings";
import { UPLOAD_PURPOSE_NAMES } from "@/lib/mcp/upload-purposes";
import { createUpload, uploadFor, uploadPath, UPLOAD_TTL_MINUTES } from "@/lib/mcp/uploads";

/** The signed-in person themself: who they are, their notifications, and files on their way to a tool. */

const everyone = () => true;

const CATEGORIES = Object.values(NOTIFICATION_CATEGORY) as [string, ...string[]];

const getMe = defineTool({
  name: "get_me",
  title: "Who am I",
  description:
    "The signed-in person's own account: name, email, status, their sides of Freshlog (student, mentor, admin), whether they run the whole platform, their level as staff, unread notifications, and in setup what they still have to give, which complete_onboarding takes. student_profile_id is the id other tools take for a student; id is the account's own.",
  group: "account",
  kind: "read",
  input: z.object({}).strict(),
  available: everyone,
  run: async ({ user }) => {
    const [me, setup] = await Promise.all([meFor(user), onboardingFor(user)]);
    return data({
      id: me.id,
      student_profile_id: me.studentProfileId,
      name: me.name,
      email: me.email,
      status: me.status,
      roles: me.roles,
      current_side: me.side,
      platform_admin: me.platformAdmin,
      staff_level: me.staffLevel,
      teaches_classes: me.classes,
      unread_notifications: me.unread,
      still_to_set_up: me.onboarding,
      ...(setup.step
        ? {
            setup: {
              needs: setup.step === "mentor-name" ? ["name"] : setup.step === "details" ? ["name", "telegram"] : ["name", "telegram", "program_id"],
              name_now: setup.name || null,
              ...(setup.step === "register"
                ? { programs: setup.programs.map(({ id, name, levels, cohorts }) => ({ id, name, levels, cohorts })) }
                : {}),
            },
          }
        : {}),
      deletion_requested_at: me.deletionRequestedAt,
    });
  },
});

const listNotifications = defineTool({
  name: "list_notifications",
  title: "List notifications",
  description:
    "The signed-in person's own notifications, latest first, with how many are unread in all and by category. Categories they turned off in Settings are left out. Reading them here does not mark them read. For more, ask again with the next_cursor of the last answer.",
  group: "account",
  kind: "read",
  input: z
    .object({
      category: z.enum(CATEGORIES).optional().describe("Only this category. Leave out for all of them."),
      limit: z.number().int().min(1).max(100).default(25).describe("How many to return, 1 to 100."),
      cursor: z.string().max(300).optional().describe("The next_cursor of the answer before, to read on from it."),
    })
    .strict(),
  available: everyone,
  run: async ({ user }, { category, limit, cursor }) => {
    const page = await inboxPage(user.id, { category, limit: String(limit), cursor });
    if ("refused" in page) return refused(page.refused, page.field);
    return data({
      notifications: page.items.map((item) => ({
        id: item.id,
        title: item.title,
        message: item.message,
        category: item.category,
        read: item.read,
        at: item.at,
        from: item.actor,
        url: item.href ? siteUrl(item.href) : null,
      })),
      next_cursor: page.nextCursor,
      unread: page.unread,
      unread_by_category: page.unreadBy.map(({ category: name, count }) => ({ category: name, count })),
    });
  },
});

const markAllRead = defineTool({
  name: "mark_all_notifications_read",
  title: "Mark all notifications read",
  description:
    "Marks every notification of the signed-in person read, on the website and the phone too. It can't be undone: afterwards nothing says which ones were new. Nobody else is told.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z.object({}).strict(),
  available: everyone,
  run: async ({ user }) => {
    const { unread } = await unreadOf(user.id);
    await markAllNotificationsRead();
    return done(
      unread === 0
        ? "There was nothing unread."
        : `Marked ${unread} ${unread === 1 ? "notification" : "notifications"} read.`
    );
  },
});

const markOneRead = defineTool({
  name: "mark_notification_read",
  title: "Mark one notification read",
  description: "Marks one notification of the signed-in person read, on the website and the phone too. It can't be marked unread again. Nobody else is told.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z.object({ notification_id: id("The notification, from list_notifications.") }).strict(),
  available: everyone,
  run: async ({ user }, { notification_id }) =>
    (await markRead(user.id, notification_id)) ? done("Marked read.") : refused(NOT_FOUND, "notification_id"),
});

const getAvatar = defineTool({
  name: "get_avatar",
  title: "See somebody's picture",
  description: "The profile picture of one person on Freshlog, as an image. Everybody signed in may see anybody's.",
  group: "account",
  kind: "read",
  input: z.object({ user_id: id("Whose: a user_id or a mentor_id, not a student_id. The id in get_me is the person's own.") }).strict(),
  available: everyone,
  run: async (_ctx, { user_id }) => {
    const picture = await avatarImageOf(user_id);
    return picture ? image(picture.bytes, picture.mimeType) : refused("There's no picture to see for that id.", "user_id");
  },
});

const createUploadLink = defineTool({
  name: "create_upload_link",
  title: "Make an upload link",
  description: `Makes a page on Freshlog where the signed-in person can drop one picture, for a tool that needs one: this connector can't be sent files directly. Give the person the url and ask them to open it, signed in to Freshlog, and drop the picture. Then pass upload_id to the tool that uses it; get_upload_status says whether the picture is there yet. The link is theirs alone, works for ${UPLOAD_TTL_MINUTES} minutes and holds one picture for one use. Asking again with the same purpose and label before anything is dropped gives the same link. By itself it changes nothing on any record.`,
  group: "account",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      purpose: z.enum(UPLOAD_PURPOSE_NAMES).describe("What the picture is for. The tool that uses it takes only its own purpose."),
      label: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .describe('What to drop, as the person will read it on the page: "The offer letter". Use a different label for each picture.'),
    })
    .strict(),
  available: everyone,
  run: async ({ user }, { purpose, label }) => {
    const { upload, isNew } = await createUpload(user.id, { purpose, label });
    const same = isNew ? "" : " It is the link from before, where nothing has been dropped yet: for another picture, ask with a different label.";
    return done(`Open this link and drop the picture. It works for ${UPLOAD_TTL_MINUTES} minutes.${same}`, {
      upload_id: upload.id,
      url: siteUrl(uploadPath(upload.id)),
      purpose,
      label,
      expires_at: upload.expiresAt,
    });
  },
});

const getUploadStatus = defineTool({
  name: "get_upload_status",
  title: "Check an upload",
  description:
    "Whether the picture has been dropped at a link from create_upload_link. status is waiting (nothing dropped yet), ready (pass upload_id to the tool that uses it) or used (a tool has taken it; make a new link for another).",
  group: "account",
  kind: "read",
  input: z.object({ upload_id: id("The upload_id create_upload_link returned.") }).strict(),
  available: everyone,
  run: async ({ user }, { upload_id }) => {
    const upload = await uploadFor(user.id, upload_id);
    if (!upload) return refused("There's no such upload, or its link has expired. Make a new one with create_upload_link.", "upload_id");
    return data({
      upload_id: upload.id,
      status: upload.state,
      purpose: upload.purpose,
      label: upload.label,
      type: upload.mimeType,
      size_bytes: upload.size,
      expires_at: upload.expiresAt,
      url: siteUrl(uploadPath(upload.id)),
    });
  },
});

export const account: AnyTool[] = [
  getMe,
  listNotifications,
  markAllRead,
  createUploadLink,
  getUploadStatus,
  markOneRead,
  getAvatar,
  ...settings,
];
