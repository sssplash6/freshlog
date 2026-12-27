import * as z from "zod";

import {
  addPartnerEmails,
  addPartnerStaffEmails,
  createPartner,
  removePartnerEmail,
  removePartnerStaffEmail,
  setPartnerMentors,
  updatePartner,
} from "@/lib/actions/partners";
import type { ToolContext } from "@/lib/mcp/context";
import {
  actionRedirect,
  data,
  day,
  defineTool,
  done,
  formOf,
  fromActionState,
  id,
  NOT_FOUND,
  pageOf,
  paging,
  refused,
  siteUrl,
  type AnyTool,
} from "@/lib/mcp/define";
import { whatChanged } from "@/lib/mcp/tools/changes";
import { prisma } from "@/lib/prisma";
import { partnerFeedbackData, partnersData, partnerSettingsData } from "@/lib/screens/partners";

/** Partner schools: the feedback their students leave on our mentors and sessions, and the setup of the form. */

const platformAdminsOnly = ({ facts }: ToolContext) => facts.platformAdmin;

const partnerId = id("The partner, from list_partners.");

const partnerUrl = (slug: string) => siteUrl(`/partners/${slug}`);

/** The partner, for a platform admin only: the gate of /partners. Anybody else gets the answer an unknown id gets. */
async function partnerFor({ facts }: ToolContext, given: string) {
  if (!facts.platformAdmin) return null;
  return prisma.feedbackPartner.findUnique({
    where: { id: given },
    select: { id: true, slug: true, name: true, active: true },
  });
}

/** One decimal, as the pages show it. */
const average = (value: number | null) => (value === null ? null : Number(value.toFixed(1)));

const listPartners = defineTool({
  name: "list_partners",
  title: "List partner schools",
  description:
    "The partner schools whose students rate our mentors and sessions by link: whether each one's form is open, how many student emails are on its list, how many ratings it has and their average out of 5. Platform admins only.",
  group: "partners",
  kind: "read",
  input: z.object({ ...paging(100, 50) }).strict(),
  available: platformAdminsOnly,
  run: async ({ facts }, page) => {
    if (!facts.platformAdmin) return refused(NOT_FOUND);
    const all = await partnersData();
    const { items, total, next_offset } = pageOf(all.partners, page);
    return data({
      partners: items.map((p) => ({
        partner_id: p.id,
        name: p.name,
        slug: p.slug,
        form_open: p.active,
        student_emails: p._count.students,
        ratings: p._count.feedback,
        average_rating: average(all.average.get(p.id) ?? null),
        url: partnerUrl(p.slug),
      })),
      total,
      next_offset,
    });
  },
});

const getPartnerFeedback = defineTool({
  name: "get_partner_feedback",
  title: "Read a partner's feedback",
  description:
    "What one partner school's students wrote about our mentors and sessions, latest first, with the student's email, the rating out of 5, and averages overall, by mentor (lowest first) and by session. The filters narrow the averages too. Platform admins only.",
  group: "partners",
  kind: "read",
  input: z
    .object({
      partner_id: partnerId,
      about: z.enum(["MENTOR", "SESSION"]).optional().describe("Only ratings of mentors, or only of sessions."),
      mentor_id: id("Only ratings of this mentor, by user id: from by_mentor here, or list set to mentors in get_partner_settings.").optional(),
      session_number: z.number().int().min(1).max(999).optional().describe("Only ratings of the session with this number."),
      rating: z.number().int().min(1).max(5).optional().describe("Only ratings of exactly this many stars."),
      from: day("Only from this day on.").optional(),
      to: day("Only up to this day, the day included.").optional(),
      search: z.string().trim().max(100).optional().describe("Part of a student's email or name."),
      ...paging(25, 20),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, about, mentor_id, session_number, rating, from, to, search, limit, offset }) => {
    const partner = await partnerFor(ctx, partner_id);
    if (!partner) return refused(NOT_FOUND, "partner_id");
    // The page's own filters, spelled as its address spells them.
    const query = Object.fromEntries(
      Object.entries({ kind: about, mentor: mentor_id, session: session_number, rating, from, to, q: search })
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => [name, String(value)])
    );
    const { summary, rows, mentors } = await partnerFeedbackData(partner.id, query, { skip: offset, take: limit }, new Date());
    const nameOf = new Map(mentors.map((m) => [m.id, m.name?.trim() || m.email]));
    return data({
      partner: { partner_id: partner.id, name: partner.name, form_open: partner.active, url: partnerUrl(partner.slug) },
      total: summary.total,
      average_rating: average(summary.average),
      in_the_last_7_days: summary.lastWeek,
      by_mentor: summary.byMentor.map((m) => ({
        mentor_id: m.mentorId,
        name: nameOf.get(m.mentorId) ?? m.name,
        ratings: m.count,
        average_rating: average(m.average),
      })),
      by_session: summary.bySession.map((s) => ({
        session_number: s.sessionNumber,
        ratings: s.count,
        average_rating: average(s.average),
      })),
      feedback: rows.map((f) => ({
        at: f.createdAt,
        about: f.kind,
        mentor: f.mentorId ? { mentor_id: f.mentorId, name: nameOf.get(f.mentorId) ?? null } : null,
        session_number: f.sessionNumber,
        student_name: f.name,
        student_email: f.studentEmail,
        rating: f.rating,
        comment: f.comment,
      })),
      next_offset: rows.length > 0 && offset + rows.length < summary.total ? offset + rows.length : null,
    });
  },
});

