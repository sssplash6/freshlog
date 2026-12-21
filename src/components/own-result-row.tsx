"use client";

import { useState } from "react";

import { SaveState, useSaveState } from "@/components/ui/save-state";
import { SubmitButton } from "@/components/ui/submit-button";
import { removeOwnResult } from "@/lib/actions/results";
import { CATEGORY_LABEL, answerLabel, type ResultCategory } from "@/lib/result-kinds";

/**
 * One result a student has reported, as they sent it, with the way to take it
 * back. A report sent again about the same thing replaces this one, so there
 * is no Edit here — only Remove, behind a second press.
 */
export function OwnResultRow({
  result,
}: {
  result: {
    id: string;
    category: ResultCategory;
    title: string;
    detail: string | null;
    outcome: string | null;
    score: string | null;
    attendanceYear: number | null;
    fullAid: boolean;
    testimonial: string | null;
    /** The program it went to, when they report to more than one. */
    program: string | null;
  };
}) {
  const [, action, save] = useSaveState(removeOwnResult);
  const [confirming, setConfirming] = useState(false);
  const facts = [
    CATEGORY_LABEL[result.category],
    result.detail,
    result.attendanceYear != null ? String(result.attendanceYear) : null,
    result.fullAid ? "Full aid" : null,
    result.program,
  ].filter(Boolean);

  return (
    <li className="space-y-1.5 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <div className="min-w-0">
          <p className="text-body font-medium text-ink wrap-anywhere">
            {result.title}
            <span className="font-normal text-muted-fg"> · {answerLabel(result)}</span>
          </p>
          <p className="text-xs text-muted-fg wrap-anywhere">{facts.join(" · ")}</p>
        </div>
        <form action={action} className="flex shrink-0 items-center gap-2">
          <input type="hidden" name="id" value={result.id} />
          {confirming ? (
            <>
              <SubmitButton size="sm" variant="danger" pendingText="Removing…">
                Remove it
              </SubmitButton>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="inline-flex min-h-9 items-center px-2 text-sm text-muted-fg hover:text-ink"
              >
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="inline-flex min-h-9 items-center px-2 text-sm text-muted-fg hover:text-ink"
            >
              Remove
            </button>
          )}
        </form>
      </div>
      {result.testimonial && (
        <p className="whitespace-pre-line border-l-2 border-line pl-3 text-sm text-muted-fg wrap-anywhere">
          {result.testimonial}
        </p>
      )}
      <SaveState state={save} />
    </li>
  );
}
