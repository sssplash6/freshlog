"use client";

import { useEffect, useReducer } from "react";

/** After an answer from the server, when to look again: soon, then less often. */
const WAKE_AT_MS = [60, 250, 700, 1500, 3000];

/**
 * Makes sure a refreshed page is shown when it arrives, not at the next scroll.
 *
 * Every save here revalidates, so its answer carries the page rendered again,
 * and React shows that as a transition. If a part of it is still on its way,
 * React puts the transition aside and is to be woken when the part lands.
 * Sometimes that wake-up is lost (Next 16.2.10; 1 of 20 still in 16.5.3): the
 * save is done, the new page is in the browser, and the screen stands still
 * until anything at all changes, such as a scroll. Pressing "Mark all read"
 * did that 8 times in 20 (December 2026), and a phone in a hand is not
 * scrolling, so the button looked dead.
 *
 * Any state change on the page makes React take up what it put aside. So this
 * one, which draws nothing, changes its own a few times after each answer. It
 * hears of answers from the browser's own list of requests: that covers every
 * action, refresh and navigation, and no form has to remember to call it.
 */
export function PageWakes() {
  const [, wake] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (typeof PerformanceObserver === "undefined") return;
    let timers: ReturnType<typeof setTimeout>[] = [];

    const observer = new PerformanceObserver((list) => {
      const answered = list
        .getEntries()
        .some(
          (e) =>
            (e as PerformanceResourceTiming).initiatorType === "fetch" &&
            e.name.startsWith(window.location.origin)
        );
      if (!answered) return;
      timers.forEach(clearTimeout);
      timers = WAKE_AT_MS.map((ms) => setTimeout(wake, ms));
    });
    try {
      observer.observe({ type: "resource" });
    } catch {
      return; // A browser without it is where it was.
    }
    return () => {
      observer.disconnect();
      timers.forEach(clearTimeout);
    };
  }, []);

  return null;
}
