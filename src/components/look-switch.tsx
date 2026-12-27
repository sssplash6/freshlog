"use client";

import { switchLook } from "@/lib/look";

/**
 * To the new version of the site and back, from the account menu. Both labels
 * are rendered and CSS shows the one that applies, as in `ThemeToggle`.
 */
export function LookSwitch() {
  return (
    <button
      type="button"
      onClick={() => switchLook(document.documentElement.dataset.look ? "old" : "new")}
      className="flex min-h-11 w-full cursor-pointer items-center rounded-lg px-3 text-left text-body text-ink transition-colors hover:bg-fill"
    >
      <span className="look-off">Switch to new version</span>
      <span className="look-on">Switch back to old version</span>
    </button>
  );
}
