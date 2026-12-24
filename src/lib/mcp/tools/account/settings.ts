import * as z from "zod";

import { ACCOUNT_DELETION_DAYS, requestDeletion, withdrawDeletion } from "@/lib/account-deletion";
import { setNotificationPreference, setWeeklyDigest } from "@/lib/actions/email-prefs";
import { disconnectGoogle } from "@/lib/actions/google";
import { completeMentorProfile, setBookingLink } from "@/lib/actions/mentors";
import { removeOwnAvatar, setOwnAvatar, setOwnTelegram, setProfile, updateOwnName } from "@/lib/actions/profile";
import { NAME_MAX } from "@/lib/actions/shared";
import { completeOnboarding, completeStudentProfile } from "@/lib/actions/students";
import { accountFor } from "@/lib/api/v1/account";
import { sideForm } from "@/lib/api/v1/account-forms";
import { onboardingFor } from "@/lib/api/v1/onboarding";
import { onboardingForm } from "@/lib/api/v1/onboarding-forms";
import { EMAIL_BY_DEFAULT, EMAIL_SENT, NOTIFICATION_CATEGORY, NOTIFICATION_CATEGORY_LABELS, type NotificationCategory } from "@/lib/constants";
import { googleConfigured } from "@/lib/google";
import { googleConnectionFor } from "@/lib/google-connection";
import { actionRedirect, data, defineTool, done, formOf, fromActionState, id, NOT_FOUND, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { withUpload } from "@/lib/mcp/uploads";
import { withLines } from "@/lib/mcp/tools/changes";
import { prisma } from "@/lib/prisma";
import { canSwitchProfile } from "@/lib/profile";
import { setPushPreference } from "@/lib/push-preference";

/** What Settings holds: the signed-in person's own profile, links, notices and account. */

const everyone = () => true;

/** Google's consent is given in a browser, so this is the furthest a tool can go. */
const connectGoogleUrl = () => siteUrl("/settings#google");

const getMyAccount = defineTool({
  name: "get_my_account",
  title: "My settings",
  description:
    "The signed-in person's own settings: Telegram handle (students), booking links by pairing (mentors), Google Calendar and Meet connection (mentors), the weekly summary email, and each notification category's switches: in the app, by email and on the phone. Also whether What's new has something unread, and how many of their bug reports are open.",
  group: "account",
  kind: "read",
  input: z.object({}).strict(),
  available: everyone,
  run: async ({ user }) => {
    const [mine, { offered, connection }] = await Promise.all([accountFor(user), googleConnectionFor(user)]);
    return data({
      name: mine.name,
      email: mine.email,
      has_picture: mine.avatarPath !== null,
      ...(mine.telegram ? { telegram: mine.telegram.handle } : {}),
      ...(mine.bookingLinks
        ? { booking_links: mine.bookingLinks.map((link) => ({ pairing_id: link.assignment, program: link.label, url: link.url })) }
        : {}),
      ...(offered
        ? {
            google: {
              status: !connection ? "not_connected" : connection.failedAt ? "needs_reconnecting" : "connected",
              email: connection?.googleEmail ?? null,
              last_checked: connection?.lastSyncAt ?? null,
              // Only when there is something to do there.
              ...(!connection || connection.failedAt ? { connect_url: connectGoogleUrl() } : {}),
            },
          }
        : {}),
      weekly_summary: mine.weeklyDigest,
      notifications: mine.notices.map((notice) => ({
        category: notice.category,
        label: notice.label,
        about: notice.hint,
        in_app: notice.inApp,
        // Null where Freshlog sends no email at all: Settings has no switch there either.
        email: notice.emailSent ? notice.email : null,
        phone_push: notice.push,
      })),
      unread_whats_new: mine.whatsNew,
      open_bug_reports: mine.openBugs,
      settings_url: siteUrl("/settings"),
    });
  },
});

const completeSignUp = defineTool({
  name: "complete_onboarding",
  title: "Finish signing up",
  description:
    "Fills in what the signed-in person still has to give before their home opens; get_me says what, in setup. A mentor gives a name, a student a name and a Telegram handle. A student with no program yet also picks one, with its level or cohort where it has them: that program's staff are then told to approve them.",
  group: "account",
  kind: "write",
  openWorld: true,
  input: z
    .object({
      name: z.string().trim().min(1).max(NAME_MAX).describe("Their full name, first and last."),
      telegram: z.string().trim().max(40).optional().describe("A student's Telegram username, with or without @."),
      program_id: id("The program they study in, from get_me's setup. Only when it asks for one.").optional(),
      level_id: id("Its level, where the program has levels.").optional(),
      cohort_id: id("Its cohort, where the program or the level has cohorts.").optional(),
    })
    .strict(),
  // Nothing to offer once it is done, which for nearly everybody is always.
  available: async ({ user }) => (await onboardingFor(user)).step !== null,
  run: async ({ user }, { name, telegram, program_id, level_id, cohort_id }) => {
    const { step } = await onboardingFor(user);
    if (!step) return refused("There is nothing left to fill in.");
    const form = onboardingForm(step, { name, telegram, program: program_id, level: level_id, cohort: cohort_id });
    if (!(form instanceof FormData)) return refused(form.error, form.field);
    const worked = () => done("Saved. Your Freshlog home is open now.", { url: siteUrl("/") });
    switch (step) {
      case "register":
        return actionRedirect(() => completeOnboarding(null, form), {
          to: "/student",
          worked: () => done("Registered. The program's staff were told.", { url: siteUrl("/") }),
        });
      case "details":
        return actionRedirect(() => completeStudentProfile(null, form), { to: "/student", worked });
      case "mentor-name":
        return actionRedirect(() => completeMentorProfile(null, form), { to: "/mentor", worked });
    }
  },
});

const setMyName = defineTool({
  name: "set_my_name",
  title: "Change my name",
  description: "Changes the signed-in person's own name, everywhere Freshlog shows it. Nobody is told.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z.object({ name: z.string().trim().min(1).max(NAME_MAX).describe("The full name, first and last, not one word.") }).strict(),
  available: everyone,
  run: async (_ctx, { name }) => fromActionState(await updateOwnName(null, formOf({ name }))),
});

const setMyTelegram = defineTool({
  name: "set_my_telegram",
  title: "Change my Telegram",
  description: "Changes the signed-in student's own Telegram username, which is how their mentors write to them. It can't be left empty. Nobody is told.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z
    .object({ telegram: z.string().trim().min(1).max(40).describe("5 to 32 letters, digits or underscores, with or without @.") })
    .strict(),
  available: ({ facts }) => facts.isStudent,
  run: async (_ctx, { telegram }) => fromActionState(await setOwnTelegram(null, formOf({ telegramUsername: telegram }))),
});

const setMyAvatar = defineTool({
  name: "set_my_avatar",
  title: "Change my picture",
  description:
    "Puts a new profile picture on the signed-in person's own account, from a create_upload_link link (purpose profile_picture). Everybody signed in to Freshlog can see it. The old one is not kept. Nobody is told.",
  group: "account",
  kind: "write",
  input: z.object({ upload_id: id("From create_upload_link, once get_upload_status says ready.") }).strict(),
  available: everyone,
  run: ({ user }, { upload_id }) =>
    withUpload(user.id, upload_id, "profile_picture", async (file) => fromActionState(await setOwnAvatar(formOf({ avatar: file })))),
});

const removeMyAvatar = defineTool({
  name: "remove_my_avatar",
  title: "Remove my picture",
  description: "Deletes the signed-in person's own profile picture for good; their initials show in its place. Nobody is told.",
  group: "account",
  kind: "destructive",
  input: z.object({}).strict(),
  available: everyone,
  run: async () => fromActionState(await removeOwnAvatar()),
});

const switchSide = defineTool({
  name: "switch_side",
  title: "Switch side",
  description:
    "For somebody with two sides on Freshlog: chooses which one the website and the phone app show them, right away and wherever they have it open. It changes nothing they may see or do, and the tools here work on both sides whichever is chosen.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z.object({ side: z.enum(["admin", "mentor", "student"]).describe("One of the person's roles in get_me.") }).strict(),
  available: ({ user }) => canSwitchProfile(user),
  run: async ({ user }, { side }) => {
    const form = sideForm(user, { side });
    if (!(form instanceof FormData)) return refused(form.error, form.field);
    await setProfile(form);
    return done(`Freshlog now shows the ${side} side.`);
  },
});

const CATEGORIES = Object.values(NOTIFICATION_CATEGORY) as [NotificationCategory, ...NotificationCategory[]];
const EMAILED = CATEGORIES.filter((category) => EMAIL_SENT[category]);

const setNotificationSettings = defineTool({
  name: "set_notification_settings",
  title: "Change my notification settings",
  description:
    "Turns the signed-in person's own notifications on or off: the Monday summary email with weekly_summary, and one category's switches with category and any of in_app, email and phone_push. A category off in_app also leaves their list and unread count. Whatever is left out stays as it is.",
  group: "account",
  keywords: "emails off unsubscribe mute",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      weekly_summary: z.boolean().optional().describe("The Monday summary email: true on, false off."),
      category: z.enum(CATEGORIES).optional().describe("The category in_app, email and phone_push are about."),
      in_app: z.boolean().optional().describe("Whether it shows in the category's notifications on Freshlog."),
      email: z.boolean().optional().describe(`Whether it is emailed too. Only ${EMAILED.join(" and ")} is ever emailed.`),
      phone_push: z.boolean().optional().describe("Whether the Freshlog phone app pushes it."),
    })
    .strict(),
  available: everyone,
  run: async ({ user }, { weekly_summary, category, in_app, email, phone_push }) => {
    const switches = [in_app, email, phone_push].some((value) => value !== undefined);
    if (switches && !category) return refused("Say which category these switches are for.", "category");
    if (category && !switches) return refused("Say what to turn on or off: in_app, email or phone_push.", "category");
    if (!switches && weekly_summary === undefined) return refused("Say what to change.");
    // Before anything is saved, so a refusal means nothing was.
    if (category && email !== undefined && !EMAIL_SENT[category]) {
      return refused(`Freshlog sends no emails about ${NOTIFICATION_CATEGORY_LABELS[category]}, so there is nothing to turn on or off.`, "email");
    }

    if (weekly_summary !== undefined) await setWeeklyDigest(formOf({ weeklyDigest: weekly_summary }));
    if (category && (in_app !== undefined || email !== undefined)) {
      // The action saves both switches, and reads a missing one as off.
      const now = await prisma.notificationPreference.findUnique({
        where: { userId_category: { userId: user.id, category } },
        select: { inApp: true, email: true },
      });
      await setNotificationPreference(
        formOf({
          category,
          inApp: in_app ?? now?.inApp ?? true,
          email: email ?? now?.email ?? EMAIL_BY_DEFAULT[category],
        })
      );
    }
    if (category && phone_push !== undefined) await setPushPreference(user.id, category, phone_push);
    return done("Saved.", { weekly_summary, category, in_app, email, phone_push });
  },
});