const getPartnerSettings = defineTool({
  name: "get_partner_settings",
  title: "See a partner's setup",
  description:
    "How one partner school's feedback form is set up: its name, whether it is open, the links to hand out, and one of its lists a page at a time: students (emails that may rate), staff (the school's own people, who may read every rating) or mentors (everybody who could be rated, and whether they are on the form). Platform admins only.",
  group: "partners",
  kind: "read",
  input: z
    .object({
      partner_id: partnerId,
      list: z.enum(["students", "staff", "mentors"]).default("mentors").describe("Which list to send."),
      search: z.string().trim().max(100).optional().describe("Part of an email or a name, to find somebody in that list."),
      ...paging(200, 100),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, list, search, limit, offset }) => {
    const settings = ctx.facts.platformAdmin ? await partnerSettingsData({ id: partner_id }) : null;
    if (!settings) return refused(NOT_FOUND, "partner_id");
    const { partner, mentors, links } = settings;
    const wanted = search?.toLowerCase();
    const has = (...words: (string | null)[]) => !wanted || words.some((word) => word?.toLowerCase().includes(wanted));
    const rows =
      list === "mentors"
        ? mentors
            .filter((m) => has(m.name, m.email))
            // A mentor with no name is left off the public form, ticked or not.
            .map((m) => ({ mentor_id: m.id, name: m.name, email: m.email, on_the_form: m.ticked, shown_to_students: m.ticked && m.name !== null }))
        : partner[list].filter((e) => has(e.email)).map((e) => ({ email_id: e.id, email: e.email }));
    const { items, total, next_offset } = pageOf<object>(rows, { limit, offset });
    return data({
      partner_id: partner.id,
      name: partner.name,
      form_open: partner.active,
      links: links.map((l) => ({ for: l.label, what: l.hint, url: l.url })),
      counts: {
        students: partner.students.length,
        staff: partner.staff.length,
        mentors_on_the_form: mentors.filter((m) => m.ticked).length,
      },
      list,
      [list]: items,
      total,
      next_offset,
      url: siteUrl(`/partners/${partner.slug}/settings`),
    });
  },
});

