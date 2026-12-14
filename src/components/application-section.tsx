import { EssayStageBar } from "@/components/essay-stage";
import {
  AddApScoreForm,
  AddUniversityForm,
  ApScoreRowActions,
  SnapshotEditor,
  UniversityRowActions,
  type UniversityChoice,
} from "@/components/forms/application-forms";
import { Section } from "@/components/ui/section";
import { StatusChip } from "@/components/ui/status-chip";
import {
  DECISION_LABEL,
  ieltsLabel,
  isDecision,
  isRound,
  ROUND_LABEL,
  wordsLabel,
  type Decision,
} from "@/lib/applications";
import type { Severity } from "@/lib/status";
import { cn } from "@/lib/cn";

export type ApplicationView = {
  sat: number | null;
  ielts: number | null;
  school: string | null;
  gpa: string | null;
  essayStage: string | null;
  universities: {
    id: string;
    isPrimary: boolean;
    round: string | null;
    essayStage: string | null;
    decision: string | null;
    university: UniversityChoice;
  }[];
  apScores: { id: string; subject: string; score: number }[];
};

/**
 * An offer is the good news this list exists for; waitlisted and deferred
 * still need something done; a rejection is a fact, not an alarm — red in
 * this app means hours are gone (DESIGN.md).
 */
const DECISION_SEVERITY: Record<Decision, Severity> = {
  ADMITTED: "ok",
  WAITLISTED: "attention",
  DEFERRED: "attention",
  REJECTED: "neutral",
};

/**
 * Where a student's application stands, in the side column of their page for
 * the programs that track applications: the snapshot, the motivational essay,
 * and the universities with a supplemental each — the primary first.
 *
 * Read-only for a reader who may only read (a LEADER or SALES grant); every
 * control is the affordance for `applicationAccess`, which the actions ask
 * again.
 */
export function ApplicationSection({
  studentProfileId,
  application,
  editable,
  canCorrectWords,
  universities,
}: {
  studentProfileId: string;
  application: ApplicationView;
  editable: boolean;
  canCorrectWords: boolean;
  /** The shared list, for the add form. Empty when not editable. */
  universities: UniversityChoice[];
}) {
  const facts = [
    { label: "SAT", value: application.sat?.toString() ?? null },
    { label: "IELTS", value: application.ielts != null ? ieltsLabel(application.ielts) : null },
    { label: "School", value: application.school },
    { label: "GPA", value: application.gpa },
  ];
  // Primary first, then the others in the order they were added.
  const list = [...application.universities].sort(
    (a, b) => Number(b.isPrimary) - Number(a.isPrimary)
  );
  const primary = list.find((u) => u.isPrimary);

  return (
    <>
      <Section
        title="Application"
        action={
          editable ? (
            <SnapshotEditor
              studentProfileId={studentProfileId}
              current={{
                sat: application.sat,
                ielts: application.ielts,
                school: application.school,
                gpa: application.gpa,
              }}
            />
          ) : undefined
        }
      >
        {/* Four across when there is room for four, two by two in the page's
            side column: the card's own width decides, not the screen's, since
            at xl the screen is widest exactly when this card is narrowest. */}
        <div className="@container">
          <dl className="grid grid-cols-2 gap-px bg-line @lg:grid-cols-4">
            {facts.map((fact) => (
              <div key={fact.label} className="min-w-0 bg-surface px-4 py-3 sm:px-5">
                <dt className="text-xs text-muted-fg">{fact.label}</dt>
                <dd
                  className={
                    fact.value
                      ? "mt-0.5 break-words text-title font-semibold tabular-nums text-ink"
                      : "mt-0.5 text-title text-disabled"
                  }
                >
                  {fact.value ?? "—"}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="border-t border-line px-4 py-3 sm:px-5">
          <p className="mb-1 text-sm font-medium text-ink">Motivational essay</p>
          <EssayStageBar
            stage={application.essayStage}
            label="Motivational essay"
            editable={editable}
            studentProfileId={studentProfileId}
            target="essay"
            showSteps
          />
        </div>
      </Section>

      <Section title="Universities" count={list.length}>
        {list.length > 0 && (
          <ul className="divide-y divide-line">
            {list.map((row) => {
              const round = isRound(row.round) ? row.round : null;
              const decision = isDecision(row.decision) ? row.decision : null;
              const words = row.university.supplementalWords;
              return (
                <li key={row.id} className="px-4 py-3 sm:px-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body font-medium text-ink">
                        <span className="min-w-0 break-words">{row.university.name}</span>
                        {row.isPrimary && (
                          <StatusChip severity="neutral">
                            {round ? (
                              <abbr title={ROUND_LABEL[round]} className="no-underline">
                                Primary · {round}
                              </abbr>
                            ) : (
                              "Primary"
                            )}
                          </StatusChip>
                        )}
                        {decision && (
                          <StatusChip severity={DECISION_SEVERITY[decision]}>
                            {DECISION_LABEL[decision]}
                          </StatusChip>
                        )}
                      </p>
                      <p className="text-xs text-muted-fg">
                        Supplemental: {wordsLabel(words).toLowerCase()}
                      </p>
                    </div>
                    {editable && (
                      <UniversityRowActions
                        studentProfileId={studentProfileId}
                        row={row}
                        canCorrectWords={canCorrectWords}
                      />
                    )}
                  </div>
                  {words > 0 && (
                    <div className="mt-1.5">
                      <EssayStageBar
                        stage={row.essayStage}
                        label={`${row.university.name} supplemental`}
                        editable={editable}
                        studentProfileId={studentProfileId}
                        target={row.id}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {editable && (
          // Open, not folded: adding a university is what this list is for
          // while it is being built, and a fold keyed on "the list is empty"
          // closed under the reader on their first add, hiding its receipt.
          <div className={cn("px-4 py-3 sm:px-5", list.length > 0 && "border-t border-line")}>
            <AddUniversityForm
              studentProfileId={studentProfileId}
              universities={universities}
              onList={list.map((u) => u.university.id)}
              primaryName={primary?.university.name ?? null}
            />
          </div>
        )}
      </Section>

      {/* The scores a student brings to the list above. SAT stays in the
          snapshot, where it was first entered; AP is one row per subject. */}
      {(application.apScores.length > 0 || editable) && (
        <Section title="AP scores" count={application.apScores.length}>
          {application.apScores.length > 0 && (
            <ul className="divide-y divide-line">
              {application.apScores.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5"
                >
                  <span className="min-w-0 break-words text-body text-ink">{row.subject}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-title font-semibold tabular-nums text-ink">
                      {row.score}
                    </span>
                    {editable && (
                      <ApScoreRowActions studentProfileId={studentProfileId} row={row} />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {editable && (
            <div
              className={cn(
                "px-4 py-3 sm:px-5",
                application.apScores.length > 0 && "border-t border-line"
              )}
            >
              <AddApScoreForm
                studentProfileId={studentProfileId}
                taken={application.apScores.map((a) => a.subject)}
              />
            </div>
          )}
        </Section>
      )}
    </>
  );
}
