import { formatShortDateTime } from "@/lib/format";
import { programToday, programWallClock } from "@/lib/when";

/**
 * Admin notes on a student: the rules both the form and the action read.
 *
 * A note is what the program's admins tell each other about somebody: a
 * payment that came late, a penalty, why a date was moved. It is the comment
 * on a cell of the tracking sheet, kept on the student's page instead.
 */

/** Long enough for an account of a payment, short enough to stay a note. */
export const MAX_STUDENT_NOTE = 2000;

const DAY = 24 * 60 * 60 * 1000;

/**
 * When a note was written, the way a comment says it: "Today, 14:51",
 * "Yesterday, 09:05", then the date. On Tashkent's clock, as every time in
 * the app is.
 */
export function formatNoteTime(at: Date, now: Date = new Date()): string {
  const day = programToday(at);
  if (day !== programToday(now) && day !== programToday(new Date(now.getTime() - DAY))) {
    return formatShortDateTime(at);
  }
  const wall = programWallClock(at);
  const hh = String(wall.getUTCHours()).padStart(2, "0");
  const mm = String(wall.getUTCMinutes()).padStart(2, "0");
  return `${day === programToday(now) ? "Today" : "Yesterday"}, ${hh}:${mm}`;
}
