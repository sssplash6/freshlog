import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { canActAsMentor, ROLES, USER_STATUS } from "@/lib/constants";
import { appUrl } from "@/lib/email/send";
import type { SearchParams } from "@/lib/filters";
import {
  partnerFeedbackWhere,
  partnerSummary,
  readPartnerFilters,
} from "@/lib/partner-feedback-queries";
import { prisma } from "@/lib/prisma";

/*
 * What the partner pages read, moved unchanged from src/app/partners and
 * src/components/partner-feedback-view.tsx. Nothing here asks who is reading:
 * the caller gates, as those pages do (a platform admin, or for the feedback
 * the school's own staff).
 */

/**
 * Two queries whatever the count: the partners with their list and feedback
 * counts, and every partner's average in one grouped read. A partner whose
 * form is off is listed too — an admin has to reach it to switch it back on.
 */
export async function partnersData() {
  const [partners, averages] = await Promise.all([
    prisma.feedbackPartner.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        slug: true,
        name: true,
        active: true,
        _count: { select: { students: true, feedback: true } },
      },
    }),
    prisma.partnerFeedback.groupBy({
      by: ["partnerId"],
      _avg: { rating: true },
    }),
  ]);
  const average = new Map(averages.map((a) => [a.partnerId, a._avg.rating]));
  return { partners, average };
}

/**
 * One partner's feedback, newest first, with its summary and the two
 * pickers.
 *
 * The summary and the list read through one `where`; the pickers do not. The
 * mentor picker is every mentor with feedback here or ticked now, and the
 * session picker every session number anybody rated.
 */
export async function partnerFeedbackData(
  partnerId: string,
  query: SearchParams,
  { skip, take }: { skip: number; take: number },
  now: Date
) {
  const filters = readPartnerFilters(query, now);
  const where = partnerFeedbackWhere(partnerId, filters);

  const [summary, rows, mentors, sessions] = await Promise.all([
    partnerSummary(partnerId, filters, now),
    prisma.partnerFeedback.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take,
      select: {
        id: true,
        kind: true,
        studentEmail: true,
        sessionNumber: true,
        name: true,
        rating: true,
        comment: true,
        createdAt: true,
        mentorId: true,
      },
    }),
    prisma.user.findMany({
      where: {
        OR: [
          { partnerFeedback: { some: { partnerId } } },
          { partnerMentorships: { some: { partnerId } } },
        ],
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true, email: true },
    }),
    prisma.partnerFeedback.groupBy({
      by: ["sessionNumber"],
      where: { partnerId, sessionNumber: { not: null } },
      orderBy: { sessionNumber: "asc" },
    }),
  ]);
  return { summary, rows, mentors, sessions };
}

/**
 * Everything a partner's form needs before it is handed out: its name and
 * on/off, its links, the students' emails, the school staff who may read the
 * feedback, and the mentors to rate. Null when there is no such partner.
 *
 * The links are absolute because they are pasted into a Telegram group, where
 * a path means nothing.
 */
export async function partnerSettingsData(which: Prisma.FeedbackPartnerWhereUniqueInput) {
  const partner = await prisma.feedbackPartner.findUnique({
    where: which,
    select: {
      id: true,
      slug: true,
      name: true,
      active: true,
      students: { orderBy: { email: "asc" }, select: { id: true, email: true } },
      staff: { orderBy: { email: "asc" }, select: { id: true, email: true } },
      mentors: { select: { mentorId: true } },
    },
  });
  if (!partner) return null;

  const ticked = new Set(partner.mentors.map((m) => m.mentorId));

  // Only active users who may act as a mentor: what is listed is what a save
  // keeps. The role read is wider than `canActAsMentor` so the flag check stays
  // in one place, the filter below.
  const candidates = await prisma.user.findMany({
    where: {
      status: USER_STATUS.ACTIVE,
      role: { in: [ROLES.MENTOR, ROLES.ADMIN, ROLES.STUDENT] },
    },
    orderBy: [{ name: "asc" }, { email: "asc" }],
    select: { id: true, name: true, email: true, role: true, isMentor: true },
  });
  const mentors = candidates
    .filter(canActAsMentor)
    .map((u) => ({
      id: u.id,
      // Trimmed the way the public dropdown trims it, so "no name" here means
      // exactly what it means there.
      name: u.name?.trim() || null,
      email: u.email,
      ticked: ticked.has(u.id),
    }));

  const base = `${appUrl()}/f/${partner.slug}`;
  const links = [
    { label: "Start page", hint: "Students pick a mentor or a session.", url: base },
    { label: "Rate a mentor", hint: "Straight to the mentor form.", url: `${base}/mentor` },
    { label: "Rate a session", hint: "Straight to the session form.", url: `${base}/session` },
    {
      label: "Staff view",
      hint: `For ${partner.name} staff on the staff list: every rating, read-only.`,
      url: `${base}/staff`,
    },
  ];
  return { partner, ticked, mentors, links };
}
