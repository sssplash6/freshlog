import * as z from "zod";

import { addResultPhoto, removeResultPhoto } from "@/lib/actions/applications";
import { removeResult, saveEntryYear, saveResult } from "@/lib/actions/results";
import { nameOf } from "@/lib/api/v1/sessions";
import { isApSubject } from "@/lib/applications";
import type { ToolContext } from "@/lib/mcp/context";
import {
  data,
  defineTool,
  formOf,
  id,
  image,
  link,
  MAX_IMAGE_BYTES,
  NOT_FOUND,
  pageOf,
  paging,
  refused,
  siteUrl,
  type AnyTool,
  type ToolResult,
} from "@/lib/mcp/define";
import { adding, answerOf } from "@/lib/mcp/tools/applications/shared";
import { keyOf, outOfPlace, resultFields, resultForm } from "@/lib/mcp/tools/results/fields";
import { ownResults } from "@/lib/mcp/tools/results/own";
import { withUpload } from "@/lib/mcp/uploads";
import { prisma } from "@/lib/prisma";
import { answerLabel, parseResultFields, RESULT_CATEGORIES, type ResultItem, type ResultLine } from "@/lib/result-kinds";
import { RESULT_PHOTO_LIMIT, resultPhotoUrl } from "@/lib/result-photos";
import { resultCards, resultsPrograms, type ResultCardData, type ResultsProgram } from "@/lib/results";
import { resultPhotoFor } from "@/lib/screens/result-photo";
import { resultsView } from "@/lib/screens/results";

/**
 * Results: what students came out with, as their program's staff read and record
 * it, and as students report their own (`results/own.ts`).
 *
 * The staff tools keep to the Results page: a mentor who is not staff has no
 * such page, and what the page draws no control for is refused here.
 */

const staffOnly = ({ facts }: ToolContext) => facts.isStaff();

/** Every result behind a card, which of the student's records holds each, and what the reader may do about it. */
function lineOf(line: ResultLine, nameOfProgram: (id: string) => string | null, may: { program: (id: string) => boolean; application: boolean }) {
  const [first, ...others] = line.items;
  const report = others.find((item) => item.source === "STUDENT");
  const stored = {
    LIST: { student_university_id: first.id },
    AP: { ap_score_id: first.id },
    SAT: {},
    STAFF: { result_id: first.id },
    STUDENT: { result_id: first.id },
  }[first.source];
  return {
    category: line.category,
    title: line.title,
    answer: answerLabel(line),
    outcome: line.outcome ?? undefined,
    attendance_year: line.year ?? undefined,
    detail: line.detail ?? undefined,
    full_aid: line.fullAid || undefined,
    link: line.link ?? undefined,
    testimonial: line.testimonial ?? undefined,
    primary_choice: first.isPrimary || undefined,
    program: nameOfProgram(first.programId) ?? undefined,
    program_id: first.programId,
    source: first.source,
    ...stored,
    student_reported: report ? { answer: answerLabel({ ...line, ...report }), attendance_year: report.year ?? undefined } : undefined,
    can_change: ofApplication(first) ? may.application : may.program(first.programId),
  };
}

const ofApplication = (item: ResultItem) => item.source === "LIST" || item.source === "SAT" || item.source === "AP";

