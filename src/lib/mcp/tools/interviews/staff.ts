import * as z from "zod";

import {
  createInterviewTemplate,
  setInterviewTemplateRetired,
  updateInterviewTemplate,
} from "@/lib/actions/interview-templates";
import { PAGE_SIZE } from "@/components/ui/pagination";
import { interviewPrepFor } from "@/lib/api/v1/interview-prep";
import type { PrepRow } from "@/lib/api/v1/types";
import { scopeIsEmpty } from "@/lib/authz";
import { allInterviewTemplates, findInterviewTemplate } from "@/lib/interview-template-store";
import { TEMPLATE_LIMITS } from "@/lib/interview-templates";
import type { ToolContext } from "@/lib/mcp/context";
import {
  data,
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
  TURNED_AWAY,
  type AnyTool,
} from "@/lib/mcp/define";
import { whenOf } from "@/lib/mcp/tools/interviews/shared";
import { prisma } from "@/lib/prisma";

/** Practice interviews as the people who run programs see them: who practised, and what there is to pick from. */

/** The gate of /interviews and /interviews/templates: somebody who holds a program, at any level. */
const holdsAProgram = async ({ facts }: ToolContext) => !scopeIsEmpty(await facts.adminScope());
const platformAdminsOnly = ({ facts }: ToolContext) => facts.platformAdmin;

const prepRow = (row: PrepRow) => ({
  interview: row.template.name,
  ...whenOf(row.when),
  people: row.people.map((p) => ({ user_id: p.id, name: p.name, student_id: p.student })),
  phase: row.phase,
  marked_absent: row.absent,
});

const getPrepOverview = defineTool({
  name: "get_interview_prep_overview",
  title: "See students' interview practice",
  description:
    "The practice interviews of students in the programs the signed-in person is staff of: who met whom and when, and how much each student has practised. Never what was answered, noted or said in feedback. One list at a time, 25 rows a page; totals always. Times are Tashkent's.",
  group: "interviews",
  kind: "read",
  input: z
    .object({
      list: z
        .enum(["coming_up", "by_student", "history"])
        .default("by_student")
        .describe("coming_up: booked, soonest first. by_student: totals for each student, most practised first. history: started or over, newest first."),
      page: z.number().int().min(1).default(1).describe("Which page, from 1."),
    })
    .strict(),
  available: holdsAProgram,
  run: async ({ user }, { list, page }) => {
    const prep = await interviewPrepFor(user, list === "history" ? page : 1);
    if (!prep) return refused(TURNED_AWAY);
    const offset = (page - 1) * PAGE_SIZE;
    const byStudent = prep.students.map((s) => ({
      student_id: s.student.id,
      name: s.student.name,
      held: s.held,
      minutes_practised: s.minutesHeld,
      booked: s.upcoming,
      no_shows: s.missed,
      last_on: s.last,
    }));
    // The history comes a page at a time already, and past its end repeats the last one.
    const { items, total } =
      list === "history"
        ? { items: page > prep.pages ? [] : prep.history.map(prepRow), total: prep.total }
        : pageOf<object>(list === "coming_up" ? prep.coming.map(prepRow) : byStudent, { limit: PAGE_SIZE, offset });
    return data({
      held_in_all: prep.held,
      minutes_practised_in_all: prep.minutesHeld,
      list,
      [list]: items,
      total,
      next_page: page * PAGE_SIZE < total ? page + 1 : null,
      url: siteUrl("/interviews"),
    });
  },
});

const listTemplates = defineTool({
  name: "list_interview_templates",
  title: "List interview templates",
  description:
    "The kinds of practice interview students can pick, each with its questions in order, and the retired ones, which are no longer offered. For staff of any program; only a platform admin can change them. To book one, take the template_id from get_practice_person instead.",
  group: "interviews",
  kind: "read",
  input: z.object({ ...paging(20, 10) }).strict(),
  available: holdsAProgram,
  run: async (ctx, page) => {
    // `allInterviewTemplates` asks nobody's permission: its page does.
    if (!(await holdsAProgram(ctx))) return refused(TURNED_AWAY);
    const { items, total, next_offset } = pageOf(await allInterviewTemplates(), page);
    return data({
      templates: items.map((t) => ({
        template_id: t.id,
        name: t.name,
        summary: t.summary,
        questions: t.questions,
        retired: t.retiredAt !== null,
      })),
      total,
      next_offset,
      you_can_change_them: ctx.facts.platformAdmin,
      url: siteUrl("/interviews/templates"),
    });
  },
});

