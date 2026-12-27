import * as z from "zod";

import {
  addInterviewSlot,
  bookInterview,
  cancelInterview,
  editInterviewFeedback,
  markInterviewDone,
  markPartnerAbsent,
  removeInterviewSlot,
  saveInterviewAnswer,
  saveInterviewFeedback,
  saveInterviewNotes,
  submitInterviewFeedback,
} from "@/lib/actions/interviews";
import type { ActionState } from "@/lib/actions/shared";
import { classmateFor } from "@/lib/api/v1/classmates";
import { interviewFor } from "@/lib/api/v1/interview";
import { anyPracticeViewer, NOT_A_STUDENT, practiceHomeFor, practiceViewer } from "@/lib/api/v1/practice";
import type { FeedbackText, InterviewRow } from "@/lib/api/v1/types";
import { TEMPLATE_LIMITS } from "@/lib/interview-templates";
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
  type ToolResult,
} from "@/lib/mcp/define";
import { whenOf } from "@/lib/mcp/tools/interviews/shared";
import { staffTools } from "@/lib/mcp/tools/interviews/staff";
import { FEEDBACK_EDIT_MINUTES, MAX_DAYS_AHEAD, MEETING_URL_MAX, NOTES_MAX, SLOT_LENGTHS } from "@/lib/peer-interviews";
import { prisma } from "@/lib/prisma";

/**
 * Practice interviews and their templates. Here, what the two people in one do;
 * what staff read and set up is in interviews/staff.ts.
 */

const practises = ({ user }: ToolContext) => anyPracticeViewer(user) !== null;

const asField = z
  .enum(["student", "mentor"])
  .optional()
  .describe("Only for somebody who is both: which side they act on. Left out, the student's.");

/** Whoever is asking, on the side they asked for or the one they have. */
const viewerOf = ({ user }: ToolContext, as?: "student" | "mentor") => (as ? practiceViewer(user, as) : anyPracticeViewer(user));

const interviewId = id("The interview, from get_practice_home.");

const rowOf = (row: InterviewRow, base: string) => ({
  interview_id: row.id,
  interview: row.template.name,
  ...whenOf(row.when),
  partner: { user_id: row.partner.id, name: row.partner.name },
  they_booked_my_time: row.hosting,
  phase: row.phase,
  my_feedback_sent: row.sent,
  url: siteUrl(`${base}/${row.id}`),
});

const getPracticeHome = defineTool({
  name: "get_practice_home",
  title: "See my practice interviews",
  description:
    "The signed-in person's own practice interviews (coming up, and past ones a page at a time), the times they offer for others to book, what still needs doing, and which days a new time may be on. phase: booked, to-mark (started, nobody has said how it went), completed or absent. Times are Tashkent's. To find somebody to book, use list_practice_partners.",
  group: "interviews",
  kind: "read",
  input: z.object({ as: asField, ...paging(50, 20) }).strict(),
  available: practises,
  run: async (ctx, { as, limit, offset }) => {
    const viewer = viewerOf(ctx, as);
    if (!viewer) return refused(NOT_A_STUDENT, "as");
    const home = await practiceHomeFor(viewer);
    const past = pageOf(home.done, { limit, offset });
    return data({
      as: home.as,
      coming_up: home.coming.map((row) => rowOf(row, viewer.base)),
      to_do: home.todo.map((t) => ({ interview_id: t.interview, what: t.title, need: t.need })),
      my_times: home.times.map((t) => ({
        slot_id: t.id,
        ...whenOf(t.when),
        meeting_url: t.meetingUrl,
        booked_by: t.interview && { user_id: t.interview.guest.id, name: t.interview.guest.name, interview_id: t.interview.id },
      })),
      new_time: { first_day: home.offer.today, last_day: home.offer.lastDay, lengths_minutes: home.offer.lengths },
      past: past.items.map((row) => rowOf(row, viewer.base)),
      past_total: past.total,
      next_offset: past.next_offset,
      url: siteUrl(viewer.base),
    });
  },
});

