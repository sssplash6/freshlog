import { NOTIFICATION_TYPES } from "@/lib/constants";
import { notificationHref } from "@/lib/notify";
import type { Prisma, User } from "@/generated/prisma/client";

/**
 * Which notices the bell counts for somebody on the staff.
 *
 * Every session anybody logs tells everyone who runs that program, about 1,000
 * notices a week in all, so on 28 December every admin stood at 99+ (the owner
 * at 5,797) and four in five of those were sessions. A number that never goes
 * down says nothing: the new task and the student who disputes an hour were in
 * there too, and nobody saw them.
 *
 * So for staff the number is what is FOR them, and recent. The session log is
 * still told, listed and unread on `/notifications`; it is just not counted. A
 * student's bell counts everything, because every session there is their own.
 */

/** Older than this, a notice has been overtaken by the pages it is about. */
export const FOR_YOU_DAYS = 14;

/** What happened to a session: news, unless the session is the reader's own. */
const SESSION_NEWS: string[] = [
  NOTIFICATION_TYPES.SESSION_LOGGED,
  NOTIFICATION_TYPES.SESSION_EDITED,
  NOTIFICATION_TYPES.SESSION_VOIDED,
  NOTIFICATION_TYPES.SESSION_DELETED,
];

/** Told to a mentor when somebody else logs a session for them. */
export const IN_YOUR_NAME = " in your name.";

/** Whether this person's bell leaves the session log out. */
export function countsForYou(user: Pick<User, "role">): boolean {
  return user.role !== "STUDENT";
}

export function forYouWhere(now: Date): Prisma.NotificationWhereInput {
  return {
    createdAt: { gte: new Date(now.getTime() - FOR_YOU_DAYS * 86_400_000) },
    OR: [
      { type: { notIn: SESSION_NEWS } },
      // Staff are sent to the student. The two people a session belongs to are
      // sent home, and a mentor whose Meet call was logged to that session.
      { NOT: { href: { startsWith: notificationHref.adminStudent("") } } },
      { message: { contains: IN_YOUR_NAME } },
    ],
  };
}

/**
 * A sign-up somebody approved or turned away needs nobody any more, so its
 * notice is read for everyone who was told, not only for the one who acted.
 */
export async function closeSignupNotices(
  db: Pick<Prisma.TransactionClient, "notification">,
  studentProfileId: string
): Promise<void> {
  await db.notification.updateMany({
    where: {
      type: NOTIFICATION_TYPES.STUDENT_SIGNUP,
      href: notificationHref.adminStudent(studentProfileId),
      read: false,
    },
    data: { read: true, readAt: new Date() },
  });
}
