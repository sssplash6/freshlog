/**
 * University applications: the vocabulary and the parsers, shared by the
 * actions that write an application and the page that draws it.
 *
 * See `StudentApplication` in prisma/schema.prisma for why it is one record per
 * student, and `applicationAccess` in lib/authz.ts for who may read it.
 */

/**
 * The four stages an essay goes through, in order — the motivational essay and
 * every supplemental alike. Null on a row means nobody has started it, which
 * draws as an empty bar rather than as a fifth stage.
 */
export const ESSAY_STAGES = ["BRAINSTORMING", "WRITING", "FINALIZING", "DONE"] as const;
export type EssayStage = (typeof ESSAY_STAGES)[number];

export const ESSAY_STAGE_LABEL: Record<EssayStage, string> = {
  BRAINSTORMING: "Brainstorming",
  WRITING: "Writing",
  FINALIZING: "Finalizing",
  DONE: "Done",
};

export function isEssayStage(value: unknown): value is EssayStage {
  return typeof value === "string" && (ESSAY_STAGES as readonly string[]).includes(value);
}

/** How far along a stage is, 1–4, or 0 when not started. */
export function stageStep(stage: string | null | undefined): number {
  return isEssayStage(stage) ? ESSAY_STAGES.indexOf(stage) + 1 : 0;
}

/** The application round of a student's primary choice. Optional. */
export const ROUNDS = ["ED", "REA", "EA"] as const;
export type Round = (typeof ROUNDS)[number];

export const ROUND_LABEL: Record<Round, string> = {
  ED: "Early Decision",
  REA: "Restrictive Early Action",
  EA: "Early Action",
};

export function isRound(value: unknown): value is Round {
  return typeof value === "string" && (ROUNDS as readonly string[]).includes(value);
}

/** One spelling of a university however it was typed — case and spacing. */
export function universityKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The name as it will be shown: trimmed, inner runs of space collapsed. */
export function tidyUniversityName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

type Parsed<T> = { value: T } | { error: string };

/** An optional whole number in a range, from a form field. Commas allowed. */
function parseOptionalInt(
  raw: FormDataEntryValue | null,
  label: string,
  min: number,
  max: number
): Parsed<number | null> {
  const text = String(raw ?? "").replace(/[,\s]/g, "");
  if (text === "") return { value: null };
  if (!/^\d+$/.test(text)) return { error: `${label} must be a whole number.` };
  const n = Number(text);
  if (n < min || n > max) return { error: `${label} must be between ${min} and ${max}.` };
  return { value: n };
}

/** SAT total: 400–1600, in tens. Empty clears it. */
export function parseSat(raw: FormDataEntryValue | null): Parsed<number | null> {
  const parsed = parseOptionalInt(raw, "SAT", 400, 1600);
  if ("error" in parsed || parsed.value === null) return parsed;
  if (parsed.value % 10 !== 0) return { error: "SAT scores go up in tens, e.g. 1450." };
  return parsed;
}

/** IELTS band: 0–9 in halves. Empty clears it. */
export function parseIelts(raw: FormDataEntryValue | null): Parsed<number | null> {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (text === "") return { value: null };
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > 9 || (n * 2) % 1 !== 0) {
    return { error: "IELTS must be a band from 0 to 9, in halves, e.g. 7.5." };
  }
  return { value: n };
}

/** Free text, trimmed, capped; empty clears it. */
export function parseOptionalText(
  raw: FormDataEntryValue | null,
  label: string,
  max: number
): Parsed<string | null> {
  const text = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (text === "") return { value: null };
  if (text.length > max) return { error: `${label} is too long — ${max} characters at most.` };
  return { value: text };
}

/** A supplemental total: required, 0 for a university that asks none. */
export function parseSupplementalWords(raw: FormDataEntryValue | null): Parsed<number> {
  const text = String(raw ?? "").replace(/[,\s]/g, "");
  if (text === "") return { error: "Enter the supplemental essays' total word count — 0 if it asks none." };
  const parsed = parseOptionalInt(text, "The word count", 0, 20000);
  if ("error" in parsed) return parsed;
  return { value: parsed.value ?? 0 };
}

/** "1,000 words", or that it asks none. */
export function wordsLabel(words: number): string {
  if (words === 0) return "No supplemental essays";
  return `${words.toLocaleString("en-US")} word${words === 1 ? "" : "s"}`;
}

/** An IELTS band as written: 7 → "7.0", 7.5 → "7.5". */
export function ieltsLabel(band: number): string {
  return band.toFixed(1);
}

/**
 * What a university answered. Null on a row means the student is still
 * waiting, which is a state rather than a fifth answer — nobody types
 * "waiting", it is simply where every application starts.
 */
export const DECISIONS = ["ADMITTED", "WAITLISTED", "DEFERRED", "REJECTED"] as const;
export type Decision = (typeof DECISIONS)[number];

export const DECISION_LABEL: Record<Decision, string> = {
  ADMITTED: "Admitted",
  WAITLISTED: "Waitlisted",
  DEFERRED: "Deferred",
  REJECTED: "Rejected",
};

export function isDecision(value: unknown): value is Decision {
  return typeof value === "string" && (DECISIONS as readonly string[]).includes(value);
}

/**
 * The AP exams College Board offers, by the names it gives them. A fixed list
 * rather than free text so that "Calc BC", "Calculus BC" and "AP Calc BC" are
 * one subject on the Results page, and a count of who sat what means something.
 */
export const AP_SUBJECTS = [
  "African American Studies",
  "Art History",
  "Biology",
  "Calculus AB",
  "Calculus BC",
  "Chemistry",
  "Chinese Language and Culture",
  "Comparative Government and Politics",
  "Computer Science A",
  "Computer Science Principles",
  "English Language and Composition",
  "English Literature and Composition",
  "Environmental Science",
  "European History",
  "French Language and Culture",
  "German Language and Culture",
  "Human Geography",
  "Italian Language and Culture",
  "Japanese Language and Culture",
  "Latin",
  "Macroeconomics",
  "Microeconomics",
  "Music Theory",
  "Physics 1",
  "Physics 2",
  "Physics C: Electricity and Magnetism",
  "Physics C: Mechanics",
  "Precalculus",
  "Psychology",
  "Research",
  "Seminar",
  "Spanish Language and Culture",
  "Spanish Literature and Culture",
  "Statistics",
  "Studio Art: 2-D Design",
  "Studio Art: 3-D Design",
  "Studio Art: Drawing",
  "United States Government and Politics",
  "United States History",
  "World History: Modern",
] as const;
export type ApSubject = (typeof AP_SUBJECTS)[number];

export function isApSubject(value: unknown): value is ApSubject {
  return typeof value === "string" && (AP_SUBJECTS as readonly string[]).includes(value);
}

/** An AP score: a whole number from 1 to 5. */
export function parseApScore(raw: FormDataEntryValue | null): Parsed<number> {
  const text = String(raw ?? "").trim();
  if (!/^[1-5]$/.test(text)) return { error: "An AP score is a whole number from 1 to 5." };
  return { value: Number(text) };
}
