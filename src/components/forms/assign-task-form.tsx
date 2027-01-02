"use client";

import { useEffect, useId, useRef, useState } from "react";

import { TaskPicker, type OpenTask } from "@/components/forms/task-picker";
import { Select, type SelectOption } from "@/components/select";
import { Input, Textarea } from "@/components/ui/field";
import { DateField } from "@/components/ui/date-field";
import { DurationField } from "@/components/ui/duration-field";
import { SaveState, useSavedRound, useSaveState } from "@/components/ui/save-state";
import { SubmitButton } from "@/components/ui/submit-button";
import { setMentorAllocation } from "@/lib/actions/students";
import { formatDuration } from "@/lib/format";
import { TASK_BANK } from "@/lib/tasks";
import { RequiredMark } from "@/components/ui/required-mark";

const labelClass =
  "block text-xs font-medium text-muted-fg";

/**
 * The one way hours reach a student: a grant, with the mentor and task
 * optionally named on it. Time alone lands in the student's unassigned pool
 * until an admin decides who does what; naming a mentor puts them on that
 * mentor's ledger, and naming a task makes it that piece of work's budget.
 *
 * Always ADDS: these hours go on top of whatever the student already holds with
 * this mentor (or unassigned), and a named task is created — or, if one by
 * that name is already open, its budget grows. Correcting a total is the ⋮
 * menu's job on the row itself. Picking a mentor who isn't in the student's
 * program yet assigns them to it as part of the same action.
 */
export function AssignTaskForm({
  studentProfileId,
  programs,
  mentors,
  openTasksByMentor = {},
  paymentPrograms = [],
  bankPrograms = [],
  bankedPrograms = [],
  banks = {},
  pastByProgram = {},
}: {
  studentProfileId: string;
  /**
   * The student's programs, as the reader may see them.
   *
   * Time is granted IN a program — that is where its deadline, its totals and
   * its admins come from — so this is asked whenever the answer is more than
   * one, and posted silently when it is one.
   */
  programs: SelectOption[];
  /** Every mentor who could take this on. */
  mentors: SelectOption[];
  /** `programId:mentorId` → the open tasks they already have with this student. */
  openTasksByMentor?: Record<string, OpenTask[]>;
  /** The programs that also record what was paid. */
  paymentPrograms?: readonly string[];
  /**
   * The programs where "Hour bank" is on the Agenda list — those with a bank
   * AND where the reader is an admin, who alone may change one.
   */
  bankPrograms?: readonly string[];
  /** The programs where this student already holds a bank: topped up, not created. */
  bankedPrograms?: readonly string[];
  /** Per banked program: what the bank still has to give, and its use-by date. */
  banks?: Record<string, { left: number; useBy: string }>;
  /** Per program: what the student was allocated and has logged before any bank. */
  pastByProgram?: Record<string, { allocated: number; logged: number }>;
}) {
  const [result, action, save] = useSaveState(setMentorAllocation);
  const round = useSavedRound(result);
  // The answer lands under the button, which on a phone is behind the tab bar.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result) answer.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  const timeId = useId();
  const [mentorId, setMentorId] = useState("");
  const [programId, setProgramId] = useState(
    programs.length === 1 ? programs[0].value : ""
  );
  // The money fields belong to the grant, so they follow the program picked
  // rather than the student: a student in the Master's Program and in Global
  // Admissions is asked what they paid for one and not for the other.
  const [agenda, setAgenda] = useState("");
  // The bank is picked as the agenda, and takes the mentor, the note and the
  // money with it: it is one balance for every mentor, and nobody is asked what
  // was paid for it.
  //
  // Once the student HOLDS a bank in this program, the form does one of two
  // things (freshmanac, 13 October 2026): with no mentor it adds to the bank,
  // and with one it gives that mentor a share OUT of the bank, which their
  // meetings then draw. So the mentor stays on offer, the agenda's "Hour bank"
  // does not, and the bank's top-up is what an empty mentor means.
  const banked = bankedPrograms.includes(programId) && bankPrograms.includes(programId);
  const bank = banked ? banks[programId] : undefined;
  const sharing = banked && mentorId !== "";
  const isBank = (banked && !sharing) || (agenda === TASK_BANK && bankPrograms.includes(programId));
  const showAmountPaid = !isBank && paymentPrograms.includes(programId);
  const openTasks = openTasksByMentor[`${programId}:${mentorId}`] ?? [];

  return (
    // No standfirst and no heading of its own: the section this sits in is
    // already titled "Allocate time", and the paragraph under it explained
    // three optional fields that say "decide later" in their own placeholders.
    <form action={action}>
      <input type="hidden" name="studentProfileId" value={studentProfileId} />
      <input type="hidden" name="mode" value="add" />
      {programs.length === 1 && (
        <input type="hidden" name="programId" value={programs[0].value} />
      )}
      {banked && !sharing && <input type="hidden" name="bank" value="1" />}

      {/* Hidden when empty — a banked student in one program has no program,
          mentor or agenda to pick — so its margin goes with it. */}
      <div className="mb-3 grid gap-3 empty:hidden sm:grid-cols-2 lg:grid-cols-3">
        {programs.length > 1 && (
          <div className="min-w-0">
            <span className={labelClass}>
              Program<RequiredMark />
            </span>
            <div className="mt-1">
              <Select
                name="programId"
                ariaLabel="Program"
                options={programs}
                placeholder="Which program is this for?"
                onChange={setProgramId}
              />
            </div>
          </div>
        )}
        {(banked || !isBank) && (
          <div className="min-w-0">
            <span className={labelClass}>Mentor</span>
            <div className="mt-1">
              <Select
                name="mentorId"
                ariaLabel="Mentor"
                options={mentors}
                placeholder={banked ? "None — add to the hour bank" : "No one yet — decide later"}
                required={false}
                onChange={setMentorId}
              />
            </div>
            {bank && (
              <p className="mt-1 text-xs text-muted-fg">
                {formatDuration(Math.max(0, bank.left))} left in the hour bank to give
              </p>
            )}
          </div>
        )}

        {/* Remounted per mentor: their open tasks lead the list, and a task
            picked for one mentor must never be left selected under another's.
            The "" key is the unassigned pool's own open tasks. */}
        {(!banked || sharing) && (
          <TaskPicker
            key={`${programId}:${mentorId}`}
            className="lg:col-span-2"
            optional
            openTasks={openTasks}
            bankOption={!banked && bankPrograms.includes(programId)}
            onPick={setAgenda}
          />
        )}

      </div>

      {/* NOTE BESIDE THE FIGURES, which is the owner's own sketch: one tall box
          for what the hours are for, and the three values that decide them
          stacked down a narrow column to its right. They were six cells in one
          three-column grid, so the note — the only field anybody types a
          sentence into — was a single-line input spanning the full width while
          the numbers wrapped around it.

          The third slot in that column is PAID where the program bills per
          student, and the submit button where it does not: a program with no
          money field had an empty cell under its deadline and its own action
          orphaned below the form. */}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_16rem]">
        {isBank ? (
          <BankChoice
            created={!bankedPrograms.includes(programId)}
            past={pastByProgram[programId]}
          />
        ) : (
          <label className="flex min-w-0 flex-col">
            <span className={labelClass}>Note</span>
            <Textarea
              name="taskNote"
              maxLength={500}
              placeholder="Optional — e.g. review the intro of each essay"
              className="mt-1 min-h-32 flex-1"
            />
          </label>
        )}

        <div className="grid content-start gap-3">
          {/* A div, not a label: one around two boxes would send every click
              of the word to the first. */}
          <div className="min-w-0">
            <label htmlFor={timeId} className={labelClass}>
              Time<RequiredMark />
            </label>
            <DurationField key={round} id={timeId} name="minutes" required className="mt-1" />
          </div>

          {/* A div, not a label: `DateField`'s trigger is a button that opens
              our own calendar, the same one Log a session uses — the native
              dd/mm/yyyy box was the only date in the app that looked like
              this. */}
          <div className="min-w-0">
            <span className={labelClass}>
              Use by<RequiredMark />
            </span>
            <div className="mt-1">
              {/* Remounted per choice: a share starts at the bank's own date,
                  which it may not outlive. */}
              <DateField
                key={sharing ? "share" : "grant"}
                name="deadline"
                label="Use by"
                required
                defaultValue={sharing ? bank?.useBy : undefined}
                max={sharing ? bank?.useBy : undefined}
              />
            </div>
          </div>

          {showAmountPaid && (
            <label className="min-w-0">
              <span className={labelClass}>
                Paid for these hours ($)<RequiredMark />
              </span>
              <Input
                name="amountPaid"
                type="number"
                min="0"
                step="0.01"
                required
                placeholder="e.g. 1200"
                className="mt-1"
              />
            </label>
          )}
        </div>
      </div>

      {/* ONE place for the submit, whatever the program asks: under the
          fields, at the right, where Log a session keeps its own. It was a
          full-width button in the grid's last cell — or, when Paid took that
          cell, an auto-width one under it — so the same form moved its button
          between programs. */}
      <div className="mt-3 flex justify-end">
        <SubmitButton pendingText="Loading…">Allocate time</SubmitButton>
      </div>
      <div ref={answer} className="scroll-mb-24">
        <SaveState state={save} />
      </div>
    </form>
  );
}