const listResults = defineTool({
  name: "list_results",
  title: "Read the Results board",
  description:
    "What the students of the signed-in person's programs came out with: university answers, exam scores, papers, extra-curriculars. show=students gives a card per student, best news first; show=universities counts answers per university. source says where a line is kept: LIST, SAT, AP on the student's application, STAFF an entry, STUDENT their own report. Archived programs only when named.",
  group: "results",
  keywords: "admitted got into university scholarships outcomes",
  kind: "read",
  input: z
    .object({
      show: z.enum(["students", "universities"]).default("students").describe("Cards per student, or totals per university."),
      program_id: id("Only this program. Leave out for all current ones.").optional(),
      category: z.enum(RESULT_CATEGORIES).optional().describe("Only students with a result of this kind."),
      attendance_year: z.number().int().optional().describe("Only results for this year of attendance."),
      student_id: id("Only this student's card.").optional(),
      search: z.string().trim().max(100).optional().describe("Part of a student's name, or of a university's with show=universities."),
      ...paging(48, 10),
    })
    .strict(),
  available: staffOnly,
  run: async ({ user }, { show, program_id, category, attendance_year, student_id, search, limit, offset }) => {
    const view = await resultsView(user, {
      ...(program_id ? { program: program_id } : {}),
      ...(category ? { category } : {}),
      ...(attendance_year !== undefined ? { year: String(attendance_year) } : {}),
    });
    if (!view) return refused("None of your programs records results.");
    // The page reads a filter it doesn't know as no filter. Said here instead:
    // nobody would see that the answer is about something else.
    if (program_id && !view.picked) return refused(NOT_FOUND, "program_id");
    if (category && !view.kind) return refused("No program in view records this kind of result.", "category");
    if (attendance_year !== undefined && view.year === null) {
      return refused(`Nobody has a result for that year.${view.years.length > 0 ? ` There are results for ${view.years.join(", ")}.` : ""}`, "attendance_year");
    }
    if (student_id && !view.everyone.some((card) => card.profileId === student_id)) return refused(NOT_FOUND, "student_id");

    const needle = search?.toLowerCase() ?? "";
    const shared = {
      programs: view.inView.map((p) => ({ program_id: p.id, name: p.name, categories: p.categories, can_change: p.writable })),
      other_programs: view.all.filter((p) => !view.inView.includes(p)).map((p) => ({ program_id: p.id, name: p.name, archived: p.archived })),
      // Four at most, as the strip on the page shows them.
      figures: view.stats.slice(0, 4).map(({ label, value }) => ({ label, value })),
      attendance_years: view.years,
    };
    if (show === "universities") {
      const { items, total, next_offset } = pageOf(
        view.byUniversity.filter((u) => u.name.toLowerCase().includes(needle)),
        { limit, offset }
      );
      return data({
        ...shared,
        universities: items.map((u) => ({
          name: u.name,
          applied: u.applied,
          admitted: u.ADMITTED,
          waitlisted: u.WAITLISTED,
          deferred: u.DEFERRED,
          rejected: u.REJECTED,
          waiting: u.waiting,
        })),
        total,
        next_offset,
      });
    }

    const { items, total, next_offset } = pageOf(
      view.board.filter((card) => (!student_id || card.profileId === student_id) && nameOf(card.person).toLowerCase().includes(needle)),
      { limit, offset }
    );
    const several = view.inView.length > 1;
    const nameOfProgram = (programId: string) => (several ? (view.inView.find((p) => p.id === programId)?.name ?? null) : null);
    return data({
      ...shared,
      students: items.map((card) => ({
        student_id: card.profileId,
        name: nameOf(card.person),
        results: card.lines.map((line) =>
          lineOf(line, nameOfProgram, {
            program: (programId) => card.addIn.some((p) => p.id === programId),
            application: !!card.application?.writable,
          })
        ),
        // The year is drawn above a list of universities, and not without one.
        entry_year: listsUniversities(card.lines) ? (card.application?.entryYear ?? null) : undefined,
        photo_ids: card.application ? card.photoIds : undefined,
        can_add_results_in: card.addIn.map((p) => p.id),
      })),
      total,
      next_offset,
      url: siteUrl("/results"),
    });
  },
});

const listsUniversities = (lines: readonly ResultLine[]) => lines.some((line) => line.items.some((item) => item.source === "LIST"));

type Refusal = { no: ToolResult };

/** One student's card in one program, for somebody who may record results there; else the refusal to answer with. */
async function cardIn(
  { user }: ToolContext,
  programId: string,
  studentId: string
): Promise<{ program: ResultsProgram; card: ResultCardData } | Refusal> {
  const program = (await resultsPrograms(user)).find((p) => p.id === programId);
  const [card] = program ? await resultCards([program], studentId) : [];
  if (!program || !card) return { no: refused("There's no such student with results in a program of yours by that id.") };
  if (!program.writable) return { no: refused("You can't change that student's results.") };
  return { program, card };
}

