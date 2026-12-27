import * as z from "zod";

import { removeMentorAllocation, setMentorAllocation, transferMentorAllocation } from "@/lib/actions/students";
import { grantForm } from "@/lib/api/v1/grant-forms";
import { grantOptionsFor } from "@/lib/api/v1/grants";
import type { GrantOptions, GrantRequest } from "@/lib/api/v1/types";
import { scopeProgramFilter } from "@/lib/authz";
import { formatDuration } from "@/lib/format";
import { pastHours } from "@/lib/hours";
import { day, defineTool, formOf, id, refused, type AnyTool, type ToolResult } from "@/lib/mcp/define";
import { exchanges } from "@/lib/mcp/tools/hours/exchanges";
import { changeHours, holderName, holdingsOf } from "@/lib/mcp/tools/hours/figures";
import { changesPrograms, nameOf, NOT_THEIR_PROGRAM, programToChange, studentToChange, type StudentToChange } from "@/lib/mcp/tools/students/record";
import { prisma } from "@/lib/prisma";
import { mentorsIn } from "@/lib/screens/student-record";
import { MAX_TASK_LENGTH } from "@/lib/tasks";
import { programToday } from "@/lib/when";
import type { User } from "@/generated/prisma/client";

/** Mentoring time: granting, correcting, sharing and moving it. */

/** `parseMinutesField`'s own ceiling, a little over a year of meetings. */
const MOST_MINUTES = 600_000;

const studentId = id("The student, from list_students.");
const programId = id("Which of their programs the hours are in, from get_student.");
const minutes = z.number().int().min(1).max(MOST_MINUTES).describe("Whole minutes: 90, not 1.5 hours.");
const lastDay = (what: string) => day(`${what} What is unused after it is lost.`);
const dollars = z.number().min(0).max(10_000_000).multipleOf(0.01);

/** What the hours are for. A grant may name new work, or top up a plan item that is open. */
const work = {
  purpose: z.string().trim().min(1).max(MAX_TASK_LENGTH).optional().describe("What the hours are for, in a few words. Makes a plan item, or adds to the open one of that name. Leave out for none."),
  note: z.string().trim().min(1).max(500).optional().describe("How to do that work, for the mentor. Only with purpose."),
  plan_item_id: id("An open plan item of the same mentor to add the minutes to, instead of purpose.").optional(),
};

const taskOf = (given: { purpose?: string; note?: string; plan_item_id?: string }): { task?: GrantRequest["task"] } | { refusal: ToolResult } => {
  if (given.plan_item_id) {
    if (given.purpose || given.note) return { refusal: refused("Give a plan item or a purpose, not both.", "plan_item_id") };
    return { task: { planItem: given.plan_item_id } };
  }
  if (!given.purpose) return given.note ? { refusal: refused("Say what the hours are for as well.", "purpose") } : {};
  return { task: { purpose: given.purpose, ...(given.note ? { note: given.note } : {}) } };
};

type Granting = StudentToChange & { options: GrantOptions; program: GrantOptions["programs"][number] };

/** The student, and the program as the website's form would offer it to this person. */
async function granting(user: User, student_id: string, program_id: string): Promise<Granting | { refusal: ToolResult }> {
  const who = await studentToChange(user, student_id);
  if ("refusal" in who) return who;
  const options = await grantOptionsFor(who.reader, who.profile);
  // Named and theirs: a grant is never made in a program the caller did not mean.
  const program = options.programs.find((p) => p.id === program_id);
  return program ? { ...who, options, program } : { refusal: refused(NOT_THEIR_PROGRAM, "program_id") };
}

/** A date already over would lose the hours the moment they are given. */
const past = (use_by: string) =>
  use_by < programToday() ? refused("That day is over, so the hours would be lost at once. Pick today or later.", "use_by") : null;