const setMyBookingLink = defineTool({
  name: "set_my_booking_link",
  title: "Set my booking link",
  description:
    "Sets the calendar address students book the signed-in mentor at, for one of the mentor's own pairings. Students there see it at once. It can be replaced and not cleared. Nobody is told.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      pairing_id: id("Which pairing, from booking_links in get_my_account."),
      url: z.string().trim().min(1).max(2000).describe("The address, starting with https://."),
    })
    .strict(),
  available: ({ facts }) => facts.isMentor,
  run: async ({ user }, { pairing_id, url }) => {
    // The action has its own words for another mentor's pairing. Here it reads as none.
    const mine = await prisma.mentorAssignment.findFirst({ where: { id: pairing_id, mentorId: user.id }, select: { id: true, calendlyUrl: true } });
    if (!mine) return refused(NOT_FOUND, "pairing_id");
    return withLines(
      fromActionState(await setBookingLink(null, formOf({ assignmentId: pairing_id, calendlyUrl: url }))),
      mine.calendlyUrl ? [`Before: ${mine.calendlyUrl}`] : []
    );
  },
});

const disconnectMyGoogle = defineTool({
  name: "disconnect_google",
  title: "Disconnect Google",
  description:
    "Disconnects the signed-in mentor's own Google Calendar and Meet: Freshlog forgets the connection, gives up its access at Google, and no longer logs their Meet calls. Calls already waiting to be confirmed stay. Connecting again takes a browser.",
  group: "account",
  kind: "destructive",
  openWorld: true,
  input: z.object({}).strict(),
  available: ({ facts }) => facts.isMentor && googleConfigured(),
  run: async ({ user }) => {
    const { connection } = await googleConnectionFor(user);
    if (!connection) return refused(`Google isn't connected. To connect it, open ${connectGoogleUrl()}`);
    // Settings offers only Reconnect here: Google has already ended the access.
    if (connection.failedAt) return refused(`Google already stopped accepting this connection. To connect it again, open ${connectGoogleUrl()}`);
    await disconnectGoogle();
    return done("Disconnected. Freshlog no longer reads your Google Calendar or Meet.", { connect_url: connectGoogleUrl() });
  },
});

