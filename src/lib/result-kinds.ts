/**
 * Results: the kinds there are, what each can answer, and how the rows about
 * one student become the lines on their card.
 *
 * No `server-only`: the forms and the board read the same vocabulary the
 * actions check against.
 *
 * A result is a university's answer, an exam score, a publication, or an
 * extra-curricular acceptance or award. Each program says which of the four it
 * records, and which of those its students may report themselves
 * (`Program.resultCategories`, `Program.studentResultCategories`).
 */

import {
  AP_SUBJECTS,
  DECISIONS,
  isApSubject,
  parseIelts,
  parseSat,
  ieltsLabel,
  universityKey,
} from "@/lib/applications";

export const RESULT_CATEGORIES = ["UNIVERSITY", "EXAM", "RESEARCH", "EXTRACURRICULAR"] as const;
export type ResultCategory = (typeof RESULT_CATEGORIES)[number];

/** The short name: a filter, a block's heading, a column. */
export const CATEGORY_LABEL: Record<ResultCategory, string> = {
  UNIVERSITY: "University",
  EXAM: "Exams",
  RESEARCH: "Research",
  EXTRACURRICULAR: "Extra-curricular",
};

/** What the category holds, for the settings row and the student's form. */
export const CATEGORY_HINT: Record<ResultCategory, string> = {
  UNIVERSITY: "An admission, a waitlist, a deferral or a rejection",
  EXAM: "SAT, AP, IELTS and other exam scores",
  RESEARCH: "A paper published in or sent to a journal",
  EXTRACURRICULAR: "A program or competition, such as YYGS or UWC",
};

export function isResultCategory(value: unknown): value is ResultCategory {
  return typeof value === "string" && (RESULT_CATEGORIES as readonly string[]).includes(value);
}

/** A program's stored list, in the fixed order, with anything unknown dropped. */
export function parseCategories(stored: string | null | undefined): ResultCategory[] {
  const set = new Set((stored ?? "").split(",").map((c) => c.trim()));
  return RESULT_CATEGORIES.filter((c) => set.has(c));
}

export function storeCategories(categories: readonly ResultCategory[]): string {
  return RESULT_CATEGORIES.filter((c) => categories.includes(c)).join(",");
}

/**
 * What a result can answer, per category. An exam has no outcome — its answer
 * is the score. A rejection is in every list on purpose: a result that could
 * only be good news would not be the record of what happened.
 */
export const OUTCOMES = {
  UNIVERSITY: DECISIONS,
  EXAM: [] as readonly string[],
  RESEARCH: ["PUBLISHED", "ACCEPTED", "SUBMITTED", "REJECTED"],
  EXTRACURRICULAR: ["ADMITTED", "AWARD", "WAITLISTED", "REJECTED"],
} as const satisfies Record<ResultCategory, readonly string[]>;

const OUTCOME_LABELS: Record<ResultCategory, Record<string, string>> = {
  UNIVERSITY: {
    ADMITTED: "Admitted",
    WAITLISTED: "Waitlisted",
    DEFERRED: "Deferred",
    REJECTED: "Rejected",
  },
  EXAM: {},
  RESEARCH: {
    PUBLISHED: "Published",
    ACCEPTED: "Accepted",
    SUBMITTED: "Under review",
    REJECTED: "Rejected",
  },
  EXTRACURRICULAR: {
    ADMITTED: "Accepted",
    AWARD: "Award",
    WAITLISTED: "Waitlisted",
    REJECTED: "Not accepted",
  },
};

export function outcomeLabel(category: ResultCategory, outcome: string): string {
  return OUTCOME_LABELS[category][outcome] ?? outcome;
}

export function isOutcome(category: ResultCategory, value: unknown): value is string {
  return typeof value === "string" && (OUTCOMES[category] as readonly string[]).includes(value);
}

/** Good news: an offer, an acceptance, an award, a publication. */
const WINS = new Set(["ADMITTED", "AWARD", "PUBLISHED", "ACCEPTED"]);
/** Closed without it. */
const LOSSES = new Set(["REJECTED"]);

