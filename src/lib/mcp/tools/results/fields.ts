import * as z from "zod";

import { isApSubject, universityKey } from "@/lib/applications";
import { formOf } from "@/lib/mcp/define";
import { PICK_AP } from "@/lib/mcp/tools/applications/shared";
import { EXAM_LABEL, EXAMS, examOf, hasYear, OUTCOMES, RESULT_CATEGORIES, type ResultCategory } from "@/lib/result-kinds";

/**
 * A result as a tool takes it. Staff's entry and a student's report ask the same
 * questions (`ResultForm`), so the two tools share the fields and the way they
 * become that form.
 */

const ANSWERS = [...new Set(RESULT_CATEGORIES.flatMap((category): readonly string[] => OUTCOMES[category]))] as [string, ...string[]];

export const resultFields = {
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("The university; the journal or conference (RESEARCH); the program or competition (EXTRACURRICULAR); for exam OTHER, the exam's name, 60 characters at most."),
  outcome: z
    .enum(ANSWERS)
    .optional()
    .describe(`The answer. ${RESULT_CATEGORIES.filter((c) => c !== "EXAM").map((c) => `${c}: ${OUTCOMES[c].join(", ")}`).join(". ")}. Not for EXAM.`),
  attendance_year: z
    .number()
    .int()
    .optional()
    .describe("UNIVERSITY and EXTRACURRICULAR: the year they would attend, not the year the answer came. A new one needs it: ask the person if they didn't say, never guess."),
  detail: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .nullable()
    .optional()
    .describe("Optional: the major, the paper's title, or what was won. Not for EXAM."),
  full_aid: z.boolean().optional().describe("Whether an admission came with full financial aid. UNIVERSITY with ADMITTED only."),
  exam: z.enum(EXAMS).optional().describe("EXAM only: which exam. For any other, OTHER with its name in title."),
  ap_subject: z.string().trim().max(60).optional().describe('For exam AP: the subject as College Board names it, without "AP": "Calculus BC".'),
  score: z.string().trim().min(1).max(20).optional().describe('EXAM only: the score, as text: "1450", "7.5", "5".'),
  link: z.string().trim().max(300).nullable().optional().describe("Optional: a whole address starting with https://."),
};

export type GivenResult = {
  title?: string;
  outcome?: string;
  attendance_year?: number;
  detail?: string | null;
  full_aid?: boolean;
  exam?: (typeof EXAMS)[number];
  ap_subject?: string;
  score?: string;
  link?: string | null;
};

/** A result already written, in the words its row has. */
export type WrittenResult = {
  title: string;
  detail: string | null;
  outcome: string | null;
  score: string | null;
  year: number | null;
  fullAid: boolean;
  link: string | null;
};

const EXAM_ONLY = ["exam", "ap_subject", "score"] as const;
const NOT_EXAM = ["outcome", "attendance_year", "detail", "full_aid"] as const;

/** What was given that this kind of result has no place for. The form doesn't ask, and the action would drop it without a word. */
export function outOfPlace(category: ResultCategory, given: GivenResult, now?: WrittenResult): { error: string; field: string } | null {
  const wrong = (category === "EXAM" ? NOT_EXAM : EXAM_ONLY).find((field) => given[field] !== undefined && given[field] !== null);
  if (wrong) return { error: `A result of the kind ${category} doesn't have this. Leave it out.`, field: wrong };
  if (given.attendance_year !== undefined && !hasYear(category)) {
    return { error: "A paper has no year of attendance. Leave it out.", field: "attendance_year" };
  }
  const outcome = given.outcome ?? now?.outcome;
  if (given.full_aid && !(category === "UNIVERSITY" && outcome === "ADMITTED")) {
    return { error: "Only an admission to a university can come with full aid.", field: "full_aid" };
  }
  const exam = given.exam ?? (now && examOf(now.title).exam);
  if (category === "EXAM" && given.title !== undefined && exam !== "OTHER") {
    return { error: "Only exam OTHER takes a name of its own. Leave title out, or send exam: OTHER.", field: "title" };
  }
  if (given.ap_subject !== undefined && exam !== "AP") return { error: "Only exam AP has a subject.", field: "ap_subject" };
  if (given.ap_subject !== undefined && !isApSubject(given.ap_subject)) return { error: PICK_AP, field: "ap_subject" };
  return null;
}

/** How a result just named would be titled, in the one spelling its row is found by; null until enough is given to say. */
export function keyOf(category: ResultCategory, given: GivenResult): string | null {
  const title =
    category !== "EXAM" || given.exam === "OTHER"
      ? given.title
      : given.exam === "AP"
        ? given.ap_subject && `AP ${given.ap_subject}`
        : given.exam && EXAM_LABEL[given.exam];
  return title ? universityKey(title) : null;
}

/** The form for `saveResult` and `reportResult`: what is written now, if anything, with what was given on top. */
export function resultForm(
  category: ResultCategory,
  given: GivenResult,
  now: WrittenResult | undefined,
  more: Record<string, string | null | undefined>
): FormData {
  const keep = <T>(value: T | undefined, current: T | undefined) => (value === undefined ? current : value);
  const link = keep(given.link, now?.link);
  if (category === "EXAM") {
    const was = now && examOf(now.title);
    const exam = given.exam ?? was?.exam;
    return formOf({
      ...more,
      category,
      exam,
      subject: given.ap_subject ?? was?.subject,
      title: exam === "OTHER" ? (given.title ?? (was?.exam === "OTHER" ? now?.title : undefined)) : undefined,
      score: given.score ?? now?.score,
      link,
    });
  }
  return formOf({
    ...more,
    category,
    title: given.title ?? now?.title,
    outcome: given.outcome ?? now?.outcome,
    attendanceYear: given.attendance_year ?? now?.year,
    detail: keep(given.detail, now?.detail),
    fullAid: given.full_aid ?? now?.fullAid,
    link,
  });
}