const requestAccountDeletion = defineTool({
  name: "request_account_deletion",
  title: "Ask for my account to be deleted",
  description: `Asks for the signed-in person's own Freshlog account to be deleted. Every platform admin is told at once, and one of them deletes the account by hand within ${ACCOUNT_DELETION_DAYS} days: the person can then no longer sign in, and their data can't be brought back. Nothing is deleted before that, and cancel_account_deletion takes it back until then.`,
  group: "account",
  kind: "destructive",
  openWorld: true,
  input: z.object({}).strict(),
  available: everyone,
  run: async ({ user }) => {
    const before = user.deletionRequestedAt;
    const requestedAt = await requestDeletion(user);
    return done(
      before
        ? `You had already asked, and nobody was told again. The account is deleted within ${ACCOUNT_DELETION_DAYS} days of that.`
        : `Your account will be deleted within ${ACCOUNT_DELETION_DAYS} days.`,
      { requested_at: requestedAt }
    );
  },
});

const cancelAccountDeletion = defineTool({
  name: "cancel_account_deletion",
  title: "Keep my account after all",
  description:
    "Takes back the signed-in person's own request to have their account deleted. The platform admins, who were told of the request, are not told of this: if it is close to the day, the person should tell one.",
  group: "account",
  kind: "write",
  idempotent: true,
  input: z.object({}).strict(),
  available: everyone,
  run: async ({ user }) => {
    if (!user.deletionRequestedAt) return done("You hadn't asked for your account to be deleted. Nothing changed.");
    await withdrawDeletion(user);
    return done("Your account will not be deleted.");
  },
});

export const settings: AnyTool[] = [
  getMyAccount,
  completeSignUp,
  setMyName,
  setMyTelegram,
  setMyAvatar,
  removeMyAvatar,
  switchSide,
  setNotificationSettings,
  setMyBookingLink,
  disconnectMyGoogle,
  requestAccountDeletion,
  cancelAccountDeletion,
];