/** Hours put on top of what is held, through the website's own form. */
async function give(who: Granting, body: Omit<GrantRequest, "program" | "mode">): Promise<ToolResult> {
  const { program, options, profile, name } = who;
  // The amount was checked to the cent by the tool's own input; `grantForm` only has to say whether one belongs here.
  const { amountPaid } = body;
  const whole = amountPaid === undefined ? {} : { amountPaid: Math.floor(amountPaid) };
  const form = grantForm(profile.id, { ...body, ...whole, program: program.id, mode: "add" }, options);
  if (!(form instanceof FormData)) {
    if (form.field === "mentor") return refused("There's no mentor with that id in your programs. get_grant_options lists them.", "mentor_id");
    if (form.field === "task") return refused("There's no open plan item with that id for that mentor in that program.", "plan_item_id");
    if (form.field === "amountPaid") {
      return program.tracksPayment
        ? refused(`${program.name} records what was paid. Ask the person for the amount in dollars; 0 if nothing was.`, "amount_paid_usd")
        : refused(`${program.name} doesn't record what was paid for these hours.`, "amount_paid_usd");
    }
    return refused("That isn't a valid value.", form.field);
  }
  if (amountPaid !== undefined) form.set("amountPaid", String(amountPaid));
  const mentor = options.mentors.find((m) => m.mentor.id === body.mentor);
  const joins = mentor && !mentor.programIds.includes(program.id);
  return changeHours({ id: profile.id, name }, [program.id], () => setMentorAllocation(null, form), async () =>
    joins ? { words: `${mentor.mentor.name} was not in ${program.name} yet and was added to it.` } : {}
  );
}

const grantHours = defineTool({
  name: "grant_hours",
  title: "Give a student hours",
  description:
    "Adds minutes to what a student holds with one mentor in one program, or as unassigned time. The later use-by date is kept. The student and mentor are told; a mentor not yet in the program is added to it. Where the student has an hour bank use add_to_hour_bank or share_hours_from_bank. Read get_grant_options first. If the person left the mentor, minutes or date open, ask: never choose for them.",
  group: "hours",
  keywords: "add give buy time",
  kind: "write",
  input: z
    .object({
      student_id: studentId,
      program_id: programId,
      mentor_id: id("The mentor, from get_grant_options.").nullable().describe("The mentor, from get_grant_options. null: unassigned, until somebody is chosen."),
      minutes,
      use_by: lastDay("The last day these hours can be used, in Tashkent."),
      amount_paid_usd: dollars.optional().describe("What was paid for these hours, in dollars, added to what is recorded. Needed where get_grant_options says asks_what_was_paid, and nowhere else."),
      ...work,
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, mentor_id, minutes, use_by, amount_paid_usd, ...forWork }) => {
    const who = await granting(user, student_id, program_id);
    if ("refusal" in who) return who.refusal;
    // Beside a bank the same form takes the minutes out of it, which is another thing to agree to.
    if (who.program.bank) {
      return refused(
        `${who.name}'s hours in ${who.program.name} are in an hour bank, with ${formatDuration(who.program.bank.left)} left. Use share_hours_from_bank to give a mentor part of it, or add_to_hour_bank for more hours.`,
        "program_id"
      );
    }
    const task = taskOf(forWork);
    if ("refusal" in task) return task.refusal;
    return past(use_by) ?? give(who, { mentor: mentor_id, minutes, deadline: use_by, amountPaid: amount_paid_usd, ...task });
  },
});

/** The bank a student may be given here, or why not. */
async function banking(user: User, student_id: string, program_id: string): Promise<Granting | { refusal: ToolResult }> {
  const who = await granting(user, student_id, program_id);
  if ("refusal" in who || who.program.bankAllowed) return who;
  return { refusal: refused(`${who.program.name} doesn't use an hour bank. Use grant_hours.`, "program_id") };
}

const bankFields = {
  student_id: studentId,
  program_id: programId,
  use_by: lastDay("The last day these hours can be used, in Tashkent."),
};

