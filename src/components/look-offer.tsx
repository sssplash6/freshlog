"use client";

import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { noteLook, offerAnswered, offerDue, switchLook } from "@/lib/look";

/**
 * The one-time offer of the new version. A native modal, so the browser holds
 * the focus and Escape closes it. However it is closed, that is the answer: the
 * account menu keeps the switch for later.
 *
 * It is on every signed-in page, so it also notes which version is open.
 */
export function LookOffer({ userId }: { userId: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (offerDue()) ref.current?.showModal();
  }, []);
  // Also when the page is looked at again: a phone keeps one open for days.
  useEffect(() => {
    const note = () => void noteLook(userId);
    note();
    document.addEventListener("visibilitychange", note);
    return () => document.removeEventListener("visibilitychange", note);
  }, [userId]);
  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      aria-labelledby="look-offer-title"
      aria-describedby="look-offer-text"
      data-no-pull
      onClose={offerAnswered}
      // The panel fills the dialog, so a press on the dialog itself is a press
      // on the dimmed page around it.
      onClick={(e) => e.target === e.currentTarget && close()}
      className="modal-in m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/30 backdrop:backdrop-blur-sm"
    >
      <div className="p-6">
        <h2 id="look-offer-title" className="text-lg font-semibold">
          Try the new version of freshlog
        </h2>
        <p id="look-offer-text" className="mt-2 text-body text-muted-fg">
          The same pages and information in a new design. To switch back at any
          time, press your picture.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={() => switchLook("new")}>Switch to new version</Button>
          <Button variant="secondary" onClick={close}>
            Not now
          </Button>
        </div>
      </div>
    </dialog>
  );
}