const createPartnerTool = defineTool({
  name: "create_partner",
  title: "Add a partner school",
  description:
    "Adds a partner school and its feedback form, open from the start. Its address, /f/ and the slug, can't be changed later, and a partner can't be deleted, only its form closed. Nobody can use it until add_partner_students and set_partner_mentors are done. Nobody is told. Platform admins only.",
  group: "partners",
  // It can't be deleted, nor its address changed.
  kind: "destructive",
  input: z
    .object({
      name: z.string().trim().min(1).max(80).describe("The school's name, which students see above the form."),
      slug: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and dashes.")
        .min(2)
        .max(40)
        .describe("The end of its link: 2 to 40 lowercase letters, digits or dashes."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (_ctx, { name, slug }) => {
    const result = await actionRedirect(() => createPartner(null, formOf({ name, slug })), {
      to: `/partners/${slug}/settings`,
      worked: () => done("Added."),
    });
    if (result.isError) return result;
    const made = await prisma.feedbackPartner.findUniqueOrThrow({ where: { slug }, select: { id: true } });
    return done(`Added ${name}. Next: the students' emails, and the mentors they may rate.`, {
      partner_id: made.id,
      form_url: siteUrl(`/f/${slug}`),
      url: siteUrl(`/partners/${slug}/settings`),
    });
  },
});

const updatePartnerTool = defineTool({
  name: "update_partner",
  title: "Rename a partner, or open or close its form",
  description:
    "Changes a partner school's name, or opens or closes its form. Closed, every link of the school's stops working for its students and its staff; feedback already sent stays, and it can be opened again. Open, its students can rate and its staff, people outside our school, can read every rating. A field left out stays as it is. Nobody is told. Platform admins only.",
  group: "partners",
  // Opening gives outsiders our mentors' ratings to read, so it is asked about first, as add_partner_staff is.
  kind: "destructive",
  idempotent: true,
  input: z
    .object({
      partner_id: partnerId,
      name: z.string().trim().min(1).max(80).optional().describe("The new name. Leave out to keep."),
      form_open: z.boolean().optional().describe("true: open. false: closed. Leave out to keep."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, name, form_open }) => {
    const now = await partnerFor(ctx, partner_id);
    if (!now) return refused(NOT_FOUND, "partner_id");
    if (name === undefined && form_open === undefined) return refused("Say what to change: name or form_open.");
    // The action reads a missing `active` as closed, so both always go.
    const next = { name: name ?? now.name, active: form_open ?? now.active };
    const state = await updatePartner(partner_id, null, formOf(next));
    if (!state?.ok) return fromActionState(state);
    const lines = [`Saved. ${next.name}'s form is ${next.active ? "open" : "closed"}.`, ...whatChanged([["Name", now.name, next.name]])];
    if (next.active !== now.active) {
      const [students, staff] = await Promise.all([
        prisma.partnerStudent.count({ where: { partnerId: now.id } }),
        prisma.partnerStaff.count({ where: { partnerId: now.id } }),
      ]);
      lines.push(
        next.active
          ? `It was closed. Now ${students} student email${students === 1 ? "" : "s"} can rate, and ${staff} of the school's staff can read every rating.`
          : `It was open. The ${students} student and ${staff} staff email${staff === 1 ? "" : "s"} on its lists can't get in now.`
      );
    }
    return done(lines.join("\n"));
  },
});

const emails = z
  .array(z.string().trim().min(1).max(254).describe("One email address."))
  .min(1)
  .max(500)
  .describe("The email addresses to add.");

const addPartnerStudents = defineTool({
  name: "add_partner_students",
  title: "Let students rate",
  description:
    "Adds student emails to a partner school's list, so they may leave feedback through its form. Says how many were added, were there already, or aren't valid addresses. Nobody is emailed: the school passes the link on. Platform admins only.",
  group: "partners",
  kind: "write",
  idempotent: true,
  input: z.object({ partner_id: partnerId, emails }).strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, emails: given }) => {
    if (!(await partnerFor(ctx, partner_id))) return refused(NOT_FOUND, "partner_id");
    return fromActionState(await addPartnerEmails(partner_id, null, formOf({ emails: given.join("\n") })));
  },
});

const addPartnerStaff = defineTool({
  name: "add_partner_staff",
  title: "Let a school's staff read the ratings",
  description:
    "Adds emails of a partner school's own staff, people outside our school, who may then read EVERY rating its students left, with the students' emails and our mentors' names. Not for students: use add_partner_students. Nobody is emailed. Platform admins only.",
  group: "partners",
  // It opens other people's words to somebody outside, so it is asked about first.
  kind: "destructive",
  idempotent: true,
  input: z.object({ partner_id: partnerId, emails }).strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, emails: given }) => {
    if (!(await partnerFor(ctx, partner_id))) return refused(NOT_FOUND, "partner_id");
    return fromActionState(await addPartnerStaffEmails(partner_id, null, formOf({ emails: given.join("\n") })));
  },
});

