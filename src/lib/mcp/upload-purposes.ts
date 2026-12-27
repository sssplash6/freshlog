import { AVATAR_ACCEPT, AVATAR_MAX_BYTES, AVATAR_PX } from "@/lib/avatar";
import { BUG_SHOT_MAX_BYTES, BUG_SHOT_MAX_EDGE } from "@/lib/bugs";
import { RESULT_PHOTO_ACCEPT, RESULT_PHOTO_MAX_BYTES, RESULT_PHOTO_PX } from "@/lib/result-photos";

/**
 * What a file dropped at /connect/upload can be for. One entry per action that
 * takes a file, with that action's own limits, so a file the page accepts is one
 * the action will accept.
 *
 * No `server-only` here: the page shrinks the picture in the browser, as the
 * website's own forms do, and needs these numbers to do it.
 */
export const UPLOAD_PURPOSES = {
  profile_picture: { name: "Profile picture", accept: AVATAR_ACCEPT, maxBytes: AVATAR_MAX_BYTES, edge: AVATAR_PX, square: true },
  result_photo: { name: "Photo for a results card", accept: RESULT_PHOTO_ACCEPT, maxBytes: RESULT_PHOTO_MAX_BYTES, edge: RESULT_PHOTO_PX, square: false },
  bug_screenshot: { name: "Screenshot for a bug report", accept: RESULT_PHOTO_ACCEPT, maxBytes: BUG_SHOT_MAX_BYTES, edge: BUG_SHOT_MAX_EDGE, square: false },
} as const satisfies Record<string, { name: string; accept: string; maxBytes: number; edge: number; square: boolean }>;

export type UploadPurpose = keyof typeof UPLOAD_PURPOSES;

export const UPLOAD_PURPOSE_NAMES = Object.keys(UPLOAD_PURPOSES) as [UploadPurpose, ...UploadPurpose[]];

export function isUploadPurpose(value: string): value is UploadPurpose {
  return Object.hasOwn(UPLOAD_PURPOSES, value);
}
