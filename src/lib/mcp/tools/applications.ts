import * as z from "zod";

import {
  addStudentUniversity,
  correctUniversityWords,
  removeApScore,
  removeStudentUniversity,
  saveApplicationSnapshot,
  saveApScore,
  saveSat,
  setEssayStage,
  setPrimaryUniversity,
  setUniversityDecision,
} from "@/lib/actions/applications";
import type { ActionState } from "@/lib/actions/shared";
import { nameOf } from "@/lib/api/v1/sessions";
import {
  DECISION_LABEL,
  DECISIONS,
  ESSAY_STAGE_LABEL,
  ESSAY_STAGES,
  isApSubject,
  isDecision,
  isEssayStage,
  isRound,
  ROUNDS,
  universityKey,
  wordsLabel,
} from "@/lib/applications";
import { data, defineTool, done, formOf, id, NOT_FOUND, pageOf, paging, refused, siteUrl, type AnyTool } from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { notes } from "@/lib/mcp/tools/applications/notes";
import { adding, answerOf, openApplication, opensStudents, PICK_AP } from "@/lib/mcp/tools/applications/shared";
import { applicationRecord } from "@/lib/screens/student-application";

/**
 * A student's university application: scores, essays, universities and decisions.
 *
 * Who reads and who changes one is `applicationAccess`, behind the gate of the
 * student's page (`openApplication`). None of it notifies anybody.
 */

const studentId = id("The student, from list_students or a mentor's own list.");
const stage = z.enum(ESSAY_STAGES);
const round = z.enum(ROUNDS).nullable();
const words = z.number().int().min(0).max(20000);

const getStudentApplication = defineTool({
  name: "get_student_application",
  title: "Read a student's application",
  description:
    "One student's university application: SAT, IELTS, school, GPA, stage of the motivational essay, AP scores, and their universities with round, supplemental word count and stage, and decision (null while waiting). Only for students in a program that tracks applications, for its staff and the mentors who work with the student there. can_change says whether the signed-in person may edit it.",
  group: "applications",
  kind: "read",
  input: z.object({ student_id: studentId }).strict(),
  available: opensStudents,
  run: async ({ user }, { student_id }) => {
    const opened = await openApplication(user, student_id, { change: false });
    if ("no" in opened) return opened.no;
    const { student, access, record } = opened;
    const [application, universities, , canCorrectWords, apScores] = record;
    return data({
      student: { student_id: student.id, name: nameOf(student.user), url: siteUrl(`/students/${student.id}`) },
      sat: application?.sat ?? null,
      ielts: application?.ielts ?? null,
      school: application?.school ?? null,
      gpa: application?.gpa ?? null,
      essay_stage: isEssayStage(application?.essayStage) ? application.essayStage : null,
      ap_scores: apScores.map((row) => ({ ap_score_id: row.id, ap_subject: row.subject, score: row.score })),
      // The primary first, then the others as they were added: the page's order.
      universities: [...universities]
        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
        .map((row) => ({
          student_university_id: row.id,
          university_id: row.university.id,
          name: row.university.name,
          primary: row.isPrimary,
          round: isRound(row.round) ? row.round : null,
          supplemental_words: row.university.supplementalWords,
          supplemental_stage: isEssayStage(row.essayStage) ? row.essayStage : null,
          decision: isDecision(row.decision) ? row.decision : null,
        })),
      can_change: access.write,
      can_correct_word_counts: canCorrectWords,
    });
  },
});

