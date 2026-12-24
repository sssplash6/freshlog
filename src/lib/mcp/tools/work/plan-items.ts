import * as z from "zod";

import { deleteAssignment, setAssignmentProgress, updateAssignment } from "@/lib/actions/assignments";
import { planItemEditForm, planItemProgressForm } from "@/lib/api/v1/plan-forms";
import { nameOf, readerFor, type Reader } from "@/lib/api/v1/sessions";
import type { ApiPlanItem } from "@/lib/api/v1/types";
import { storedPlanItem } from "@/lib/api/v1/work";
import { scopeProgramFilter } from "@/lib/authz";
import { data, day, defineTool, formOf, fromActionState, id, NOT_FOUND, refused, type AnyTool } from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { corrects, lower, takesPart, writes } from "@/lib/mcp/tools/sessions/shared";
import { planItemToRead } from "@/lib/mcp/tools/work/readable";
import { mentorsIn } from "@/lib/screens/student-record";
import { MAX_TASK_LENGTH } from "@/lib/tasks";

/** Plan items (the website's agenda): what a student's time is meant for. */

const PLAN_ITEM_ID = "The plan item: from get_student_work for staff and mentors, from get_student_home for the student.";
const NOT_YOURS = "That plan item isn't yours to change: only its own mentor and its program's admins can.";

/** The student page's picker: every mentor in the programs this person reads as staff. */
const mentorChoices = (reader: Reader) => mentorsIn(scopeProgramFilter(reader.read));

const planItemRow = (item: ApiPlanItem, isStudent: boolean) => ({
  plan_item_id: item.id,
  name: item.purpose,
  student: { student_id: item.student.id, name: item.student.name },
  program: { program_id: item.program.id, name: item.program.name },
  mentor: item.mentor && { mentor_id: item.mentor.id, name: item.mentor.name },
  planned_minutes: item.minuteLimit,
  logged_minutes: item.loggedMinutes,
  due: item.due,
  due_note: item.dueNote,
  days_left: item.daysLeft,
  overdue: item.overdue,
  progress: lower(item.progress),
  progress_set_by_hand: item.pinned,
  // The staff's note is never the student's to read, nor that there is one.
  staff_note: isStudent ? undefined : item.note,
  flags: item.flags.map((flag) => flag.label),
  you_can: Object.entries(item.can).flatMap(([what, may]) => (may ? [what] : [])),
});

const getPlanItem = defineTool({
  name: "get_plan_item",
  title: "Read a plan item",
  description:
    "One item of a student's plan (the website's agenda): what it is, whose it is, minutes planned and logged, due day and progress. An admin of its program also gets mentor_choices, whom update_plan_item can hand it to.",
  group: "plan",
  kind: "read",
  input: z.object({ plan_item_id: id(PLAN_ITEM_ID) }).strict(),
  available: takesPart,
  run: async ({ user }, { plan_item_id }) => {
    const reader = await readerFor(user);
    const item = await planItemToRead(reader, plan_item_id);
    if (!item) return refused(NOT_FOUND, "plan_item_id");
    return data({
      ...planItemRow(item, item.student.userId === user.id),
      mentor_choices: item.can.delete
        ? (await mentorChoices(reader)).map((m) => ({ mentor_id: m.id, name: nameOf(m) }))
        : undefined,
    });
  },
});