const listPracticePartners = defineTool({
  name: "list_practice_partners",
  title: "Find somebody to practise with",
  description:
    "Who the signed-in person may practise interviews with: for a student, their mentors who offer a time and every other student; for a mentor, the students they have worked with. Those with an open time come first; open_times says how many. Then get_practice_person shows the times.",
  group: "interviews",
  kind: "read",
  input: z
    .object({
      as: asField,
      search: z.string().trim().max(100).optional().describe("Part of a name."),
      with_open_times_only: z.boolean().default(false).describe("true: only people who offer a time now."),
      ...paging(100, 25),
    })
    .strict(),
  available: practises,
  run: async (ctx, { as, search, with_open_times_only, limit, offset }) => {
    const viewer = viewerOf(ctx, as);
    if (!viewer) return refused(NOT_A_STUDENT, "as");
    const home = await practiceHomeFor(viewer);
    const wanted = search?.toLowerCase();
    const people = [
      ...home.mentors.map((p) => ({ ...p, mentor: true })),
      ...home.classmates.map((p) => ({ ...p, mentor: false })),
    ].filter((p) => (!wanted || p.person.name.toLowerCase().includes(wanted)) && (!with_open_times_only || p.open > 0));
    const { items, total, next_offset } = pageOf(people, { limit, offset });
    return data({
      as: home.as,
      people: items.map((p) => ({
        user_id: p.id,
        name: p.person.name,
        my_mentor: p.mentor,
        programs: p.programs,
        open_times: p.open,
      })),
      total,
      next_offset,
    });
  },
});

const getPracticePerson = defineTool({
  name: "get_practice_person",
  title: "See somebody's open times",
  description:
    "The times one person offers that the signed-in person may book, and the kinds of interview to choose from: the slot_id and template_id book_interview takes. Times are Tashkent's.",
  group: "interviews",
  kind: "read",
  input: z.object({ user_id: id("The person, from list_practice_partners."), as: asField }).strict(),
  available: practises,
  run: async (ctx, { user_id, as }) => {
    const viewer = viewerOf(ctx, as);
    if (!viewer) return refused(NOT_A_STUDENT, "as");
    const found = await classmateFor(viewer, user_id);
    if (!found) return refused(NOT_FOUND, "user_id");
    return data({
      user_id: found.id,
      name: found.person.name,
      my_mentor: found.mentor,
      programs: found.shared,
      times: found.slots.map((s) => ({ slot_id: s.id, ...whenOf(s.when) })),
      templates: found.templates.map((t) => ({ template_id: t.id, name: t.name, summary: t.summary })),
      url: siteUrl(`${viewer.base}/people/${found.id}`),
    });
  },
});

const boxesOf = (f: FeedbackText) => ({ summary: f.summary, went_well: f.wentWell, to_improve: f.toImprove });

/** Fifteen answers of 5,000 characters are more than one answer of a tool may hold. */
const ANSWER_ROOM = 12_000;

/** The answers from `from` on that fit, one at least, and where the rest start. */
function answersFrom<T extends { text: string }>(all: readonly T[], from: number) {
  let room = ANSWER_ROOM;
  let end = from;
  while (end < all.length && (end === from || all[end].text.length <= room)) room -= all[end++].text.length;
  return { answers: all.slice(from, end), next: end < all.length ? end : null };
}