const updateStudentApplication = defineTool({
  name: "update_student_application",
  title: "Update scores, school and essay stage",
  description:
    "Changes a student's SAT, IELTS, school, GPA or the stage of the motivational essay. A field left out stays as it is; null clears it, except the stage, which can be moved but not cleared. AP scores have save_ap_score. The answer gives each old value beside the new. Nobody is notified.",
  group: "applications",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: studentId,
      sat: z.number().int().min(400).max(1600).multipleOf(10).nullable().optional().describe("SAT total, 400 to 1600 in tens."),
      ielts: z.number().min(0).max(9).multipleOf(0.5).nullable().optional().describe("IELTS band, 0 to 9 in halves."),
      school: z.string().trim().min(1).max(120).nullable().optional().describe("Their school."),
      gpa: z.string().trim().min(1).max(20).nullable().optional().describe('GPA as their school writes it: "3.9", "4.8 of 5", "96%".'),
      essay_stage: stage.optional().describe("Where the motivational essay is now."),
    })
    .strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, essay_stage, ...given }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    const { student, record } = opened;
    const [now] = record;
    const { sat, ielts, school, gpa } = given;

    const steps: Step[] = [];
    if (sat !== undefined && [ielts, school, gpa].every((value) => value === undefined)) {
      steps.push(() => saveSat(null, formOf({ studentProfileId: student.id, sat })));
    } else if (Object.values(given).some((value) => value !== undefined)) {
      // The action clears whatever the form leaves blank, so it is sent the
      // record as it stands with what was given on top.
      const keep = <T>(value: T | null | undefined, current: T | null | undefined) => (value === undefined ? current : value);
      steps.push(() =>
        saveApplicationSnapshot(
          null,
          formOf({
            studentProfileId: student.id,
            sat: keep(sat, now?.sat),
            ielts: keep(ielts, now?.ielts),
            school: keep(school, now?.school),
            gpa: keep(gpa, now?.gpa),
          })
        )
      );
    }
    if (essay_stage) {
      steps.push(async () =>
        named(
          await setEssayStage(null, formOf({ studentProfileId: student.id, target: "essay", stage: essay_stage })),
          `Motivational essay: ${ESSAY_STAGE_LABEL[essay_stage]}.`
        )
      );
    }
    const answer = await inTurn(steps);
    const [after] = await applicationRecord(user, student, opened.access);
    return withLines(
      answer,
      whatChanged([
        ["SAT", now?.sat, after?.sat],
        ["IELTS", now?.ielts, after?.ielts],
        ["School", now?.school, after?.school],
        ["GPA", now?.gpa, after?.gpa],
        ["Motivational essay", stageName(now?.essayStage), stageName(after?.essayStage)],
      ])
    );
  },
});

const stageName = (value: string | null | undefined) => (isEssayStage(value) ? ESSAY_STAGE_LABEL[value] : null);

type Step = () => Promise<ActionState>;

/** An action that worked without a word, with words for it. */
const named = (state: ActionState, message: string): ActionState => (state?.ok ? { ...state, message } : state);

/**
 * Several of the page's own saves for one call. Everything that can be checked
 * is checked before the first, so a refusal half way means somebody else
 * changed the record meanwhile: what was done is said with what was not.
 */
async function inTurn(steps: readonly Step[]) {
  if (steps.length === 0) return refused("Say what to change.");
  const said: string[] = [];
  for (const step of steps) {
    const state = await step();
    if (state && !state.ok && said.length > 0) return done(`${said.join(" ")} The rest was not done: ${state.error}`);
    const result = answerOf(state, "Saved.");
    if (result.isError) return result;
    said.push(...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])));
  }
  return done(said.join(" "));
}

const listKnownUniversities = defineTool({
  name: "list_known_universities",
  title: "List the universities to pick from",
  description:
    "The shared list of universities, each with the total word count of its supplemental essays, for adding one to a student's list with add_student_university. on_their_list marks those the student already has.",
  group: "applications",
  keywords: "college",
  kind: "read",
  input: z
    .object({
      student_id: id("The student the university is for. The signed-in person must be able to change their application."),
      search: z.string().trim().max(120).optional().describe("Part of the name. Leave out for all of them."),
      ...paging(100, 50),
    })
    .strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, search, limit, offset }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    const [, rows, known] = opened.record;
    const taken = new Set(rows.map((row) => row.university.id));
    // Every word somewhere in the name, as the form's own box finds one.
    const parts = universityKey(search ?? "").split(" ").filter(Boolean);
    const found = known.filter((u) => parts.every((part) => u.name.toLowerCase().includes(part)));
    const { items, total, next_offset } = pageOf(found, { limit, offset });
    return data({
      universities: items.map((u) => ({
        university_id: u.id,
        name: u.name,
        supplemental_words: u.supplementalWords,
        on_their_list: taken.has(u.id),
      })),
      total,
      next_offset,
    });
  },
});

