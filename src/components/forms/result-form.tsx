"use client";

import { useEffect, useRef, useState } from "react";

import { Select } from "@/components/select";
import { Field, Input, Textarea } from "@/components/ui/field";
import { SaveState, useSaveState } from "@/components/ui/save-state";
import { SubmitButton } from "@/components/ui/submit-button";
import type { ActionState } from "@/lib/actions/shared";
import { AP_SUBJECTS } from "@/lib/applications";
import {
  CATEGORY_HINT,
  CATEGORY_LABEL,
  EXAM_LABEL,
  EXAMS,
  OUTCOMES,
  TESTIMONIAL_MAX,
  attendanceYears,
  defaultAttendanceYear,
  examOf,
  hasYear,
  outcomeLabel,
  type Exam,
  type ResultCategory,
} from "@/lib/result-kinds";

export type ResultFormProgram = { id: string; name: string; categories: ResultCategory[] };

/** A result already written, to refill the form that corrects it. */
export type ResultFormValue = {
  id?: string;
  programId: string;
  category: ResultCategory;
  title: string;
  detail: string | null;
  outcome: string | null;
  score: string | null;
  year: number | null;
  fullAid: boolean;
  link: string | null;
};

/**
 * The words over each field. An admin gets labels — they fill this in for a
 * roster. A student gets questions, one at a time, the way somebody would ask
 * them across a desk: it is their news, and a form of bare nouns reads like a
 * tax return.
 */
const WORDS = {
  staff: {
    program: "Program",
    category: "Kind of result",
    UNIVERSITY: { title: "University", outcome: "Decision", detail: "Major", year: "Year of attendance" },
    RESEARCH: { title: "Journal or conference", outcome: "Status", detail: "Paper title", year: "" },
    EXTRACURRICULAR: {
      title: "Program or competition",
      outcome: "Result",
      detail: "Detail",
      year: "Year of attendance",
    },
    exam: "Exam",
    subject: "AP subject",
    examName: "Exam name",
    score: "Score",
    link: "Link",
    submit: "Save result",
  },
  student: {
    program: "Which program is this for?",
    category: "What kind of result is it?",
    UNIVERSITY: {
      title: "Which university?",
      outcome: "What did they answer?",
      detail: "Which major?",
      year: "Which year would you start?",
    },
    RESEARCH: {
      title: "Which journal or conference?",
      outcome: "Where does it stand?",
      detail: "What is the paper called?",
      year: "",
    },
    EXTRACURRICULAR: {
      title: "Which program or competition?",
      outcome: "How did it go?",
      detail: "Anything to add?",
      year: "Which year is it for?",
    },
    exam: "Which exam?",
    subject: "Which AP subject?",
    examName: "What is the exam called?",
    score: "What was your score?",
    link: "A link, if there is one",
    submit: "Send result",
  },
} as const;

const PLACEHOLDER: Record<Exclude<ResultCategory, "EXAM">, { title: string; detail: string }> = {
  UNIVERSITY: { title: "Harvard University", detail: "Computer Science" },
  RESEARCH: { title: "Journal of Emerging Investigators", detail: "" },
  EXTRACURRICULAR: { title: "Yale Young Global Scholars", detail: "Full scholarship, gold medal" },
};

const SCORE_PLACEHOLDER: Record<Exam, string> = {
  SAT: "1450",
  AP: "5",
  IELTS: "7.5",
  TOEFL: "105",
  DUOLINGO: "135",
  ACT: "33",
  OTHER: "",
};

/** A custom `Select` under its label. Not a `<label>`: the control is a button. */
function Pick({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <span className="block text-sm font-medium text-ink">{label}</span>
      {children}
    </div>
  );
}

/**
 * One result, asked for field by field: the program, the kind, then that
 * kind's own questions. The admin's entry on a Results card and the student's
 * report are this same form over two actions, so the two cannot come to ask
 * for different things.
 */
