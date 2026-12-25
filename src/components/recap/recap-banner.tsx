import Link from "next/link";

import { ChevronRightIcon } from "@/components/icons";
import { LOGO, SHIELD_BOX } from "@/components/recap/recap-art";
import { RECAP_BANNER_UNTIL } from "@/lib/recap";

/** The way in to /recap, on both homes, until February. */
export function RecapBanner({ side, now }: { side: "student" | "mentor"; now: Date }) {
  if (now >= RECAP_BANNER_UNTIL) return null;
  return (
    <Link
      href={side === "mentor" ? "/recap?as=mentor" : "/recap"}
      className="flex min-h-16 items-center gap-3 rounded-xl bg-brand px-4 py-3 text-on-brand shadow-sm transition-colors hover:bg-brand-dark sm:px-5"
    >
      <svg viewBox={`0 0 ${SHIELD_BOX.w} ${SHIELD_BOX.h}`} fill="currentColor" className="h-9 w-auto shrink-0" aria-hidden="true">
        <path d={LOGO[0]} />
        <path d={LOGO[1]} />
      </svg>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-semibold">Your 2026 on freshlog</span>
        <span className="block text-xs">
          {side === "mentor" ? "The hours you gave, and the people you gave them to." : "Your hours, your people and your type."}
        </span>
      </span>
      <ChevronRightIcon className="h-4 w-4 shrink-0" />
    </Link>
  );
}