const addUniversity = defineTool({
  name: "add_student_university",
  title: "Add a university to a student's list",
  description:
    "Puts a university on a student's list: one from list_known_universities by university_id, or a new one by new_name with supplemental_words, which adds it to the shared list for everybody. A new_name already in the shared list is that university, with its saved word count. Making it the primary choice takes the old primary's place, and the old one loses its round. Nobody is notified.",
  group: "applications",
  keywords: "college",
  kind: "write",
  input: z
    .object({
      student_id: studentId,
      university_id: id("One from the shared list. Send this or new_name.").optional(),
      new_name: z.string().trim().min(2).max(120).optional().describe("The full name of a university that isn't in the shared list yet."),
      supplemental_words: words
        .optional()
        .describe("For a new university: the total word count of its supplemental essays, 0 if it asks for none."),
      primary: z.boolean().describe("Whether this is their primary choice. The website suggests true for the first one on a list."),
      round: round.optional().describe("For the primary only: ED, REA or EA. Leave out for none."),
    })
    .strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, university_id, new_name, supplemental_words, primary, round: asked }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    if ((university_id === undefined) === (new_name === undefined)) return refused("Send university_id or new_name, one of the two.");
    if (asked && !primary) return refused("Only their primary choice has a round.", "round");
    const { student, record } = opened;
    const [, rows, known] = record;

    // A name somebody saved before is a pick from the list, as in the form, so
    // nobody is asked for a count that is already there.
    const saved = new_name && supplemental_words === undefined ? known.find((u) => universityKey(u.name) === universityKey(new_name)) : undefined;
    const before = primary ? rows.find((row) => row.isPrimary) : undefined;
    return adding(
      answerOf(
        await addStudentUniversity(
          null,
          formOf({
            studentProfileId: student.id,
            universityId: university_id ?? saved?.id ?? "new",
            newName: new_name,
            words: supplemental_words,
            primary,
            round: asked,
          })
        )
      ),
      before && `${before.university.name} is no longer the primary choice${before.round ? ` and lost its round (${before.round})` : ""}.`
    );
  },
});

const updateUniversity = defineTool({
  name: "update_student_university",
  title: "Update one university on a student's list",
  description:
    "For one university on a student's list: records its decision, moves its supplemental essays to a stage, makes it the primary choice, or sets the primary's round. A field left out stays as it is. Making one the primary takes the old primary's place, and the old one loses its round. Nobody is notified.",
  group: "applications",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: studentId,
      student_university_id: id("The university on their list, from get_student_application."),
      decision: z.enum(DECISIONS).nullable().optional().describe("What it answered. null puts it back to waiting."),
      essay_stage: stage.optional().describe("Where its supplemental essays are now. Not for a university that asks for none."),
      primary: z.literal(true).optional().describe("true makes it their primary choice. To take that away, make another one the primary."),
      round: round.optional().describe("For the primary choice only: ED, REA or EA. null for none."),
    })
    .strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, student_university_id, decision, essay_stage, primary, round: asked }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    const { student, record } = opened;
    const row = record[1].find((r) => r.id === student_university_id);
    if (!row) return refused("That university isn't on their list.", "student_university_id");
    const { name } = row.university;
    if (essay_stage && row.university.supplementalWords === 0) return refused(`${name} asks for no supplemental essays.`, "essay_stage");
    if (asked !== undefined && !primary && !row.isPrimary) {
      return refused(`Only their primary choice has a round. Send primary: true as well to make ${name} the primary.`, "round");
    }

    const about = { studentProfileId: student.id, id: row.id };
    const steps: Step[] = [];
    // "" is waiting, to the action.
    if (decision !== undefined) steps.push(() => setUniversityDecision(null, formOf({ ...about, decision: decision ?? "" })));
    if (primary || asked !== undefined) {
      // The action takes a missing round for none, so the primary's own is sent back.
      const keeps = row.isPrimary && isRound(row.round) ? row.round : null;
      const before = record[1].find((r) => r.isPrimary && r.id !== row.id);
      const lost = before && ` ${before.university.name} no longer is${before.round ? `, and lost its round (${before.round})` : ""}.`;
      steps.push(async () => {
        const state = await setPrimaryUniversity(null, formOf({ ...about, round: asked === undefined ? keeps : asked }));
        return state?.ok && lost ? { ...state, message: `${state.message}${lost}` } : state;
      });
    }
    if (essay_stage) {
      steps.push(async () =>
        named(
          await setEssayStage(null, formOf({ studentProfileId: student.id, target: row.id, stage: essay_stage })),
          `${name} supplementals: ${ESSAY_STAGE_LABEL[essay_stage]}.`
        )
      );
    }
    const answer = await inTurn(steps);
    const after = (await applicationRecord(user, student, opened.access))[1].find((r) => r.id === row.id);
    if (!after) return answer;
    const decided = (value: string | null) => (isDecision(value) ? DECISION_LABEL[value] : "Waiting");
    return withLines(
      answer,
      whatChanged([
        ["Decision", decided(row.decision), decided(after.decision)],
        ["Round", row.round, after.round],
        ["Supplementals", stageName(row.essayStage), stageName(after.essayStage)],
      ])
    );
  },
});

