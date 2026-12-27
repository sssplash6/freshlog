"use client";

import { startTransition, useActionState, useId, useState } from "react";

import { InfoIcon } from "@/components/icons";
import { Popover } from "@/components/ui/popover";
import { RequiredMark } from "@/components/ui/required-mark";
import { Switch } from "@/components/ui/switch";
import { setMentorAccessRule } from "@/lib/actions/mentor-access";
import {
  ABILITIES,
  ACCESS_LEVELS,
  MENTOR_ACCESS,
  type Ability,
  type AccessRules,
  type MentorAccess,
  type RulesByLevel,
} from "@/lib/mentor-access";

/**
 * What one kind of access means, behind an "i". Read from the rules in force,
 * so it stays true after a platform admin changes them.
 */
function AccessInfo({ label, rules }: { label: string; rules: AccessRules }) {
  return (
    <Popover
      label={`What ${label.toLowerCase()} means`}
      contents="fields"
      origin="start"
      width="lg"
      triggerClassName="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-fg transition-colors hover:bg-fill hover:text-ink focus-visible:outline-2 focus-visible:outline-brand sm:h-8 sm:w-8"
      trigger={<InfoIcon className="h-4 w-4" />}
    >
      <div className="space-y-2 p-3">
        <p className="text-body font-semibold text-ink">{label}</p>
        <ul className="list-disc space-y-1.5 pl-4 text-sm text-muted-fg">
          {ABILITIES.map((a) => (
            <li key={a.key}>{rules[a.key] ? a.on : a.off}</li>
          ))}
        </ul>
      </div>
    </Popover>
  );
}

/**
 * General or limited, each with its "i". On the register forms nothing is
 * picked for the admin: which students a new mentor sees is asked, not assumed.
 */
export function MentorAccessField({
  rules,
  value,
  disabledHint,
}: {
  rules: RulesByLevel;
  /** What the mentor has now; left out for a new one. */
  value?: MentorAccess;
  /** Set when this reader may not change it, saying who may. Nothing is posted. */
  disabledHint?: string;
}) {
  const [missing, setMissing] = useState(false);
  const errorId = useId();
  return (
    <fieldset className="mt-3" disabled={Boolean(disabledHint)}>
      <legend className="text-sm font-medium text-ink">
        Access
        {value === undefined && <RequiredMark />}
      </legend>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {ACCESS_LEVELS.map((level) => (
          <div
            key={level.value}
            className="choice flex items-center rounded-lg bg-fill pr-1 has-checked:bg-brand-soft"
          >
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 py-2 pl-3.5 pr-1 text-body text-ink has-disabled:cursor-default">
              <input
                type="radio"
                name="access"
                value={level.value}
                required
                defaultChecked={value === level.value}
                aria-describedby={missing ? errorId : undefined}
                onInvalid={() => setMissing(true)}
                onChange={() => setMissing(false)}
                className="h-4 w-4 shrink-0 accent-brand"
              />
              {level.label}
            </label>
            <AccessInfo label={level.label} rules={rules[level.value]} />
          </div>
        ))}
      </div>
      {missing && (
        <p id={errorId} role="alert" className="mt-1 text-xs font-medium text-danger-ink">
          Pick general or limited access.
        </p>
      )}
      {disabledHint && <p className="mt-1 text-xs text-muted-fg">{disabledHint}</p>}
    </fieldset>
  );
}

/** One switch: what a kind of mentor may do, saved as it is flipped. */
function RuleSwitch({ level, ability, on, name }: { level: MentorAccess; ability: Ability; on: boolean; name: string }) {
  const [shown, setShown] = useState(on);
  const [result, save] = useActionState(setMentorAccessRule, null);
  // A refused flip goes back to what is saved.
  const [seen, setSeen] = useState(result);
  if (seen !== result) {
    setSeen(result);
    if (result && !result.ok) setShown(on);
  }
  const error = result && !result.ok ? result.error : null;
  const flip = (next: boolean) => {
    setShown(next);
    const data = new FormData();
    data.set("level", level);
    data.set("ability", ability);
    data.set("on", String(next));
    startTransition(() => save(data));
  };
  return (
    <span className="flex flex-col items-center gap-1">
      <Switch checked={shown} onChange={(e) => flip(e.target.checked)} aria-label={name} />
      {error && (
        <span role="alert" className="text-xs font-medium text-danger-ink">
          {error}
        </span>
      )}
    </span>
  );
}

/** What general and limited access each allow, for every mentor of that kind. */
export function MentorAccessRules({
  rules,
  counts,
}: {
  rules: RulesByLevel;
  counts: Record<MentorAccess, number>;
}) {
  const short = { [MENTOR_ACCESS.GENERAL]: "General", [MENTOR_ACCESS.LIMITED]: "Limited" };
  const grid = "grid grid-cols-[minmax(0,1fr)_4.75rem_4.75rem] items-center gap-x-3 px-4 sm:px-5";
  return (
    <div className="divide-y divide-line">
      <div className={`${grid} py-2 text-xs text-muted-fg`}>
        <span>Mentors can</span>
        {ACCESS_LEVELS.map((l) => (
          <span key={l.value} className="text-center">
            <span className="block font-medium text-ink">{short[l.value]}</span>
            {counts[l.value]} {counts[l.value] === 1 ? "mentor" : "mentors"}
          </span>
        ))}
      </div>
      {ABILITIES.map((a) => (
        <div key={a.key} className={`${grid} py-3`}>
          <span className="min-w-0">
            <span className="block text-body text-ink">{a.label}</span>
            <span className="block text-xs text-muted-fg">Off: {a.off}</span>
          </span>
          {ACCESS_LEVELS.map((l) => (
            <RuleSwitch
              key={l.value}
              level={l.value}
              ability={a.key}
              on={rules[l.value][a.key]}
              name={`${l.label}: ${a.label}`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
