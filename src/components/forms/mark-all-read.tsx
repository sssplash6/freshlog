"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

/** How often, and how many times, the page is woken after the save. */
const WAKE_MS = 250;
const WAKES = 12;

/**
 * "Mark all read", which answers at once and lets the page follow.
 *
 * As a plain form action the notices were read and the screen stood still: the
 * refreshed page had arrived, and React showed it only at the next thing that
 * happened on the page — a scroll, a tap. On a phone nothing happens, so the
 * button looked dead (measured December 2026: 5 presses of 8). So the button
 * says it is done as soon as the server has saved, and wakes React a few times
 * until the new page is in, which takes this button away with the unread list.
 *
 * `action` stays on the form for a press that lands before the page is live.
 */
export function MarkAllRead({
  action,
  children,
}: {
  action: () => Promise<void>;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<"idle" | "saving" | "done" | "failed">("idle");
  const [wakes, setWakes] = useState(0);

  useEffect(() => {
    if (state !== "done") return;
    // Still here after the last one: something new came in meanwhile, so the
    // button goes back to work.
    const t = setTimeout(
      () => (wakes < WAKES ? setWakes(wakes + 1) : setState("idle")),
      WAKE_MS
    );
    return () => clearTimeout(t);
  }, [state, wakes]);

  async function submit() {
    setState("saving");
    setWakes(0);
    try {
      await action();
      setState("done");
    } catch {
      setState("failed");
    }
  }

  return (
    <form
      action={action}
      onSubmit={(e) => {
        e.preventDefault();
        if (state !== "saving") void submit();
      }}
    >
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        className="sm:-mr-3"
        disabled={state === "saving" || state === "done"}
        aria-live="polite"
      >
        {state === "saving"
          ? "Marking…"
          : state === "done"
            ? "Marked read"
            : state === "failed"
              ? "Not saved. Try again"
              : children}
      </Button>
    </form>
  );
}