const removeUniversity = defineTool({
  name: "remove_student_university",
  title: "Take a university off a student's list",
  description:
    "Takes a university off a student's list, with its round, decision and the stage of its supplemental essays, which are not kept. The university stays in the shared list. Nobody is notified.",
  group: "applications",
  kind: "destructive",
  input: z
    .object({ student_id: studentId, student_university_id: id("The university on their list, from get_student_application.") })
    .strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, student_university_id }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    return answerOf(await removeStudentUniversity(null, formOf({ studentProfileId: opened.student.id, id: student_university_id })));
  },
});

const correctWordCount = defineTool({
  name: "correct_university_word_count",
  title: "Correct a university's word count",
  description:
    "Corrects the total word count of a university's supplemental essays. It is the university's own figure, so it changes for EVERY student who lists it, not only the one named. Only an admin of a program that tracks applications can. Nobody is notified.",
  group: "applications",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: id("A student who has the university on their list."),
      university_id: id("The university, from get_student_application."),
      supplemental_words: words.describe("The total word count, 0 if it asks for no supplemental essays."),
    })
    .strict(),
  available: ({ facts }) => facts.isStaff(),
  run: async ({ user }, { student_id, university_id, supplemental_words }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    const row = opened.record[1].find((r) => r.university.id === university_id);
    if (!row) return refused("That university isn't on their list.", "university_id");
    const before = row.university.supplementalWords;
    return adding(
      answerOf(await correctUniversityWords(null, formOf({ universityId: university_id, words: supplemental_words }))),
      before !== supplemental_words && `It was: ${wordsLabel(before).toLowerCase()}.`
    );
  },
});

const saveAp = defineTool({
  name: "save_ap_score",
  title: "Record an AP score",
  description:
    "Records a student's score in one AP exam. There is one score per subject, so a retake replaces the one before. Nobody is notified.",
  group: "applications",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      student_id: studentId,
      ap_subject: z.string().trim().max(60).describe('The subject as College Board names it, without "AP": "Calculus BC".'),
      score: z.number().int().min(1).max(5).describe("1 to 5."),
    })
    .strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, ap_subject, score }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    if (!isApSubject(ap_subject)) return refused(PICK_AP, "ap_subject");
    return answerOf(await saveApScore(null, formOf({ studentProfileId: opened.student.id, subject: ap_subject, score })));
  },
});

const removeAp = defineTool({
  name: "remove_ap_score",
  title: "Remove an AP score",
  description: "Takes one AP score off a student's application and results. It is not kept. Nobody is notified.",
  group: "applications",
  kind: "destructive",
  input: z.object({ student_id: studentId, ap_score_id: id("The score, from get_student_application.") }).strict(),
  available: opensStudents,
  run: async ({ user }, { student_id, ap_score_id }) => {
    const opened = await openApplication(user, student_id, { change: true });
    if ("no" in opened) return opened.no;
    const row = opened.record[4].find((ap) => ap.id === ap_score_id);
    if (!row) return refused(NOT_FOUND, "ap_score_id");
    return adding(
      answerOf(await removeApScore(null, formOf({ studentProfileId: opened.student.id, id: row.id }))),
      `It was AP ${row.subject}, ${row.score}.`
    );
  },
});

export const applications: AnyTool[] = [
  getStudentApplication,
  updateStudentApplication,
  listKnownUniversities,
  addUniversity,
  updateUniversity,
  removeUniversity,
  correctWordCount,
  saveAp,
  removeAp,
  ...notes,
];
