/**
 * Photos on a student's Results card: the rules both sides of the upload agree
 * on. Like avatars (lib/avatar.ts), a photo is resized and re-encoded in the
 * BROWSER, which keeps it under the 1MB server-action body limit without a
 * native image dependency; the server re-checks the size and sniffs the bytes.
 *
 * No `server-only` here: the client form needs these too.
 */

/** The long edge a photo is stored at — sharp on a card, readable as a letter. */
export const RESULT_PHOTO_PX = 1600;

/** Server-side ceiling. A 1600px WebP of a letter or a face lands at 100–400KB. */
export const RESULT_PHOTO_MAX_BYTES = 900 * 1024;

/** Enough for a season's letters and a few pictures, not an album. */
export const RESULT_PHOTO_LIMIT = 12;

/** What the file picker offers, including formats re-encoded away. */
export const RESULT_PHOTO_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/heic";

/** Where a photo is served from. Its bytes never change, so the id is the version. */
export function resultPhotoUrl(id: string): string {
  return `/api/result-photo/${id}`;
}
