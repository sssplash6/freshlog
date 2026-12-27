import "server-only";

import { apiAvatarPath } from "@/lib/api/v1/account";
import { nameOf } from "@/lib/api/v1/sessions";
import type {
  ApiOwnResults,
  ApiResultCard,
  ApiResultLine,
  ApiResults,
  ApiStudentResults,
  ResultsVocab,
} from "@/lib/api/v1/types";
import { AP_SUBJECTS } from "@/lib/applications";
import { ROLES } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import {
  CATEGORY_HINT,
  CATEGORY_LABEL,
  EXAM_LABEL,
  EXAMS,
  OUTCOMES,
  RESULT_CATEGORIES,
  answerLabel,
  attendanceYears,
  defaultAttendanceYear,
  isLoss,
  isResultCategory,
  isWin,
  outcomeLabel,
  type ResultCategory,
  type ResultLine,
} from "@/lib/result-kinds";
import { reportPrograms, resultCards, resultsPrograms, type ResultCardData, type ResultsProgram } from "@/lib/results";
import {
  NO_FIGURE,
  boardCards,
  boardOrder,
  boardPrograms,
  figureFor,
  statsFor,
  universityTotals,
} from "@/lib/results-board";
import type { User } from "@/generated/prisma/client";

/**
 * Results for the freshlog app: the website's Results page (`/results`), one
 * student's card on it, and a student's own Your results (`/student/results`),
 * read by the same readers with the same rules (lib/results.ts) and the same
 * arithmetic (lib/results-board.ts). The words are the website's.
 */

/** Where a photo on a Results card is served to the app, under the bearer. */
export const resultPhotoPath = (id: string) => `/api/v1/result-photos/${id}`;

/** The words a result form offers (`ResultsVocab`), with the years as of `now`. */
export function resultsVocab(now: Date = new Date()): ResultsVocab {
  const outcomes = (c: Exclude<ResultCategory, "EXAM">) =>
    OUTCOMES[c].map((value) => ({ value, label: outcomeLabel(c, value) }));
  return {
    categories: RESULT_CATEGORIES.map((value) => ({ value, label: CATEGORY_LABEL[value], hint: CATEGORY_HINT[value] })),
    outcomes: { UNIVERSITY: outcomes("UNIVERSITY"), RESEARCH: outcomes("RESEARCH"), EXTRACURRICULAR: outcomes("EXTRACURRICULAR") },
    exams: EXAMS.map((value) => ({ value, label: EXAM_LABEL[value] })),
    apSubjects: [...AP_SUBJECTS],
    years: attendanceYears(now),
    defaultYear: defaultAttendanceYear(now),
  };
}

/** The chip's colour, as the board's `chipTone`: good news, an answer that still needs something, or quiet. */
function toneOf(line: Pick<ResultLine, "outcome">): ApiResultLine["tone"] {
  if (isWin(line.outcome)) return "good";
  if (line.outcome == null || isLoss(line.outcome)) return "neutral";
  return "attention";
}

/** One line of a card, with what its controls act on and whether this reader may use them (the board's `Line`). */
function apiLine(line: ResultLine, card: ResultCardData, writable: ReadonlySet<string>): ApiResultLine {
  const first = line.items[0];
  const ofApplication = first.source === "LIST" || first.source === "SAT" || first.source === "AP";
  // A student's report folded under staff's own entry: still theirs to read.
  const report = line.items.find((i) => i.source === "STUDENT" && i !== first);
  return {
    key: line.key,
    category: line.category,
    title: line.title,
    detail: line.detail,
    outcome: line.outcome,
    score: line.score,
    year: line.year,
    fullAid: line.fullAid,
    link: line.link,
    testimonial: line.testimonial,
    reported: line.reported,
    answer: answerLabel(line),
    tone: toneOf(line),
    report: report
      ? `The student reported ${answerLabel({ ...line, outcome: report.outcome, score: report.score }).toLowerCase()}${report.year != null ? `, for ${report.year}` : ""}.`
      : null,
    first: {
      id: first.id,
      source: first.source,
      programId: first.programId,
      title: first.title,
      detail: first.detail,
      outcome: first.outcome,
      score: first.score,
      year: first.year,
      fullAid: first.fullAid,
      link: first.link,
      primary: !!first.isPrimary,
    },
    editable: ofApplication ? !!card.application?.writable : writable.has(first.programId),
  };
}

/**
 * A card as the board builds it (`ResultCard` there) and draws its front:
 * `inView` the programs on the board, `focus` what its filters asked for.
 */