const addToHourBank = defineTool({
  name: "add_to_hour_bank",
  title: "Add to a student's hour bank",
  description:
    "Adds minutes to a student's hour bank in one program, or opens it: one balance that every mentor's sessions there draw on. The later use-by date is kept. The student is told. A student with earlier hours in the program needs the person's own answer first on whether those count towards the bank; when they do, open_hour_bank_with_past_hours opens it instead.",
  group: "hours",
  kind: "write",
  input: z
    .object({
      ...bankFields,
      minutes,
      keep_past_hours: z
        .literal(true)
        .optional()
        .describe("Only when opening a bank and get_grant_options says asks_about_past_hours. true, once the person has said so: hours held with mentors and sessions already logged stay as they are, and the bank starts full beside them."),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, minutes, use_by, keep_past_hours }) => {
    const who = await banking(user, student_id, program_id);
    if ("refusal" in who) return who.refusal;
    const { program } = who;
    if (program.askPast && !keep_past_hours) {
      const { allocated, logged } = await pastHours(prisma, who.profile.id, program.id);
      return refused(
        `Ask the person whether ${who.name}'s past hours in ${program.name} count towards the bank: ${formatDuration(allocated)} were granted and ${formatDuration(logged)} logged there before. If they stay apart, send keep_past_hours: true. If they count, use open_hour_bank_with_past_hours.`,
        "keep_past_hours"
      );
    }
    return past(use_by) ?? give(who, { mentor: null, bank: true, minutes, deadline: use_by, includePrevious: program.askPast ? false : undefined });
  },
});

const openBankWithPast = defineTool({
  name: "open_hour_bank_with_past_hours",
  title: "Open an hour bank that takes in past hours",
  description:
    "Opens a student's hour bank in one program and folds everything earlier into it: every mentor there goes to 0 minutes for this student, and sessions already logged draw on the bank. The student is told; the mentors who lose the time are not. It can't be undone. Only when get_grant_options says asks_about_past_hours and the person said past hours count.",
  group: "hours",
  kind: "destructive",
  input: z
    .object({
      ...bankFields,
      minutes: minutes.describe("The whole balance in whole minutes, with what was already used and what mentors hold now inside it."),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, minutes, use_by }) => {
    const who = await banking(user, student_id, program_id);
    if ("refusal" in who) return who.refusal;
    const { program } = who;
    if (!program.askPast) {
      return refused(
        program.bank
          ? `${who.name} has an hour bank in ${program.name} already. Use add_to_hour_bank for more hours.`
          : `${who.name} has no past hours in ${program.name}. Use add_to_hour_bank.`,
        "student_id"
      );
    }
    return past(use_by) ?? give(who, { mentor: null, bank: true, minutes, deadline: use_by, includePrevious: true });
  },
});

const shareFromBank = defineTool({
  name: "share_hours_from_bank",
  title: "Give a mentor part of an hour bank",
  description:
    "Takes minutes out of a student's hour bank and sets them aside for one mentor in the same program, so the student's total stays the same. No more than the bank has left, and dated no later than it. The student and mentor are told; a mentor not yet in the program is added to it.",
  group: "hours",
  kind: "write",
  input: z
    .object({
      student_id: studentId,
      program_id: programId,
      mentor_id: id("The mentor, from get_grant_options."),
      minutes,
      use_by: lastDay("The last day for the mentor's part. Leave out for the bank's own.").optional(),
      ...work,
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, mentor_id, minutes, use_by, ...forWork }) => {
    const who = await granting(user, student_id, program_id);
    if ("refusal" in who) return who.refusal;
    const { bank } = who.program;
    if (!bank) return refused(`${who.name} has no hour bank in ${who.program.name}. Use grant_hours.`, "program_id");
    const task = taskOf(forWork);
    if ("refusal" in task) return task.refusal;
    const deadline = use_by ?? bank.deadline;
    return past(deadline) ?? give(who, { mentor: mentor_id, minutes, deadline, ...task });
  },
});