export function isWin(outcome: string | null): boolean {
  return outcome != null && WINS.has(outcome);
}

export function isLoss(outcome: string | null): boolean {
  return outcome != null && LOSSES.has(outcome);
}

/** Which categories carry a year of attendance. */
export function hasYear(category: ResultCategory): boolean {
  return category === "UNIVERSITY" || category === "EXTRACURRICULAR";
}

/**
 * The years a result may be for: a few behind, for results entered late, and
 * far enough ahead for a tenth-grader's summer program. Newest first.
 */
export function attendanceYears(now: Date = new Date()): number[] {
  const last = now.getUTCFullYear() + 5;
  return Array.from({ length: 12 }, (_, i) => last - i);
}

/**
 * The year an answer arriving now is most likely for: this autumn's intake
 * until the summer, next year's from September — when Early Decision opens.
 */
export function defaultAttendanceYear(now: Date = new Date()): number {
  return now.getUTCFullYear() + (now.getUTCMonth() >= 8 ? 1 : 0);
}

/** The exams the form offers by name. "OTHER" is typed. */
export const EXAMS = ["SAT", "AP", "IELTS", "TOEFL", "DUOLINGO", "ACT", "OTHER"] as const;
export type Exam = (typeof EXAMS)[number];

export const EXAM_LABEL: Record<Exam, string> = {
  SAT: "SAT",
  AP: "AP",
  IELTS: "IELTS",
  TOEFL: "TOEFL",
  DUOLINGO: "Duolingo English Test",
  ACT: "ACT",
  OTHER: "Another exam",
};

export function isExam(value: unknown): value is Exam {
  return typeof value === "string" && (EXAMS as readonly string[]).includes(value);
}

/** Which exam a stored title is, to refill the form that edits it. */
export function examOf(title: string): { exam: Exam; subject: string } {
  if (title.startsWith("AP ") && isApSubject(title.slice(3))) return { exam: "AP", subject: title.slice(3) };
  const named = EXAMS.find((e) => e !== "OTHER" && e !== "AP" && EXAM_LABEL[e] === title);
  return { exam: named ?? "OTHER", subject: "" };
}

type Parsed<T> = { value: T } | { error: string; field: string };

function text(raw: FormDataEntryValue | null): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

function required(raw: FormDataEntryValue | null, field: string, label: string, max: number): Parsed<string> {
  const value = text(raw);
  if (value === "") return { error: `${label} is needed.`, field };
  if (value.length > max) return { error: `${label} is too long — ${max} characters at most.`, field };
  return { value };
}

function optional(raw: FormDataEntryValue | null, field: string, label: string, max: number): Parsed<string | null> {
  const value = text(raw);
  if (value === "") return { value: null };
  if (value.length > max) return { error: `${label} is too long — ${max} characters at most.`, field };
  return { value };
}

/** What a result form sends, checked, in the shape the row stores. */
export type ResultFields = {
  category: ResultCategory;
  title: string;
  titleKey: string;
  detail: string | null;
  outcome: string | null;
  score: string | null;
  attendanceYear: number | null;
  fullAid: boolean;
  link: string | null;
};

export const TESTIMONIAL_MAX = 1200;

/** A few words from the student. Line breaks are theirs to keep. */
export function parseTestimonial(raw: FormDataEntryValue | null): Parsed<string | null> {
  const value = String(raw ?? "").trim().replace(/\n{3,}/g, "\n\n");
  if (value === "") return { value: null };
  if (value.length > TESTIMONIAL_MAX) {
    return { error: `Keep it under ${TESTIMONIAL_MAX} characters.`, field: "testimonial" };
  }
  return { value };
}

function parseLink(raw: FormDataEntryValue | null): Parsed<string | null> {
  const value = String(raw ?? "").trim();
  if (value === "") return { value: null };
  if (value.length > 300 || !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(value)) {
    return { error: "Paste the whole link, starting with https://", field: "link" };
  }
  return { value };
}

