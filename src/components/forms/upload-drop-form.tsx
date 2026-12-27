"use client";

import { useState } from "react";

import { toSquareImage } from "@/components/forms/profile-forms";
import { buttonClasses } from "@/components/ui/button";
import { dropUpload } from "@/lib/actions/connect";
import type { ActionState } from "@/lib/actions/shared";
import { cn } from "@/lib/cn";
import { UPLOAD_PURPOSES, type UploadPurpose } from "@/lib/mcp/upload-purposes";
import { toScreenshot } from "@/lib/shrink-image";

/**
 * One picture, dropped or picked, sent the moment it is chosen. It is shrunk
 * here first, the way the website's own form for the same purpose shrinks it, so
 * a phone photo is under the server's limit before it leaves the browser.
 */
export function UploadDropForm({
  uploadId,
  purpose,
  purposeName,
  ready,
}: {
  uploadId: string;
  purpose: UploadPurpose;
  purposeName: string;
  /** Whether a picture is there already; choosing another replaces it. */
  ready: boolean;
}) {
  const [state, setState] = useState<ActionState>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function send(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setState(null);
    try {
      const small = UPLOAD_PURPOSES[purpose].square ? await toSquareImage(file) : await toScreenshot(file);
      const body = new FormData();
      body.set("uploadId", uploadId);
      body.set("file", small, "upload");
      setState(await dropUpload(null, body));
    } catch {
      setState({ ok: false, error: "That image couldn't be read. Try a PNG or JPEG." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        void send(event.dataTransfer.files[0]);
      }}
      className={cn(
        "flex min-h-40 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-line px-4 py-3 text-center",
        over && "bg-fill"
      )}
    >
      <p className="text-body text-muted-fg">
        {purposeName}. Drop it here, or choose it from this device. PNG, JPEG or WebP.
      </p>
      <label className={buttonClasses("primary", "md", cn("cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-brand", busy && "pointer-events-none opacity-60"))}>
        {busy ? "Uploading…" : ready || state?.ok ? "Replace picture" : "Choose picture"}
        <input
          type="file"
          accept={UPLOAD_PURPOSES[purpose].accept}
          disabled={busy}
          className="sr-only"
          onChange={(event) => {
            void send(event.target.files?.[0]);
            // So picking the same file again after an error is a change.
            event.target.value = "";
          }}
        />
      </label>
      <p role="status" className={cn("text-sm", state && !state.ok ? "text-danger-ink" : "text-muted-fg")}>
        {state
          ? state.ok
            ? state.message
            : state.error
          : ready
            ? "The picture is here. Go back to your AI app and tell it so."
            : null}
      </p>
    </div>
  );
}