/** Whose hours, among those a student holds in a program: a mentor's, the unassigned ones, or the bank. */
const holder = {
  mentor_id: id("The mentor.").nullable().describe("Whose hours, from hours_by_mentor in get_student. null: the unassigned time, or the bank with hour_bank."),
  hour_bank: z.boolean().default(false).describe("true: the student's hour bank. Then mentor_id is null."),
};

/** The one grant meant, or the refusal. The student must be in the program: the page shows no other rows to change. */
async function grantToChange(user: User, given: { student_id: string; program_id: string; mentor_id: string | null; hour_bank: boolean }) {
  const who = await studentToChange(user, given.student_id);
  if ("refusal" in who) return who;
  const program = programToChange(who, given.program_id);
  if (!program) return { refusal: refused(NOT_THEIR_PROGRAM, "program_id") };
  if (given.hour_bank && given.mentor_id !== null) return { refusal: refused("An hour bank has no mentor. Send null here, or hour_bank false.", "mentor_id") };
  const held = (await holdingsOf(who.profile.id, [program.id])).find((h) =>
    given.hour_bank ? h.held_by === "hour_bank" : h.held_by !== "hour_bank" && (h.mentor?.id ?? null) === given.mentor_id
  );
  if (!held) return { refusal: refused(`${who.name} holds no such hours in ${program.name}. hours_by_mentor in get_student lists what they hold.`, "mentor_id") };
  return { ...who, program, held };
}

const correctHours = defineTool({
  name: "correct_hours",
  title: "Correct hours already granted",
  description:
    "Replaces the total minutes, the use-by date or the amount paid of hours a student already holds; what is left out stays as it is. minutes is the new total, not a difference: to add hours use grant_hours. A date that is over makes what is unused expire. The student is told, and the mentor when the minutes change. In an hour bank, what a mentor's part loses goes back to the bank.",
  group: "hours",
  keywords: "extend deadline expiry use-by date typo",
  kind: "destructive",
  input: z
    .object({
      student_id: studentId,
      program_id: programId,
      ...holder,
      minutes: z.number().int().min(0).max(MOST_MINUTES).optional().describe("The new total in whole minutes, sessions already held included."),
      use_by: lastDay("The new last day, in Tashkent.").optional(),
      amount_paid_usd: dollars.optional().describe("The new total paid, in dollars. Only where get_student shows an amount."),
      purpose: work.purpose.describe("Only when minutes adds some: what the added ones are for. Makes a plan item, or adds to the open one of that name."),
      note: work.note,
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, mentor_id, hour_bank, minutes, use_by, amount_paid_usd, purpose, note }) => {
    const who = await grantToChange(user, { student_id, program_id, mentor_id, hour_bank });
    if ("refusal" in who) return who.refusal;
    const { held, program, profile, name } = who;
    if (minutes === undefined && use_by === undefined && amount_paid_usd === undefined) return refused("Say what to correct: minutes, use_by or amount_paid_usd.");
    // The action drops a purpose where nothing is added, without a word.
    if ((purpose || note) && (hour_bank || (minutes ?? 0) <= held.minutes)) {
      return refused("A purpose is for minutes added to a mentor's or unassigned time, and this adds none.", purpose ? "purpose" : "note");
    }
    if (note && !purpose) return refused("Say what the hours are for as well.", "purpose");
    const pays = held.amount_paid_usd !== undefined;
    if (!pays && amount_paid_usd !== undefined) return refused(`${program.name} doesn't record what was paid for these hours.`, "amount_paid_usd");
    const paid = amount_paid_usd ?? held.amount_paid_usd;
    if (pays && paid == null) return refused("Nothing is recorded as paid for these hours yet. Ask the person for the total in dollars; 0 if nothing was.", "amount_paid_usd");
    return changeHours({ id: profile.id, name }, [program.id], () =>
      setMentorAllocation(
        null,
        formOf({
          studentProfileId: profile.id,
          programId: program.id,
          mentorId: mentor_id ?? "",
          bank: hour_bank ? "1" : undefined,
          mode: "set",
          minutes: minutes ?? held.minutes,
          deadline: use_by ?? held.use_by,
          amountPaid: paid,
          taskCustom: purpose,
          taskNote: note,
        })
      )
    );
  },
});