function parseYear(raw: FormDataEntryValue | null, now: Date): Parsed<number> {
  const value = Number(String(raw ?? "").trim());
  if (!attendanceYears(now).includes(value)) {
    return { error: "Pick the year of attendance.", field: "attendanceYear" };
  }
  return { value };
}

function parseExam(formData: FormData): Parsed<{ title: string; score: string }> {
  const exam = String(formData.get("exam") ?? "");
  if (!isExam(exam)) return { error: "Pick the exam.", field: "exam" };
  const raw = formData.get("score");

  if (exam === "SAT") {
    const sat = parseSat(raw);
    if ("error" in sat) return { error: sat.error, field: "score" };
    if (sat.value === null) return { error: "Enter the SAT score.", field: "score" };
    return { value: { title: "SAT", score: String(sat.value) } };
  }
  if (exam === "AP") {
    const subject = String(formData.get("subject") ?? "");
    if (!isApSubject(subject)) return { error: "Pick the AP subject.", field: "subject" };
    if (!/^[1-5]$/.test(text(raw))) return { error: "An AP score is a whole number from 1 to 5.", field: "score" };
    return { value: { title: `AP ${subject}`, score: text(raw) } };
  }
  if (exam === "IELTS") {
    const band = parseIelts(raw);
    if ("error" in band) return { error: band.error, field: "score" };
    if (band.value === null) return { error: "Enter the IELTS band.", field: "score" };
    return { value: { title: "IELTS", score: ieltsLabel(band.value) } };
  }

  const score = required(raw, "score", "The score", 20);
  if ("error" in score) return score;
  if (exam !== "OTHER") return { value: { title: EXAM_LABEL[exam], score: score.value } };
  const name = required(formData.get("title"), "title", "The exam's name", 60);
  if ("error" in name) return name;
  return { value: { title: name.value, score: score.value } };
}

/**
 * Read a result out of a form, whoever filled it in. The same checks for an
 * admin's entry and a student's report: the two write the same row.
 */
export function parseResultFields(formData: FormData, now: Date = new Date()): Parsed<ResultFields> {
  const category = String(formData.get("category") ?? "");
  if (!isResultCategory(category)) return { error: "Pick the kind of result.", field: "category" };

  const link = parseLink(formData.get("link"));
  if ("error" in link) return link;

  if (category === "EXAM") {
    const exam = parseExam(formData);
    if ("error" in exam) return exam;
    return {
      value: {
        category,
        title: exam.value.title,
        titleKey: universityKey(exam.value.title),
        detail: null,
        outcome: null,
        score: exam.value.score,
        attendanceYear: null,
        fullAid: false,
        link: link.value,
      },
    };
  }

  const NAMES: Record<Exclude<ResultCategory, "EXAM">, [title: string, detail: string]> = {
    UNIVERSITY: ["The university's name", "The major"],
    RESEARCH: ["The journal's name", "The paper's title"],
    EXTRACURRICULAR: ["The program or competition's name", "The detail"],
  };
  const title = required(formData.get("title"), "title", NAMES[category][0], 120);
  if ("error" in title) return title;
  const detail = optional(formData.get("detail"), "detail", NAMES[category][1], 200);
  if ("error" in detail) return detail;
  const outcome = String(formData.get("outcome") ?? "");
  if (!isOutcome(category, outcome)) return { error: "Pick what the answer was.", field: "outcome" };

  let attendanceYear: number | null = null;
  if (hasYear(category)) {
    const year = parseYear(formData.get("attendanceYear"), now);
    if ("error" in year) return year;
    attendanceYear = year.value;
  }

  return {
    value: {
      category,
      title: title.value,
      titleKey: universityKey(title.value),
      detail: detail.value,
      outcome,
      score: null,
      attendanceYear,
      // Aid is a fact about an offer; a rejection carries none.
      fullAid: category === "UNIVERSITY" && outcome === "ADMITTED" && formData.get("fullAid") === "on",
      link: link.value,
    },
  };
}

// ── From rows to the lines on a card ───────────────────────────────────────