const getInterview = defineTool({
  name: "get_interview",
  title: "Open a practice interview",
  description:
    "One of the signed-in person's own practice interviews: when, with whom, the meeting link, the questions, their own answers, notes and feedback, the partner's feedback once it is sent, and under can what they may do now. The partner's answers and notes are never shown. Feedback they can no longer edit isn't here (my_feedback_sent says it went): a mentor reads what they told a student with list_student_interviews and its interview_id. While it is on, also the school's guide for running it.",
  group: "interviews",
  kind: "read",
  input: z
    .object({
      interview_id: interviewId,
      answers_from: z.number().int().min(0).default(0).describe("Only when an answer before gave next_answers_from: that number, to read the rest."),
    })
    .strict(),
  available: practises,
  run: async (ctx, { interview_id, answers_from }) => {
    const viewer = viewerOf(ctx);
    const i = viewer && (await interviewFor(viewer, interview_id));
    if (!i) return refused(NOT_FOUND, "interview_id");
    const { answers, next } = answersFrom(i.answers, answers_from);
    const mine = answers.map((a) => ({ question_index: a.index, question: a.question, answer: a.text }));
    if (answers_from > 0) return data({ interview_id: i.id, my_answers: mine, next_answers_from: next });
    return data({
      interview_id: i.id,
      interview: i.template.name,
      ...whenOf(i.when),
      partner: { user_id: i.partner.id, name: i.partner.name },
      they_booked_my_time: i.hosting,
      // "peer" between two students; with a mentor, "interviewer" or "interviewee".
      my_part: i.part,
      phase: i.phase,
      marked_absent: i.absent,
      completed_on: i.completedOn,
      meeting_url: i.meetingUrl,
      can: {
        cancel: i.can.cancel,
        mark_done: i.can.done,
        mark_partner_absent: i.can.absent,
        write_answers: i.can.guide && i.can.answer,
        write_feedback: i.can.guide && i.can.feedback,
        edit_sent_feedback: i.can.editFeedback,
        edit_until_tashkent: i.editableUntil,
        write_notes: i.can.notes,
      },
      questions:
        i.show.questions || i.can.guide ? i.template.questions.map((question, index) => ({ question_index: index, question })) : null,
      my_answers: mine,
      next_answers_from: next,
      my_notes: i.notes || null,
      my_feedback: i.show.mine && i.mine ? { ...boxesOf(i.mine), sent: i.mine.sent } : null,
      my_feedback_sent: i.sent,
      partner_feedback: i.show.theirs && i.theirs ? boxesOf(i.theirs) : null,
      guide: i.can.guide
        ? {
            introductions: i.guide.intro,
            ...(i.part === "peer" ? { turns: i.guide.turns } : {}),
            ...(i.can.feedback ? { rubric: i.guide.rubric, feedback: boxesOf(i.guide.prompts), before_sending: i.guide.discuss } : {}),
          }
        : null,
      url: siteUrl(`${i.part === "interviewer" ? "/mentor" : "/student"}/interviews/${i.id}`),
    });
  },
});

const offerSlot = defineTool({
  name: "offer_interview_slot",
  title: "Offer a time to practise",
  description: `Offers a time for a practice interview: a student's for any other student or a mentor they work with to book, a mentor's for the students they have worked with. In the future, at most ${MAX_DAYS_AHEAD} days ahead, and clear of their other interview times. Nobody is told; the time shows on their page.`,
  group: "interviews",
  kind: "write",
  input: z
    .object({
      day: day("The day, on Tashkent's calendar."),
      time: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write the time as HH:MM, 24 hours.")
        .describe("When it starts, HH:MM on Tashkent's clock, 24 hours."),
      minutes: z.literal([...SLOT_LENGTHS]).describe("How long: 30, 45 or 60 minutes."),
      meeting_url: z
        .string()
        .trim()
        .max(MEETING_URL_MAX)
        .optional()
        .describe("Where to meet, a link starting with https://. Shown to whoever books, and can't be added later."),
      as: asField,
    })
    .strict(),
  available: practises,
  run: async (ctx, { day: date, time, minutes, meeting_url, as }) => {
    const viewer = viewerOf(ctx, as);
    if (!viewer) return refused(NOT_A_STUDENT, "as");
    const result = fromActionState(
      await addInterviewSlot(null, formOf({ as: viewer.as, date, time, minutes, meetingUrl: meeting_url }))
    );
    if (result.isError) return result;
    const slot = await prisma.interviewSlot.findFirst({
      where: { userId: ctx.user.id, startsAt: new Date(`${date}T${time}:00.000Z`) },
      select: { id: true },
    });
    return done(`Offered ${date}, ${time} Tashkent, ${minutes} minutes.`, { slot_id: slot?.id ?? null });
  },
});

const removeSlot = defineTool({
  name: "remove_interview_slot",
  title: "Take back an offered time",
  description:
    "Withdraws a time the signed-in person offered and nobody has booked. Once it is booked, cancel_interview is the way out. Nobody is told.",
  group: "interviews",
  kind: "destructive",
  input: z.object({ slot_id: id("The time, from my_times in get_practice_home.") }).strict(),
  available: practises,
  run: async (_ctx, { slot_id }) => fromActionState(await removeInterviewSlot(null, formOf({ slotId: slot_id }))),
});