const removePartnerEmailTool = defineTool({
  name: "remove_partner_email",
  title: "Take an email off a partner's list",
  description:
    "Takes one email off a partner school's list, at once. From students: they can no longer send feedback, and what they sent stays. From staff: they can no longer read the ratings. Nobody is told. Platform admins only.",
  group: "partners",
  kind: "destructive",
  input: z
    .object({
      partner_id: partnerId,
      list: z.enum(["students", "staff"]).describe("Which list it is on."),
      email_id: id("The entry's email_id, from the same list in get_partner_settings. Not the address itself."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, list, email_id }) => {
    const partner = await partnerFor(ctx, partner_id);
    if (!partner) return refused(NOT_FOUND, "partner_id");
    // Read first, so the answer can name who was removed and not only an id.
    const row = { where: { id: email_id, partnerId: partner.id }, select: { email: true } };
    const entry = await (list === "staff" ? prisma.partnerStaff.findFirst(row) : prisma.partnerStudent.findFirst(row));
    if (!entry) return refused(NOT_FOUND, "email_id");
    const state = await (list === "staff" ? removePartnerStaffEmail : removePartnerEmail)(partner.id, email_id);
    if (!state?.ok) return fromActionState(state);
    return done(
      `${entry.email} is off ${partner.name}'s ${list} list and can no longer ${list === "staff" ? "read the feedback" : "send feedback. What they already sent stays"}.`
    );
  },
});

const mentorIds = (what: string) =>
  z.array(id("A mentor's user id, from list set to mentors in get_partner_settings.")).max(200).optional().describe(what);

const setPartnerMentorsTool = defineTool({
  name: "set_partner_mentors",
  title: "Choose which mentors a school rates",
  description:
    "Puts mentors on a partner school's form or takes them off, so its students can or can't rate them. Mentors not named stay as they are, and feedback about somebody taken off stays. Nobody is told. Platform admins only.",
  group: "partners",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      partner_id: partnerId,
      add_mentor_ids: mentorIds("Mentors to put on the form."),
      remove_mentor_ids: mentorIds("Mentors to take off it."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { partner_id, add_mentor_ids = [], remove_mentor_ids = [] }) => {
    const settings = ctx.facts.platformAdmin ? await partnerSettingsData({ id: partner_id }) : null;
    if (!settings) return refused(NOT_FOUND, "partner_id");
    if (add_mentor_ids.length + remove_mentor_ids.length === 0) return refused("Say who to add or who to take off.");
    // The action leaves out anybody who can't mentor without saying so, and would
    // take somebody archived, whom the page does not offer.
    const offered = new Map(settings.mentors.map((m) => [m.id, m]));
    if (add_mentor_ids.some((mentorId) => !offered.has(mentorId))) {
      return refused("One of those isn't an active mentor. get_partner_settings lists who can be added.", "add_mentor_ids");
    }
    if (remove_mentor_ids.some((mentorId) => !settings.ticked.has(mentorId) && !offered.has(mentorId))) {
      return refused("One of those isn't on the form. get_partner_settings lists who is.", "remove_mentor_ids");
    }
    if (add_mentor_ids.some((mentorId) => remove_mentor_ids.includes(mentorId))) {
      return refused("The same mentor is in both lists.", "remove_mentor_ids");
    }
    // It replaces the whole set, so the whole set goes.
    // Read again just before, so what was chosen on the page meanwhile is not put back.
    const ticked = (await prisma.partnerMentor.findMany({ where: { partnerId: partner_id }, select: { mentorId: true } })).map((m) => m.mentorId);
    const next = new Set([...ticked, ...add_mentor_ids]);
    for (const mentorId of remove_mentor_ids) next.delete(mentorId);
    const state = await setPartnerMentors(partner_id, null, formOf({ mentorId: [...next] }));
    if (!state?.ok) return fromActionState(state);
    const unnamed = add_mentor_ids.filter((mentorId) => !offered.get(mentorId)?.name).length;
    const names = [...next].flatMap((mentorId) => offered.get(mentorId)?.name ?? []);
    return done(
      [
        `Saved. On ${settings.partner.name}'s form now: ${names.length > 0 ? names.join(", ") : "nobody"}.`,
        unnamed > 0 ? "Somebody added has no name yet, and students won't see them until they do." : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
  },
});

export const partners: AnyTool[] = [
  listPartners,
  getPartnerFeedback,
  getPartnerSettings,
  createPartnerTool,
  updatePartnerTool,
  addPartnerStudents,
  addPartnerStaff,
  removePartnerEmailTool,
  setPartnerMentorsTool,
];
