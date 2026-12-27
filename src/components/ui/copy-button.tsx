"use client";

import { useRef, useState } from "react";

import { CheckIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

/**
 * A button that copies `value`, for something whose whole point is to be pasted
 * elsewhere. `CopyText` is for a value people mostly read.
 */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  return (
    <Button
      variant="secondary"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          // Clipboard denied: the value is beside the button to select by hand.
          return;
        }
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1400);
      }}
    >
      <span aria-live="polite" className="inline-flex items-center gap-2">
        {copied && <CheckIcon className="h-4 w-4" />}
        {copied ? "Copied" : label}
      </span>
    </Button>
  );
}