const saveOne = defineTool({
  name: "save_result",
  title: "Record or correct a result",
  description:
    "Records a student's result, or corrects one by result_id. The same thing entered again updates the entry there is. Fields left out stay; null clears detail or link. Correcting a STUDENT line rewrites the student's own report. Where the program tracks applications, SAT and AP scores go to the application. For the program's admins. Nobody is notified.",
  group: "results",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: id("The student."),
      program_id: id("The program the result is recorded in, one of can_add_results_in from list_results."),
      result_id: id("To correct a result: its id, from list_results. Leave out to record one.").optional(),
      category: z.enum(RESULT_CATEGORIES).optional().describe("The kind of result. Needed for a new one; it can't be changed later."),
      ...resultFields,
    })
    .strict(),
  available: staffOnly,
  run: async (ctx, { student_id, program_id, result_id, category: asked, ...given }) => {
    const target = await cardIn(ctx, program_id, student_id);
    if ("no" in target) return target.no;
    const { program, card } = target;

    let now: ResultItem | undefined;
    if (result_id) {
      now = standing(card.lines, result_id);
      if (!now) return refused(NOT_FOUND, "result_id");
      if (asked && asked !== now.category) return refused("The kind of a result can't be changed. Remove it and record another.", "category");
    }
    const category = now?.category ?? asked;
    if (!category) return refused("Pick the kind of result.", "category");
    const same = card.lines.find((line) => line.key === `${category}:${keyOf(category, given)}`);
    // The entry the action is about to write over, so that what was left out stays.
    now ??= same?.items.find((item) => item.source === "STAFF");
    const wrong = outOfPlace(category, given, now);
    if (wrong) return refused(wrong.error, wrong.field);

    const form = resultForm(category, given, now, { studentProfileId: card.profileId, programId: program.id, id: result_id });
    const kept = !result_id && program.tracksAdmissions ? await onApplication(card.profileId, form) : null;
    if (kept && given.link) return refused("SAT and AP scores here are kept on the student's application, which has no link.", "link");
    const result = answerOf(await saveResult(null, form));
    if (kept) {
      return adding(
        result,
        `It is on the student's application${kept.score === null || String(kept.score) === kept.now ? "" : `, replacing ${kept.score}`}.`
      );
    }
    if (same?.items[0].source === "LIST") {
      return adding(result, "This university is on their list too, and the decision there stands first: update_student_university changes it.");
    }
    return adding(result, now && `Before: ${now.title}, ${answerLabel(now)}.`);
  },
});

/**
 * The score this form would replace on the student's application, or null when
 * it does not go there. Asked of the title the action will read and not of the
 * `exam` argument: exam OTHER with the name "SAT" is a SAT to it too.
 */
async function onApplication(studentId: string, form: FormData): Promise<{ score: number | null; now: string | null } | null> {
  const parsed = parseResultFields(form);
  if ("error" in parsed || parsed.value.category !== "EXAM") return null;
  const { title, score: now } = parsed.value;
  if (title === "SAT") {
    const row = await prisma.studentApplication.findUnique({ where: { studentId }, select: { sat: true } });
    return { score: row?.sat ?? null, now };
  }
  const subject = title.startsWith("AP ") ? title.slice(3) : "";
  if (!isApSubject(subject)) return null;
  const row = await prisma.studentApScore.findUnique({ where: { studentId_subject: { studentId, subject } }, select: { score: true } });
  return { score: row?.score ?? null, now };
}

/** The entry or report a line of the card stands on: the one the page offers Edit and Remove for. */
function standing(lines: readonly ResultLine[], resultId: string): ResultItem | undefined {
  return lines.map((line) => line.items[0]).find((item) => item.id === resultId && !ofApplication(item));
}

const removeOne = defineTool({
  name: "remove_result",
  title: "Remove a result",
  description:
    "Deletes a result from a student's card, for good: an entry staff made, or the student's own report when source is STUDENT. For admins of its program. SAT, AP scores and listed universities are not results of this kind: change the student's application instead. Nobody is notified.",
  group: "results",
  kind: "destructive",
  input: z.object({ result_id: id("The result_id from list_results.") }).strict(),
  available: staffOnly,
  run: async (ctx, { result_id }) => {
    const row = await prisma.studentResult.findUnique({ where: { id: result_id }, select: { studentId: true, programId: true } });
    const target = row && (await cardIn(ctx, row.programId, row.studentId));
    const item = target && "card" in target ? standing(target.card.lines, result_id) : undefined;
    if (!item || !target || !("card" in target)) return refused(NOT_FOUND, "result_id");
    return adding(
      answerOf(await removeResult(null, formOf({ id: result_id }))),
      `It was ${item.title}, ${answerLabel(item)}, for ${nameOf(target.card.person)}${item.source === "STUDENT" ? ", reported by the student" : ""}.`
    );
  },
});