function apiCard(
  card: ResultCardData,
  inView: readonly ResultsProgram[],
  focus: { category: ResultCategory | null; year: number | null }
): ApiResultCard {
  const names = new Map(inView.map((p) => [p.id, p]));
  const own = card.programIds.flatMap((id) => names.get(id) ?? []);
  const addIn = own.filter((p) => p.writable).map((p) => ({ id: p.id, name: p.name, categories: p.categories }));
  const writable = new Set(addIn.map((p) => p.id));
  const categories = RESULT_CATEGORIES.filter((c) => own.some((p) => p.categories.includes(c)));
  const inFocus = (line: ResultLine) =>
    (focus.category == null || line.category === focus.category) && (focus.year == null || line.year === focus.year);
  return {
    student: {
      id: card.profileId,
      userId: card.person.id,
      name: nameOf(card.person),
      avatarPath: apiAvatarPath(card.person),
    },
    program: inView.length > 1 ? own.map((p) => p.name).join(", ") : null,
    lines: card.lines.map((line) => apiLine(line, card, writable)),
    categories,
    addIn,
    application: card.application
      ? {
          entryYear: card.application.entryYear,
          writable: card.application.writable,
          onList: card.lines.some((l) => l.items.some((i) => i.source === "LIST")),
        }
      : null,
    photos: card.photoIds.map(resultPhotoPath),
    // The news, with what the filters asked for first.
    news: card.lines
      .filter((l) => isWin(l.outcome))
      .sort((a, b) => Number(inFocus(b)) - Number(inFocus(a)))
      .map((l) => ({ title: l.title, year: l.year })),
    waiting: card.lines.filter((l) => l.category === "UNIVERSITY" && l.outcome == null).length,
    figures: categories.map((c) => {
      const figure = figureFor(c, card.lines);
      return { label: figure.label, value: figure.value === NO_FIGURE ? null : figure.value };
    }),
  };
}

/**
 * The website's Results page for `user`, filtered as its URL would be; null
 * where the page is not theirs (no program they read records results).
 */
export async function resultsBoardFor(
  user: User,
  params: { program: string | null; category: string | null; year: string | null }
): Promise<ApiResults | null> {
  const all = await resultsPrograms(user);
  if (all.length === 0) return null;
  const { picked, inView, kinds, kind } = boardPrograms(all, params);
  const everyone = await resultCards(inView);
  const { years, year, asked, inYear, cards, lines } = boardCards(everyone, kind, params.year);
  const stats = cards.length > 0 ? statsFor(cards, lines, kind ? [kind] : kinds).slice(0, 4) : [];
  const byUniversity = kind == null || kind === "UNIVERSITY" ? universityTotals(lines) : [];
  return {
    programs: all.map((p) => ({ id: p.id, name: p.name, archived: p.archived })),
    program: picked?.id ?? null,
    subtitle: picked ? picked.name : inView.length === 1 ? inView[0].name : "All programs",
    kinds: [
      { value: null, label: "All", count: inYear.length },
      ...kinds.map((k) => ({
        value: k,
        label: CATEGORY_LABEL[k],
        count: inYear.filter((c) => c.lines.some((l) => asked(l, k))).length,
      })),
    ],
    kind,
    years,
    year,
    stats: stats.map((s) => ({ label: s.label, value: s.value === NO_FIGURE ? null : s.value, hint: s.hint ?? null })),
    everyone: everyone.length,
    cards: boardOrder(cards, asked).map((c) => apiCard(c, inView, { category: kind, year })),
    byUniversity: byUniversity.map((t) => ({
      name: t.name,
      applied: t.applied,
      admitted: t.ADMITTED,
      waitlisted: t.WAITLISTED,
      deferred: t.DEFERRED,
      rejected: t.REJECTED,
      waiting: t.waiting,
    })),
  };
}

/** The programs of a student's own (a visit is not one) whose results `user` reads. */
async function readsResultsOf(user: User, studentId: string): Promise<ResultsProgram[]> {
  const profile = await prisma.studentProfile.findUnique({
    where: { id: studentId },
    select: { enrollments: { where: { exchangeId: null }, select: { programId: true } } },
  });
  if (!profile) return [];
  const own = new Set(profile.enrollments.map((e) => e.programId));
  return (await resultsPrograms(user)).filter((p) => own.has(p.id));
}

/** Whether `user` reads this student's results: `AdminStudent.results`. */
export async function readsStudentResults(user: User, studentId: string): Promise<boolean> {
  return (await readsResultsOf(user, studentId)).length > 0;
}

/** One student's card, as the board draws it, with the form's words; null where `user` reads none of their results. */
export async function studentResultsFor(user: User, studentId: string): Promise<ApiStudentResults | null> {
  const programs = await readsResultsOf(user, studentId);
  const [card] = await resultCards(programs, studentId);
  if (!card) return null;
  return { card: apiCard(card, programs, { category: null, year: null }), vocab: resultsVocab() };
}

/**
 * The website's Your results for a student: where they may report and what
 * they have sent. Null for anybody else, and for a student none of whose
 * programs asks (the page's 404).
 */
export async function ownResultsFor(user: User): Promise<ApiOwnResults | null> {
  if (user.role !== ROLES.STUDENT) return null;
  const own = await reportPrograms(user.id);
  if (!own || own.programs.length === 0) return null;
  const sent = await prisma.studentResult.findMany({
    where: { studentId: own.profileId, byStudent: true },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      category: true,
      title: true,
      detail: true,
      outcome: true,
      score: true,
      attendanceYear: true,
      fullAid: true,
      testimonial: true,
      program: { select: { name: true } },
    },
  });
  return {
    programs: own.programs,
    sent: sent.flatMap((r) =>
      isResultCategory(r.category)
        ? [
            {
              id: r.id,
              category: r.category,
              title: r.title,
              detail: r.detail,
              outcome: r.outcome,
              score: r.score,
              answer: answerLabel({ category: r.category, outcome: r.outcome, score: r.score }),
              attendanceYear: r.attendanceYear,
              fullAid: r.fullAid,
              testimonial: r.testimonial,
              program: own.programs.length > 1 ? r.program.name : null,
            },
          ]
        : []
    ),
    vocab: resultsVocab(),
  };
}
