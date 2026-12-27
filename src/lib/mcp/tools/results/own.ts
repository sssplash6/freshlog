import * as z from "zod";

import { removeOwnResult, reportResult } from "@/lib/actions/results";
import type { ToolContext } from "@/lib/mcp/context";
import { data, defineTool, formOf, id, NOT_FOUND, pageOf, paging, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { adding, answerOf } from "@/lib/mcp/tools/applications/shared";
import { keyOf, outOfPlace, resultFields, resultForm } from "@/lib/mcp/tools/results/fields";
import { prisma } from "@/lib/prisma";
import { answerLabel, isResultCategory, RESULT_CATEGORIES, TESTIMONIAL_MAX } from "@/lib/result-kinds";
import { ownReports, reportPrograms } from "@/lib/results";

/** A student's own results, as they tell their program about them. */

const students = ({ facts }: ToolContext) => facts.isStudent;

const NOBODY_ASKS = "None of your programs asks its students to report results.";

/** Where they may report, or null where the website has no such page for them. */
async function reporting({ user }: ToolContext) {
  const own = await reportPrograms(user.id);
  return own && own.programs.length > 0 ? own : null;
}

/** Their reports as the page lists them: a kind of result the app no longer knows is left out. */
async function sent(profileId: string) {
  return (await ownReports(profileId)).flatMap((r) => (isResultCategory(r.category) ? [{ ...r, category: r.category }] : []));
}

const listMyReports = defineTool({
  name: "list_my_reported_results",
  title: "List the results I reported",
  description:
    "The results the signed-in student has told their programs about, latest first, and the programs that ask for them with the kinds each one takes. Only their own reports: what staff recorded is not here.",
  group: "results",
  kind: "read",
  input: z.object({ ...paging(50, 25) }).strict(),
  available: students,
  run: async (ctx, page) => {
    const own = await reporting(ctx);
    if (!own) return data({ report_to: [], reports: [], total: 0, next_offset: null }, NOBODY_ASKS);
    const { items, total, next_offset } = pageOf(await sent(own.profileId), page);
    return data({
      report_to: own.programs.map((p) => ({ program_id: p.id, name: p.name, categories: p.categories })),
      reports: items.map((r) => ({
        result_id: r.id,
        program: r.program.name,
        category: r.category,
        title: r.title,
        answer: answerLabel(r),
        attendance_year: r.attendanceYear,
        detail: r.detail,
        full_aid: r.fullAid,
        testimonial: r.testimonial,
      })),
      total,
      next_offset,
      url: siteUrl("/student/results"),
    });
  },
});

const reportMine = defineTool({
  name: "report_my_result",
  title: "Report my result",
  description:
    "Tells one of the signed-in student's programs what came back: a university's answer, an exam score, a paper, a place on a program or an award, good news or not. The program's staff can read it; mentors and other students can't, and nobody is notified. Reporting the same thing again corrects the earlier report: fields left out stay, null clears detail, link or testimonial.",
  group: "results",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      program_id: id("Which of their programs, from list_my_reported_results. Can be left out when only one asks.").optional(),
      category: z.enum(RESULT_CATEGORIES).describe("The kind of result. The program must ask for it."),
      ...resultFields,
      testimonial: z
        .string()
        .trim()
        .min(1)
        .max(TESTIMONIAL_MAX)
        .nullable()
        .optional()
        .describe("Optional, in the student's own words: how it went, and what helped."),
    })
    .strict(),
  available: students,
  run: async (ctx, { program_id, category, testimonial, ...given }) => {
    const own = await reporting(ctx);
    if (!own) return refused(NOBODY_ASKS);
    const program = program_id ? own.programs.find((p) => p.id === program_id) : own.programs.length === 1 ? own.programs[0] : null;
    if (program === undefined) return refused("Pick one of your programs that asks for results.", "program_id");
    if (program === null) return refused("More than one of your programs asks for results. Say which.", "program_id");

    const titleKey = keyOf(category, given);
    // Found as the action finds it, so what it is about to write over is what is kept.
    const row = titleKey
      ? await prisma.studentResult.findFirst({
          where: { studentId: own.profileId, programId: program.id, category, titleKey, byStudent: true },
        })
      : null;
    const now = row ? { ...row, year: row.attendanceYear } : undefined;
    const wrong = outOfPlace(category, given, now);
    if (wrong) return refused(wrong.error, wrong.field);
    return adding(
      answerOf(
        await reportResult(
          null,
          resultForm(category, given, now, {
            programId: program.id,
            testimonial: testimonial === undefined ? now?.testimonial : testimonial,
          })
        )
      ),
      row && `Before: ${row.title}, ${answerLabel({ ...row, category })}.`
    );
  },
});

const removeMine = defineTool({
  name: "remove_my_result",
  title: "Take back a result I reported",
  description:
    "Deletes one of the signed-in student's own reports, for their program too. It is not kept. What staff recorded about them stays. Nobody is notified.",
  group: "results",
  kind: "destructive",
  input: z.object({ result_id: id("The report, from list_my_reported_results.") }).strict(),
  available: students,
  run: async (ctx, { result_id }) => {
    const own = await reporting(ctx);
    const row = own && (await sent(own.profileId)).find((r) => r.id === result_id);
    if (!row) return refused(NOT_FOUND, "result_id");
    return adding(answerOf(await removeOwnResult(null, formOf({ id: row.id }))), `It was ${row.title}: ${answerLabel(row)}.`);
  },
});

export const ownResults: AnyTool[] = [listMyReports, reportMine, removeMine];
