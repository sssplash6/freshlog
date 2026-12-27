"use client";

import { useEffect } from "react";

import { PencilIcon } from "@/components/icons";
import { Select, type SelectOption } from "@/components/select";
import { toast } from "@/components/toaster";
import { buttonClasses } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Field, Input } from "@/components/ui/field";
import { Popover, usePopoverClose } from "@/components/ui/popover";
import { SaveState, useSaveState } from "@/components/ui/save-state";
import { SubmitButton } from "@/components/ui/submit-button";
import { setMentorRate } from "@/lib/actions/pay";

type RateFormProps = {
  mentor: { id: string; name: string };
  /** The programs a rate may be limited to. "All programs" is always offered. */
  programs: SelectOption[];
  /** The program picked to begin with; none is all of them. */
  defaultProgramId?: string;
  /**
   * `YYYY-MM-DD`: the first of this month in Tashkent, a year from today, and
   * today, which is the day offered.
   */
  days: { min: string; max: string; today: string };
};

/**
 * Change what one mentor is paid an hour, where the rate is read: on their own
 * page, and on their row in a program's settings.
 *
 * It was a page of its own under Platform with a mentor picker on it, and the
 * founders could not find it or the rates (27 December 2026). So the mentor is
 * never asked for: the button is already beside them.
 */
export function ChangeRateButton({
  icon = false,
  label = "Change rate",
  ...form
}: RateFormProps & {
  /** A pencil, for a list with one of these per row. */
  icon?: boolean;
  label?: string;
}) {
  return (
    <Popover
      label={`${label} for ${form.mentor.name}`}
      contents="fields"
      origin="end"
      width="lg"
      triggerClassName={
        icon
          ? "inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-fg transition hover:bg-fill hover:text-ink data-[open]:bg-fill data-[open]:text-ink sm:h-7 sm:w-7"
          : buttonClasses("secondary", "sm")
      }
      trigger={icon ? <PencilIcon className="h-4 w-4" /> : label}
    >
      <PayRateForm {...form} />
    </Popover>
  );
}

/**
 * Every save adds a rate; none changes an old one. That is the whole of how a
 * mistake is fixed — save again from the same day — so the hint says it where
 * the mistake would be made. The server checks all of it again.
 */
function PayRateForm({ mentor, programs, defaultProgramId = "", days }: RateFormProps) {
  const [result, action, save] = useSaveState(setMentorRate);
  const close = usePopoverClose();
  const failed = result && !result.ok ? result : null;
  const errorOn = (field: string) => (failed?.field === field ? failed.error : undefined);
  const refill = (field: string, fallback = "") => failed?.values?.[field] ?? fallback;

  // Saved: the rate is on the page behind, so the panel gets out of its way.
  useEffect(() => {
    if (!result?.ok) return;
    toast({ message: result.message ?? "Saved." });
    close?.();
  }, [result, close]);

  return (
    // Keyed on the result, so a failed save remounts with what was typed.
    <form key={JSON.stringify(result)} action={action} className="space-y-3">
      <h3 className="text-sm font-semibold text-ink">Rate for {mentor.name}</h3>
      <input type="hidden" name="mentorId" value={mentor.id} />
      <Field label="Dollars an hour" required error={errorOn("dollarsPerHour")} hint="0 pays nothing from that day.">
        <Input
          name="dollarsPerHour"
          inputMode="decimal"
          autoComplete="off"
          required
          placeholder="25.00"
          defaultValue={refill("dollarsPerHour")}
          aria-invalid={Boolean(errorOn("dollarsPerHour"))}
        />
      </Field>
      <Field
        label="Applies to"
        error={errorOn("programId")}
        hint="One program's own rate wins there over the rate for all programs."
      >
        <Select
          name="programId"
          ariaLabel="Applies to"
          options={programs}
          placeholder="All programs"
          required={false}
          defaultValue={refill("programId", defaultProgramId)}
          invalid={Boolean(errorOn("programId"))}
        />
      </Field>
      <Field
        label="Starts on"
        required
        error={errorOn("effectiveFrom")}
        hint="Same day again replaces a mistake."
      >
        <DateField
          name="effectiveFrom"
          min={days.min}
          max={days.max}
          required
          defaultValue={refill("effectiveFrom", days.today)}
          invalid={Boolean(errorOn("effectiveFrom"))}
          label="Rate starts on"
        />
      </Field>
      <div>
        <SubmitButton pendingText="Saving…">Save rate</SubmitButton>
        {/* Field errors print under their field; anything else, here. */}
        <SaveState
          state={failed && !(failed.field && failed.field !== "mentorId") ? save : { kind: "idle" }}
        />
      </div>
    </form>
  );
}