const bookTool = defineTool({
  name: "book_interview",
  title: "Book a practice interview",
  description:
    "Books somebody's open time for a practice interview of the chosen kind, and notifies them. It can't be moved, only cancelled. Refused when the time is gone or clashes with another practice interview of the signed-in person.",
  group: "interviews",
  keywords: "mock interview",
  kind: "write",
  openWorld: true,
  input: z
    .object({
      slot_id: id("The time, from get_practice_person."),
      template_id: id("The kind of interview, from get_practice_person."),
      as: asField,
    })
    .strict(),
  available: practises,
  run: async (ctx, { slot_id, template_id, as }) => {
    const viewer = viewerOf(ctx, as);
    if (!viewer) return refused(NOT_A_STUDENT, "as");
    let made: string | null = null;
    const result = await actionRedirect(
      () => bookInterview(null, formOf({ as: viewer.as, slotId: slot_id, template: template_id })),
      {
        to: `${viewer.base}/`,
        worked: (newId) => {
          made = newId;
          return done("Booked.");
        },
      }
    );
    if (result.isError || made === null) return result;
    const i = await interviewFor(viewer, made);
    if (!i) return result;
    return done(`Booked with ${i.partner.name}, who has been told: ${i.when.day}, ${i.when.time} Tashkent, ${i.when.minutes} minutes.`, {
      interview_id: i.id,
      meeting_url: i.meetingUrl,
      url: siteUrl(`${viewer.base}/${i.id}`),
    });
  },
});

const cancelTool = defineTool({
  name: "cancel_interview",
  title: "Cancel a practice interview",
  description:
    "Calls off a practice interview of the signed-in person that nobody has marked done or absent. The partner is notified, both people's answers and feedback drafts in it are deleted, and the time opens for others to book. Can't be undone.",
  group: "interviews",
  kind: "destructive",
  openWorld: true,
  input: z.object({ interview_id: interviewId }).strict(),
  available: practises,
  run: async (_ctx, { interview_id }) =>
    actionRedirect(() => cancelInterview(null, formOf({ interviewId: interview_id })), {
      to: ["/student/interviews", "/mentor/interviews"],
      worked: () => done("Cancelled, and your partner has been told. The time is open to book again if it is still ahead."),
    }),
});

const markDone = defineTool({
  name: "mark_interview_done",
  title: "Say a practice interview happened",
  description:
    "Marks a practice interview completed, for both people, once it has started. Can't be undone, nor the interview cancelled afterwards. It opens the notes, and feedback can still be sent; a student interviewed by a mentor can no longer write answers. The partner isn't notified.",
  group: "interviews",
  kind: "destructive",
  idempotent: true,
  input: z.object({ interview_id: interviewId }).strict(),
  available: practises,
  run: async (_ctx, { interview_id }) => fromActionState(await markInterviewDone(null, formOf({ interviewId: interview_id }))),
});

const markAbsent = defineTool({
  name: "mark_partner_absent",
  title: "Say the partner didn't come",
  description:
    "Marks the other person absent from a practice interview that has started and nobody has marked done. It closes the interview for both, without notes or feedback, and notifies them. Can't be undone.",
  group: "interviews",
  kind: "destructive",
  openWorld: true,
  input: z.object({ interview_id: interviewId }).strict(),
  available: practises,
  run: async (_ctx, { interview_id }) => fromActionState(await markPartnerAbsent(null, formOf({ interviewId: interview_id }))),
});

const saveNotes = defineTool({
  name: "save_interview_notes",
  title: "Save my interview notes",
  description:
    "Saves the signed-in person's own notes on a practice interview that is marked done, in place of the ones there: to add to them, read get_interview first and send the whole text. The partner never sees them; a student's mentors can.",
  group: "interviews",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      interview_id: interviewId,
      notes: z.string().trim().max(NOTES_MAX).nullable().describe("The whole notes. null clears them."),
    })
    .strict(),
  available: practises,
  run: async (_ctx, { interview_id, notes }) =>
    fromActionState(await saveInterviewNotes(null, formOf({ interviewId: interview_id, notes }))),
});

const saveAnswer = defineTool({
  name: "save_interview_answer",
  title: "Save my answer to a question",
  description:
    "Saves the signed-in person's own answer to one question, in place of the one there. From the interview's start until they send their feedback, or, interviewed by a mentor, until it is marked done. The mentor asking the questions has none to save. The partner never sees it; a student's mentors can.",
  group: "interviews",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      interview_id: interviewId,
      question_index: z.number().int().min(0).max(TEMPLATE_LIMITS.questions - 1).describe("The question's question_index in get_interview; the first is 0."),
      answer: z.string().trim().max(NOTES_MAX).nullable().describe("The whole answer. null clears it."),
    })
    .strict(),
  available: practises,
  run: async (_ctx, { interview_id, question_index, answer }) =>
    fromActionState(
      await saveInterviewAnswer(null, formOf({ interviewId: interview_id, questionIndex: question_index, text: answer }))
    ),
});