/** The plan items a student has in a program: what removing hours deletes is the difference. */
const planItems = (studentId: string, programId: string) => prisma.assignment.count({ where: { studentId, programId } });

const transferHours = defineTool({
  name: "transfer_hours",
  title: "Move unused hours to another mentor",
  description:
    "Moves unused minutes a student holds with one mentor, or unassigned, to another mentor in the same program. The student's total stays the same; what was paid moves in proportion. Expired hours and an hour bank can't be moved. The student and both mentors are told; a mentor not yet in the program is added to it.",
  group: "hours",
  keywords: "give another mentor move time",
  kind: "destructive",
  input: z
    .object({
      student_id: studentId,
      program_id: programId,
      from_mentor_id: id("Who holds them now.").nullable().describe("Who holds them now, from get_student. null: the unassigned time."),
      to_mentor_id: id("Who gets them, from get_grant_options."),
      minutes,
      move_open_plan_items: z.boolean().describe("true: the first mentor's open plan items for this student go too, as the website suggests when there are any. false: they stay."),
    })
    .strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, from_mentor_id, to_mentor_id, minutes, move_open_plan_items }) => {
    const who = await grantToChange(user, { student_id, program_id, mentor_id: from_mentor_id, hour_bank: false });
    if ("refusal" in who) return who.refusal;
    const { profile, program, name } = who;
    const to = (await mentorsIn(scopeProgramFilter(who.reader.read))).find((m) => m.id === to_mentor_id);
    if (!to) return refused("There's no mentor with that id in your programs. get_grant_options lists them.", "to_mentor_id");
    const paired = await prisma.mentorAssignment.count({ where: { mentorId: to.id, programId: program.id } });
    return changeHours(
      { id: profile.id, name },
      [program.id],
      () =>
        transferMentorAllocation(
          null,
          formOf({
            studentProfileId: profile.id,
            programId: program.id,
            fromMentorId: from_mentor_id ?? "",
            toMentorId: to.id,
            minutes,
            moveTasks: move_open_plan_items,
          })
        ),
      async () => (paired ? {} : { words: `${nameOf(to)} was not in ${program.name} yet and was added to it.` })
    );
  },
});

const removeHours = defineTool({
  name: "remove_hours",
  title: "Remove hours from a student",
  description:
    "Deletes all the hours a student holds with one mentor, or unassigned, or in an hour bank, in one program. The plan items those hours were for are deleted too: for unassigned time, every plan item there without a mentor. Refused once a session was logged on them. Part of a bank goes back to the bank. The student is told, the mentor is not. It can't be undone.",
  group: "hours",
  kind: "destructive",
  input: z.object({ student_id: studentId, program_id: programId, ...holder }).strict(),
  available: changesPrograms,
  run: async ({ user }, { student_id, program_id, mentor_id, hour_bank }) => {
    const who = await grantToChange(user, { student_id, program_id, mentor_id, hour_bank });
    if ("refusal" in who) return who.refusal;
    const { profile, program, name, held } = who;
    const planned = await planItems(profile.id, program.id);
    return changeHours(
      { id: profile.id, name },
      [program.id],
      () =>
        removeMentorAllocation(
          null,
          formOf({ studentProfileId: profile.id, programId: program.id, mentorId: mentor_id ?? "", bank: hour_bank ? "1" : undefined })
        ),
      async () => {
        const deleted = planned - (await planItems(profile.id, program.id));
        return {
          words: deleted > 0 ? `${deleted} ${deleted === 1 ? "plan item" : "plan items"} of ${holderName(held)} went with it.` : undefined,
          value: { plan_items_deleted: deleted },
        };
      }
    );
  },
});

export const hours: AnyTool[] = [grantHours, addToHourBank, openBankWithPast, shareFromBank, correctHours, transferHours, removeHours, ...exchanges];