/** One student's card across the reader's programs, for the tools about what it shows of their application. */
async function applicationCard({ user }: ToolContext, studentId: string): Promise<{ card: ResultCardData } | Refusal> {
  const [card] = await resultCards(await resultsPrograms(user), studentId);
  if (!card?.application) return { no: refused("There is no application you can see for this student.", "student_id") };
  if (!card.application.writable) return { no: refused("You can't change that student's application.", "student_id") };
  return { card };
}

const setEntryYear = defineTool({
  name: "set_entry_year",
  title: "Set a student's entry year",
  description:
    "Sets the year of attendance a student's university decisions are for: one year for their whole list, not the year the answers came. For admins of a program that tracks applications, once the student has a university on their list. Nobody is notified.",
  group: "results",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: id("The student."),
      entry_year: z.number().int().nullable().describe("The year they would start university. null clears it."),
    })
    .strict(),
  available: staffOnly,
  run: async (ctx, { student_id, entry_year }) => {
    const target = await applicationCard(ctx, student_id);
    if ("no" in target) return target.no;
    if (!listsUniversities(target.card.lines)) return refused("They have no university on their list yet, so there is no year to set.", "student_id");
    const before = target.card.application?.entryYear ?? null;
    return adding(
      answerOf(await saveEntryYear(null, formOf({ studentProfileId: target.card.profileId, entryYear: entry_year }))),
      before !== null && before !== entry_year && `It was ${before}.`
    );
  },
});

const addPhoto = defineTool({
  name: "add_result_photo",
  title: "Add a photo to a results card",
  description: `Puts a picture dropped at a link from create_upload_link (purpose result_photo) on a student's results card: an offer letter, a score report, the student holding one. The newest is the card's cover. A card holds ${RESULT_PHOTO_LIMIT}. For admins of a program that tracks applications; everybody who reads the application can see it. Nobody is notified.`,
  group: "results",
  kind: "write",
  input: z
    .object({
      student_id: id("The student."),
      upload_id: id("The upload_id from create_upload_link, once get_upload_status says ready."),
    })
    .strict(),
  available: staffOnly,
  run: async (ctx, { student_id, upload_id }) => {
    const target = await applicationCard(ctx, student_id);
    if ("no" in target) return target.no;
    return withUpload(ctx.user.id, upload_id, "result_photo", async (file) =>
      answerOf(await addResultPhoto(formOf({ studentProfileId: target.card.profileId, photo: file })))
    );
  },
});

const getPhoto = defineTool({
  name: "get_result_photo",
  title: "See a photo from a results card",
  description: "One picture from a student's results card: an offer letter, a score report, or the student. Ids are photo_ids in list_results.",
  group: "results",
  kind: "read",
  input: z.object({ photo_id: id("The photo.") }).strict(),
  available: staffOnly,
  run: async ({ user }, { photo_id }) => {
    const photo = await resultPhotoFor(user, photo_id);
    if (!photo) return refused(NOT_FOUND, "photo_id");
    const path = resultPhotoUrl(photo_id);
    if (photo.bytes.byteLength > MAX_IMAGE_BYTES) return link(path, "The picture is too large to show here. Open it on Freshlog:");
    return image(photo.bytes, photo.mimeType, siteUrl(path));
  },
});

const removePhoto = defineTool({
  name: "remove_result_photo",
  title: "Remove a photo from a results card",
  description:
    "Deletes a picture from a student's results card, for good. If it was the cover, the next newest takes its place. For admins of a program that tracks applications. Nobody is notified.",
  group: "results",
  kind: "destructive",
  input: z.object({ student_id: id("The student."), photo_id: id("The photo, from photo_ids in list_results.") }).strict(),
  available: staffOnly,
  run: async (ctx, { student_id, photo_id }) => {
    const target = await applicationCard(ctx, student_id);
    if ("no" in target) return target.no;
    if (!target.card.photoIds.includes(photo_id)) return refused(NOT_FOUND, "photo_id");
    return answerOf(await removeResultPhoto(formOf({ studentProfileId: target.card.profileId, id: photo_id })));
  },
});

export const results: AnyTool[] = [
  listResults,
  saveOne,
  removeOne,
  setEntryYear,
  addPhoto,
  getPhoto,
  removePhoto,
  ...ownResults,
];