const box = (what: string, left: string) =>
  z.string().trim().max(NOTES_MAX).nullable().optional().describe(`${what} ${left}`);

const feedbackInput = (left: string) =>
  z
    .object({
      interview_id: interviewId,
      summary: box("A short summary of the partner's answers.", left),
      went_well: box("What the partner did well.", left),
      to_improve: box("What to improve, with suggestions.", left),
    })
    .strict();

type Boxes = { interview_id: string; summary?: string | null; went_well?: string | null; to_improve?: string | null };

/**
 * The three boxes go together every time, and one left out would be cleared. So
 * what was given goes on top of what this person has written already: only ever
 * their own row, so it tells them nothing about somebody else's interview.
 */
async function writeFeedback(
  { user }: ToolContext,
  given: Boxes,
  action: (prev: ActionState, form: FormData) => Promise<ActionState>
): Promise<ToolResult> {
  const now = await prisma.interviewFeedback.findUnique({
    where: { interviewId_fromId: { interviewId: given.interview_id, fromId: user.id } },
    select: { summary: true, wentWell: true, toImprove: true },
  });
  const keep = (value: string | null | undefined, was: string | null | undefined) => (value === undefined ? was : value);
  return fromActionState(
    await action(
      null,
      formOf({
        interviewId: given.interview_id,
        summary: keep(given.summary, now?.summary),
        wentWell: keep(given.went_well, now?.wentWell),
        toImprove: keep(given.to_improve, now?.toImprove),
      })
    )
  );
}

const nothingGiven = (given: Boxes) =>
  given.summary === undefined && given.went_well === undefined && given.to_improve === undefined;
const SAY_A_BOX = "Say what to write: summary, went_well or to_improve.";

const saveFeedbackDraft = defineTool({
  name: "save_interview_feedback_draft",
  title: "Draft feedback for my partner",
  description:
    "Saves feedback on the partner as a draft only its author sees, from the interview's start until it is sent with submit_interview_feedback. A box left out keeps what the draft has. A student interviewed by a mentor writes none.",
  group: "interviews",
  kind: "write",
  idempotent: true,
  input: feedbackInput("null clears it. Leave out to keep."),
  available: practises,
  run: async (ctx, given) => (nothingGiven(given) ? refused(SAY_A_BOX) : writeFeedback(ctx, given, saveInterviewFeedback)),
});

const submitFeedback = defineTool({
  name: "submit_interview_feedback",
  title: "Send feedback to my partner",
  description: `Sends the feedback to the partner, who is notified and can read it at once, and marks the interview completed. It can't be taken back; the wording can be corrected until ${FEEDBACK_EDIT_MINUTES} minutes after the interview's end. The sender can't write answers afterwards. All three boxes are needed; one left out is taken from the draft.`,
  group: "interviews",
  kind: "destructive",
  openWorld: true,
  input: feedbackInput("Leave out to send the draft's."),
  available: practises,
  run: (ctx, given) => writeFeedback(ctx, given, submitInterviewFeedback),
});

const editFeedback = defineTool({
  name: "edit_interview_feedback",
  title: "Correct feedback I sent",
  description: `Changes feedback already sent, until ${FEEDBACK_EDIT_MINUTES} minutes after the interview's scheduled end. The partner sees the new wording in place of the old, and isn't notified again. A box left out stays as it is; none may be empty.`,
  group: "interviews",
  kind: "write",
  idempotent: true,
  input: feedbackInput("Leave out to keep."),
  available: practises,
  run: async (ctx, given) => (nothingGiven(given) ? refused(SAY_A_BOX) : writeFeedback(ctx, given, editInterviewFeedback)),
});

export const interviews: AnyTool[] = [
  getPracticeHome,
  listPracticePartners,
  getPracticePerson,
  getInterview,
  offerSlot,
  removeSlot,
  bookTool,
  cancelTool,
  markDone,
  markAbsent,
  saveNotes,
  saveAnswer,
  saveFeedbackDraft,
  submitFeedback,
  editFeedback,
  ...staffTools,
];