/**
 * Where one fact about a result was written. LIST, SAT and AP are the
 * application's own (a program that tracks applications); STAFF and STUDENT are
 * `StudentResult` rows. In that order when two of them are about one thing:
 * what staff recorded stands over what the student reported.
 */
export const SOURCES = ["LIST", "SAT", "AP", "STAFF", "STUDENT"] as const;
export type ResultSource = (typeof SOURCES)[number];

export type ResultItem = {
  /** The row's id — a StudentUniversity, a StudentApScore, a StudentResult; "sat" for the SAT. */
  id: string;
  source: ResultSource;
  programId: string;
  category: ResultCategory;
  title: string;
  detail: string | null;
  /** Null on a university still waiting, and on every exam. */
  outcome: string | null;
  score: string | null;
  year: number | null;
  fullAid: boolean;
  link: string | null;
  testimonial: string | null;
  /** The student's first choice, on a LIST item. */
  isPrimary?: boolean;
};

/**
 * One thing a student got, as the card draws it: the items about it folded
 * into one line. Harvard on the university list, still waiting, and the
 * student's own report that Harvard admitted them are ONE line that says
 * admitted — counted once, and marked as the student's word until staff
 * record it too.
 */
export type ResultLine = {
  key: string;
  category: ResultCategory;
  title: string;
  detail: string | null;
  outcome: string | null;
  score: string | null;
  year: number | null;
  fullAid: boolean;
  link: string | null;
  testimonial: string | null;
  /** The answer on this line is the student's own report, not staff's entry. */
  reported: boolean;
  /** Every item behind the line, the one that stands first. */
  items: ResultItem[];
};

const CATEGORY_ORDER = Object.fromEntries(RESULT_CATEGORIES.map((c, i) => [c, i])) as Record<ResultCategory, number>;

/** Good news first, then what is still open, then what closed. */
function standing(line: Pick<ResultLine, "outcome" | "score">): number {
  if (isWin(line.outcome) || line.score != null) return 0;
  if (line.outcome == null) return 2;
  return isLoss(line.outcome) ? 3 : 1;
}

export function mergeResults(items: readonly ResultItem[]): ResultLine[] {
  const groups = new Map<string, ResultItem[]>();
  for (const item of items) {
    const key = `${item.category}:${universityKey(item.title)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const lines: ResultLine[] = [];
  for (const [key, group] of groups) {
    const ordered = [...group].sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source));
    const first = ordered[0];
    // The answer comes from the first item that has one, so a university
    // still waiting on the list takes the answer a report gives it.
    const answer = ordered.find((i) => i.outcome != null || i.score != null) ?? first;
    const pick = <K extends "detail" | "year" | "link" | "testimonial">(field: K) =>
      ordered.find((i) => i[field] != null)?.[field] ?? null;
    lines.push({
      key,
      category: first.category,
      title: first.title,
      detail: pick("detail"),
      outcome: answer.outcome,
      score: answer.score,
      year: pick("year"),
      fullAid: ordered.some((i) => i.fullAid),
      link: pick("link"),
      testimonial: pick("testimonial"),
      reported: answer.source === "STUDENT",
      items: ordered,
    });
  }

  return lines.sort(
    (a, b) =>
      CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
      standing(a) - standing(b) ||
      a.title.localeCompare(b.title)
  );
}

/** A line's answer in a word or a number: "Admitted", "1520", "Waiting". */
export function answerLabel(line: Pick<ResultLine, "category" | "outcome" | "score">): string {
  if (line.score != null) return line.score;
  if (line.outcome != null) return outcomeLabel(line.category, line.outcome);
  return "Waiting";
}

/** The SAT a set of lines holds, as a number, or null. */
export function satOf(lines: readonly ResultLine[]): number | null {
  const sat = lines.find((l) => l.category === "EXAM" && l.key === "EXAM:sat");
  const n = sat?.score ? Number(sat.score) : NaN;
  return Number.isFinite(n) ? n : null;
}

export { AP_SUBJECTS };
