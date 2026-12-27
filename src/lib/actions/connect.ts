"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/lib/actions/shared";
import { getCurrentUser } from "@/lib/dal";
import { mcpEnabled } from "@/lib/mcp/config";
import { endGrant } from "@/lib/mcp/oauth/grants";
import { keepUpload, uploadPath } from "@/lib/mcp/uploads";

/** Disconnect one of your own AI apps, now: its next request is refused. */
export async function disconnectApp(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  // Nothing to say when it was not there: the list redraws without it either way.
  await endGrant(user.id, String(formData.get("grantId") ?? ""));
  revalidatePath("/connect");
}

/** The picture dropped at /connect/upload/[id], kept for the tool that asked for it. */
export async function dropUpload(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Sign in to do that." };
  if (!mcpEnabled()) return { ok: false, error: "Uploads for AI apps are turned off." };
  const id = String(formData.get("uploadId") ?? "");
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "Choose a file first." };
  const kept = await keepUpload(user.id, id, file);
  if (!kept.ok) return kept;
  revalidatePath(uploadPath(id));
  return { ok: true, message: "Uploaded. Go back to your AI app and tell it the picture is there." };
}
