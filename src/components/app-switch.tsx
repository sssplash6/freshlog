import { CheckIcon } from "@/components/icons";

/**
 * Consultations | Admissions programs: the way between Freshlog and the
 * Admissions Program app, for the people who have an account in both (asked
 * for on 7 December 2026, "like the Admin/Mentor one").
 *
 * Drawn as the Admin | Mentor switch is (`profile-switch.tsx`): two segments
 * on a grey track, the one you are in a white thumb and a label rather than a
 * control. The difference is what the other half does — it is not a lens over
 * the same pages but a different app, so it is a plain link to it, in the same
 * tab, and nothing here is stored. Freshlog is always the side you are on.
 *
 * Only rendered when the shell was given an `href` (`admissionsSwitchHref`),
 * so everybody who is not in both apps sees exactly what they saw before.
 */
const HERE = "Consultations";
const THERE = "Admissions programs";

export function AppSwitch({ href }: { href: string }) {
  return (
    <nav
      aria-label="Switch app"
      className="flex w-full items-center gap-0.5 rounded-lg bg-fill p-0.5"
    >
      <span
        aria-current="page"
        className="flex min-h-8 flex-1 items-center justify-center rounded-md bg-surface px-2 text-xs font-semibold text-ink shadow-sm"
      >
        <span className="sr-only">You are in </span>
        {HERE}
      </span>
      <a
        href={href}
        title="Open the Admissions Program app"
        className="flex min-h-8 flex-1 items-center justify-center rounded-md px-2 text-center text-xs font-medium leading-snug text-muted-fg transition-colors hover:text-ink"
      >
        {THERE}
      </a>
    </nav>
  );
}

/**
 * The same switch as two menu rows, for the account menu below `lg` — where
 * the Admin | Mentor switch lives on a phone too, because the rail is gone.
 */
export function AppSwitchMenu({ href }: { href: string }) {
  return (
    <nav aria-label="Switch app" className="border-b border-line pb-1">
      <p className="px-3 pb-0.5 pt-1 text-xs text-muted-fg">App</p>
      <span
        aria-current="page"
        className="flex min-h-11 items-center justify-between rounded-lg px-3 text-body text-ink"
      >
        <span>
          <span className="sr-only">You are in </span>
          {HERE}
        </span>
        <CheckIcon className="h-4 w-4 text-brand" />
      </span>
      <a
        href={href}
        className="flex min-h-11 w-full items-center rounded-lg px-3 text-left text-body text-ink transition-colors hover:bg-fill"
      >
        {THERE}
      </a>
    </nav>
  );
}