/** The three fields of the template form. It takes the questions one per line, so a question can't hold a line break. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const name = z.string().trim().min(3).max(TEMPLATE_LIMITS.name).describe("Its name in the picker. No two may share one.");
const summary = z.string().trim().max(TEMPLATE_LIMITS.summary).describe("One line under the name: who asks these, and why.");
const questions = z
  .array(z.string().trim().min(1).max(TEMPLATE_LIMITS.question).describe("One question."))
  .min(1)
  .max(TEMPLATE_LIMITS.questions)
  .describe("Every question, in the order they are asked.");

const createTemplate = defineTool({
  name: "create_interview_template",
  title: "Add an interview template",
  description:
    "Adds a kind of practice interview at the end of the picker. Every program's students can pick it at once. It can be retired later, never deleted. Nobody is told. Platform admins only.",
  group: "interviews",
  kind: "write",
  input: z.object({ name, summary: summary.optional(), questions }).strict(),
  available: platformAdminsOnly,
  run: async (_ctx, given) => {
    const called = oneLine(given.name);
    const result = fromActionState(
      await createInterviewTemplate(
        null,
        formOf({ name: called, summary: given.summary, questions: given.questions.map(oneLine).join("\n") })
      )
    );
    if (result.isError) return result;
    const made = await prisma.interviewTemplate.findFirstOrThrow({ where: { name: called }, select: { id: true } });
    return done(`${called} is in the picker now.`, { template_id: made.id });
  },
});

const updateTemplate = defineTool({
  name: "update_interview_template",
  title: "Change an interview template",
  description:
    "Changes a template's name, summary or questions, for every program's students. Interviews booked but not yet held ask the new questions; answers already given keep the wording they answered. A field left out stays; questions, when given, replace the whole list, and the old wording isn't kept. Nobody is told. Platform admins only.",
  group: "interviews",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      template_id: id("The template, from list_interview_templates."),
      name: name.optional(),
      summary: summary.nullable().optional().describe("One line under the name. null removes it. Leave out to keep."),
      questions: questions.optional(),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async ({ facts }, { template_id, ...given }) => {
    const now = facts.platformAdmin ? await findInterviewTemplate(template_id) : null;
    if (!now) return refused(NOT_FOUND, "template_id");
    if (Object.values(given).every((value) => value === undefined)) {
      return refused("Say what to change: name, summary or questions.");
    }
    return fromActionState(
      await updateInterviewTemplate(
        null,
        formOf({
          templateId: template_id,
          name: given.name ?? now.name,
          summary: given.summary === undefined ? now.summary : given.summary,
          questions: (given.questions ?? now.questions).map(oneLine).join("\n"),
        })
      )
    );
  },
});

const setTemplateRetired = defineTool({
  name: "set_interview_template_retired",
  title: "Retire an interview template, or put it back",
  description:
    "Takes a template out of the picker, or puts a retired one back. Interviews already booked with it keep it and its questions. The last one in the picker can't be retired. Nobody is told. Platform admins only.",
  group: "interviews",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      template_id: id("The template, from list_interview_templates."),
      retired: z.boolean().describe("true: take it out of the picker. false: put it back."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async ({ facts }, { template_id, retired }) => {
    if (!facts.platformAdmin || !(await findInterviewTemplate(template_id))) return refused(NOT_FOUND, "template_id");
    return fromActionState(
      await setInterviewTemplateRetired(null, formOf({ templateId: template_id, retire: retired ? "1" : "0" }))
    );
  },
});

export const staffTools: AnyTool[] = [getPrepOverview, listTemplates, createTemplate, updateTemplate, setTemplateRetired];
