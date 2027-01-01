"use client";

import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";

const SEEN = "new-version-notice";

/**
 * "freshlog has been updated", once, when the new version became everyone's.
 * A native modal, so the browser holds the focus and Escape closes it. However
 * it is closed, it has been read. Who is shown it: lib/new-version.ts.
 */
export function NewVersionNotice() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    try {
      // This browser remembers too: a page kept from before the press, or a
      // press whose request was lost, must not ask again.
      if (localStorage.getItem(SEEN)) return;
    } catch {}
    ref.current?.showModal();
  }, []);
  const close = () => ref.current?.close();
  const read = () => {
    try {
      localStorage.setItem(SEEN, "1");
    } catch {}
    void fetch("/api/look", { method: "POST", body: "told", keepalive: true }).catch(() => {});
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="new-version-title"
      aria-describedby="new-version-text"
      data-no-pull
      onClose={read}
      // The panel fills the dialog, so a press on the dialog itself is a press
      // on the dimmed page around it.
      onClick={(e) => e.target === e.currentTarget && close()}
      className="modal-in m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/30 backdrop:backdrop-blur-sm"
    >
      <div className="p-6">
        <h2 id="new-version-title" className="text-lg font-semibold">
          freshlog has been updated
        </h2>
        <p id="new-version-text" className="mt-2 text-body text-muted-fg">
          Everyone now has the new version, so it looks the same for all of us.
          Your pages and information have not changed.
        </p>
        <div className="mt-5">
          <Button onClick={close}>OK</Button>
        </div>
      </div>
    </dialog>
  );
}