const updatePlanItem = defineTool({
  name: "update_plan_item",
  title: "Change a plan item",
  description:
    "Changes the name, planned minutes, due day, due note, staff note or mentor of a plan item. What is left out stays; null clears. Moves no hours. Tells its mentor, and on a handover both mentors; never the student. For the item's own mentor and its program's admins; only an admin can change the mentor.",
  group: "plan",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      plan_item_id: id(PLAN_ITEM_ID),
      name: z.string().trim().min(1).max(MAX_TASK_LENGTH).optional().describe("What the time is for."),
      planned_minutes: z
        .number()
        .int()
        .min(0)
        .nullable()
        .optional()
        .describe("How much of the student's time it may take, in minutes. null: no limit."),
      due: day("The day.").nullable().optional().describe("The day it is due, YYYY-MM-DD. null: no day."),
      due_note: z.string().trim().max(60).nullable().optional().describe('When, in words: "March to May". null clears it.'),
      staff_note: z.string().trim().max(500).nullable().optional().describe("For staff and mentors; the student doesn't see it. null clears it."),
      mentor_id: id("A mentor.")
        .nullable()
        .optional()
        .describe("Who takes it over, from mentor_choices in get_plan_item. null: nobody yet. Admins only."),
    })
    .strict(),
  available: corrects,
  run: async ({ user }, { plan_item_id, name, planned_minutes, due, due_note, staff_note, mentor_id }) => {
    const reader = await readerFor(user);
    const item = await planItemToRead(reader, plan_item_id);
    const stored = item && (await storedPlanItem(plan_item_id));
    if (!item || !stored) return refused(NOT_FOUND, "plan_item_id");
    if (!item.can.edit) return refused(NOT_YOURS, "plan_item_id");
    if (mentor_id !== undefined && mentor_id !== stored.mentorId) {
      if (!item.can.delete) return refused("Only an admin of this program can change a plan item's mentor.", "mentor_id");
      // Only whom the website's picker offers.
      if (mentor_id !== null && !(await mentorChoices(reader)).some((m) => m.id === mentor_id)) {
        return refused(NOT_FOUND, "mentor_id");
      }
    }
    const form = planItemEditForm(
      item,
      { purpose: name, minuteLimit: planned_minutes, due, dueNote: due_note, note: staff_note, mentor: mentor_id },
      stored
    );
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", form.field);
    // Neither was asked about, and the action keeps the stored one for a form without it. Sent back as read a moment
    // ago, they would undo what somebody else changed in between.
    form.delete("progress");
    if (mentor_id === undefined) form.delete("mentorId");
    const answer = fromActionState(await updateAssignment(null, form));
    const now = await planItemToRead(reader, plan_item_id);
    return now ? withLines(answer, planItemChanges(item, now)) : answer;
  },
});

const planItemChanges = (was: ApiPlanItem, now: ApiPlanItem) =>
  whatChanged([
    ["Name", was.purpose, now.purpose],
    ["Planned minutes", was.minuteLimit, now.minuteLimit],
    ["Due", was.due, now.due],
    ["Due note", was.dueNote, now.dueNote],
    ["Staff note", was.note, now.note],
    ["Mentor", was.mentor?.name, now.mentor?.name],
  ]);

const setPlanItemProgress = defineTool({
  name: "set_plan_item_progress",
  title: "Set a plan item's progress",
  description:
    "Says how far a plan item is. A state set by hand stays, whatever is logged later; auto lets it follow the logged hours again. Tells the item's mentor when somebody else sets it, but not for auto. For the item's own mentor and its program's admins.",
  group: "plan",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      plan_item_id: id(PLAN_ITEM_ID),
      progress: z.enum(["not_started", "in_progress", "done", "auto"]).describe("The state, or auto to follow the hours."),
    })
    .strict(),
  available: corrects,
  run: async ({ user }, { plan_item_id, progress }) => {
    const item = await planItemToRead(await readerFor(user), plan_item_id);
    if (!item) return refused(NOT_FOUND, "plan_item_id");
    if (!item.can.progress) return refused(NOT_YOURS, "plan_item_id");
    const form = planItemProgressForm(item.id, { progress: progress.toUpperCase() });
    if (!(form instanceof FormData)) return refused("That isn't a valid value.", form.field);
    const was = `${lower(item.progress).replaceAll("_", " ")}, ${item.pinned ? "set by hand" : "following the hours"}`;
    return withLines(fromActionState(await setAssignmentProgress(null, form)), [`Before: ${was}.`]);
  },
});

const deletePlanItem = defineTool({
  name: "delete_plan_item",
  title: "Delete a plan item",
  description:
    "Takes an item off a student's plan. Can't be undone. Sessions logged toward it stay, without it, and no hours move. Tells its mentor, not the student. Admins of its program only.",
  group: "plan",
  kind: "destructive",
  input: z.object({ plan_item_id: id(PLAN_ITEM_ID) }).strict(),
  available: writes,
  run: async ({ user }, { plan_item_id }) => {
    const item = await planItemToRead(await readerFor(user), plan_item_id);
    if (!item) return refused(NOT_FOUND, "plan_item_id");
    if (!item.can.delete) return refused("Only an admin of its program can delete a plan item.", "plan_item_id");
    return fromActionState(await deleteAssignment(null, formOf({ assignmentId: item.id })));
  },
});

export const planItems: AnyTool[] = [getPlanItem, updatePlanItem, setPlanItemProgress, deletePlanItem];