export function ResultForm({
  mode,
  action,
  studentProfileId,
  programs,
  initial,
  onDone,
  onCancel,
}: {
  mode: "staff" | "student";
  action: (prev: ActionState, data: FormData) => Promise<ActionState>;
  /** Whose result — an admin's entry. A student's report is their own. */
  studentProfileId?: string;
  /** Where it may be recorded, each with the kinds it takes. Never empty. */
  programs: ResultFormProgram[];
  initial?: ResultFormValue;
  /** Called once a save lands, for a form that closes itself. */
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const words = WORDS[mode];
  const [result, dispatch, save] = useSaveState(action);
  const [programId, setProgramId] = useState(initial?.programId ?? programs[0].id);
  const program = programs.find((p) => p.id === programId) ?? programs[0];
  const [picked, setPicked] = useState<ResultCategory | "">(
    initial?.category ?? (program.categories.length === 1 ? program.categories[0] : "")
  );
  // A kind picked under one program may not be one the next program takes.
  const category = picked !== "" && program.categories.includes(picked) ? picked : "";
  const was = initial?.category === "EXAM" ? examOf(initial.title) : null;
  const [exam, setExam] = useState<Exam | "">(was?.exam ?? "");
  const [outcome, setOutcome] = useState(initial?.outcome ?? "");
  // Bumped after a save so every uncontrolled field starts empty again.
  const [round, setRound] = useState(0);

  // A saved form starts over. Reset when the result changes, in render rather
  // than in an effect: the fields are already wrong for the pass an effect
  // would wait for.
  const [seen, setSeen] = useState(result);
  if (seen !== result) {
    setSeen(result);
    if (result?.ok && !onDone) {
      setExam("");
      setOutcome("");
      setRound((n) => n + 1);
    }
  }
  // A form that closes itself tells its owner once per save, not once per render.
  const told = useRef(result);
  useEffect(() => {
    if (told.current === result) return;
    told.current = result;
    if (result?.ok) onDone?.();
  }, [result, onDone]);

  const errorFor = (field: string) =>
    result && !result.ok && result.field === field ? result.error : undefined;
  const years = attendanceYears().map((y) => ({ value: String(y), label: String(y) }));

  return (
    <form action={dispatch} className="space-y-3">
      {studentProfileId && <input type="hidden" name="studentProfileId" value={studentProfileId} />}
      {initial?.id && <input type="hidden" name="id" value={initial.id} />}

      {programs.length > 1 && !initial ? (
        <Pick label={words.program}>
          <Select
            name="programId"
            ariaLabel={words.program}
            defaultValue={programId}
            onChange={setProgramId}
            options={programs.map((p) => ({ value: p.id, label: p.name }))}
          />
        </Pick>
      ) : (
        <input type="hidden" name="programId" value={program.id} />
      )}

      {program.categories.length > 1 && !initial ? (
        <Pick label={words.category}>
          <Select
            key={`${program.id}-${round}`}
            name="category"
            ariaLabel={words.category}
            placeholder="Pick one"
            defaultValue={category}
            onChange={(value) => setPicked(value as ResultCategory)}
            options={program.categories.map((c) => ({
              value: c,
              label: CATEGORY_LABEL[c],
              hint: CATEGORY_HINT[c],
            }))}
          />
        </Pick>
      ) : (
        <input type="hidden" name="category" value={category} />
      )}

      {category !== "" && (
        // Keyed on the kind and the round: each kind's fields start from
        // their own defaults, and a saved form starts over.
        <div key={`${category}-${round}`} className="space-y-3">
          {category === "EXAM" ? (
            <>
              <Pick label={words.exam}>
                <Select
                  name="exam"
                  ariaLabel={words.exam}
                  placeholder="Pick the exam"
                  defaultValue={exam}
                  onChange={(value) => setExam(value as Exam)}
                  options={EXAMS.map((e) => ({ value: e, label: EXAM_LABEL[e] }))}
                />
              </Pick>
              {exam === "AP" && (
                <Pick label={words.subject}>
                  <Select
                    name="subject"
                    ariaLabel={words.subject}
                    placeholder="Pick a subject"
                    searchable
                    defaultValue={was?.subject ?? ""}
                    options={AP_SUBJECTS.map((s) => ({ value: s, label: s }))}
                  />
                </Pick>
              )}
              {exam === "OTHER" && (
                <Field label={words.examName} error={errorFor("title")}>
                  <Input name="title" required maxLength={60} defaultValue={was?.exam === "OTHER" ? initial?.title : ""} />
                </Field>
              )}
              {exam !== "" && (
                <Field label={words.score} error={errorFor("score")}>
                  <Input
                    name="score"
                    required
                    maxLength={20}
                    inputMode={exam === "IELTS" ? "decimal" : exam === "OTHER" ? "text" : "numeric"}
                    placeholder={SCORE_PLACEHOLDER[exam]}
                    defaultValue={initial?.score ?? ""}
                  />
                </Field>
              )}
            </>
          ) : (
            <>
              <Field label={words[category].title} error={errorFor("title")}>
                <Input
                  name="title"
                  required
                  maxLength={120}
                  placeholder={PLACEHOLDER[category].title}
                  defaultValue={initial?.title ?? ""}
                />
              </Field>
              <Pick label={words[category].outcome}>
                <Select
                  name="outcome"
                  ariaLabel={words[category].outcome}
                  placeholder="Pick one"
                  defaultValue={outcome}
                  onChange={setOutcome}
                  options={OUTCOMES[category].map((o) => ({ value: o, label: outcomeLabel(category, o) }))}
                />
              </Pick>
              {hasYear(category) && (
                <Pick label={words[category].year}>
                  <Select
                    name="attendanceYear"
                    ariaLabel={words[category].year}
                    defaultValue={String(initial?.year ?? defaultAttendanceYear())}
                    options={years}
                  />
                  <span className="block text-xs text-muted-fg">
                    The year of attendance, not the year the answer came.
                  </span>
                </Pick>
              )}
              <Field
                label={
                  <>
                    {words[category].detail} <span className="font-normal text-muted-fg">(optional)</span>
                  </>
                }
                error={errorFor("detail")}
              >
                <Input
                  name="detail"
                  maxLength={200}
                  placeholder={PLACEHOLDER[category].detail}
                  defaultValue={initial?.detail ?? ""}
                />
              </Field>
              {category === "UNIVERSITY" && outcome === "ADMITTED" && (
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                  <input
                    type="checkbox"
                    name="fullAid"
                    defaultChecked={initial?.fullAid ?? false}
                    className="h-5 w-5 accent-brand"
                  />
                  With full financial aid
                </label>
              )}
            </>
          )}

          <Field
            label={
              <>
                {words.link} <span className="font-normal text-muted-fg">(optional)</span>
              </>
            }
            error={errorFor("link")}
          >
            <Input
              name="link"
              type="url"
              inputMode="url"
              maxLength={300}
              placeholder="https://"
              defaultValue={initial?.link ?? ""}
            />
          </Field>

          {mode === "student" && (
            <Field
              label={
                <>
                  A few words about it <span className="font-normal text-muted-fg">(optional)</span>
                </>
              }
              hint="How it went, and what helped. Only your program's admins read this."
              error={errorFor("testimonial")}
            >
              <Textarea name="testimonial" rows={4} maxLength={TESTIMONIAL_MAX} />
            </Field>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton size="sm" pendingText="Saving…" disabled={category === ""}>
          {words.submit}
        </SubmitButton>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-9 items-center rounded-lg px-3 text-sm text-muted-fg hover:text-ink"
          >
            Cancel
          </button>
        )}
      </div>
      <SaveState state={save} />
    </form>
  );
}
