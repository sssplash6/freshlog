"use client";

import { startTransition, useActionState, useState } from "react";

import { Switch } from "@/components/ui/switch";
import { setAiAccess } from "@/lib/actions/ai-access";

/** One person's AI access, saved as it is flipped. */
export function AiAccessSwitch({ userId, name, on }: { userId: string; name: string; on: boolean }) {
  const [shown, setShown] = useState(on);
  const [result, save] = useActionState(setAiAccess, null);
  // A refused flip goes back to what is saved.
  const [seen, setSeen] = useState(result);
  if (seen !== result) {
    setSeen(result);
    if (result && !result.ok) setShown(on);
  }
  const flip = (next: boolean) => {
    setShown(next);
    const data = new FormData();
    data.set("userId", userId);
    data.set("on", String(next));
    startTransition(() => save(data));
  };
  return (
    <span className="flex flex-col items-end gap-1">
      <Switch checked={shown} onChange={(e) => flip(e.target.checked)} aria-label={`Claude and ChatGPT for ${name}`} />
      {result && !result.ok && (
        <span role="alert" className="text-xs font-medium text-danger-ink">
          {result.error}
        </span>
      )}
    </span>
  );
}