/**
 * What the hour bank asks that a mentor's grant does not: do we include the
 * hours already spent in this program? Asked once, when the bank is created,
 * and only when there ARE past hours; after that it is only topped up.
 */
function BankChoice({
  created,
  past,
}: {
  created: boolean;
  past?: { allocated: number; logged: number };
}) {
  if (!created || !past || (past.allocated === 0 && past.logged === 0)) {
    return (
      <p className="self-center text-sm text-muted-fg">
        This time is added to their hour bank. To give a mentor part of the
        bank instead, pick them above.
      </p>
    );
  }
  return (
    <fieldset className="min-w-0">
      <legend className={labelClass}>
        Do we include past hours in this hour bank?
        <RequiredMark />
      </legend>
      <p className="mt-1 text-xs text-muted-fg">
        Allocated to mentors {formatDuration(past.allocated)} · logged so far{" "}
        {formatDuration(past.logged)}
      </p>
      <div className="mt-2 space-y-2">
        <BankRadio
          value="yes"
          title="Yes, include them"
          detail="Meetings already logged draw the bank from now on, and unused time held with mentors folds into it."
        />
        <BankRadio
          value="no"
          title="No, keep them separate"
          detail="Past meetings stay on the time they were logged against."
        />
      </div>
    </fieldset>
  );
}
function BankRadio({
  value,
  title,
  detail,
}: {
  value: "yes" | "no";
  title: string;
  detail: string;
}) {
  return (
    <label className="choice flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-surface px-3 py-2.5 has-[:checked]:border-brand has-[:checked]:bg-brand-soft">
      <input
        type="radio"
        name="includePrevious"
        value={value}
        required
        className="mt-1 accent-brand"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{title}</span>
        <span className="block text-xs text-muted-fg">{detail}</span>
      </span>
    </label>
  );
}
