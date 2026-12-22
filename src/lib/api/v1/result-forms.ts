import type { ResultReport } from "@/lib/api/v1/types";

/**
 * A result body (`ResultEntry`, `ResultReport`) as the FormData the website's
 * result form posts to `saveResult` and `reportResult`: each field under the
 * form's own name. Only the shape is judged here; what a field says (a year
 * on offer, an outcome its kind can answer, a score in range) is the action's
 * to check, in its words.
 */

type Bad = { field: string; error: string };

const TEXT = ["programId", "category", "exam", "subject", "title", "detail", "outcome", "score", "link", "testimonial"] as const;

/** `fields` (the path's ids) and the body's, or the field that isn't the right shape. */
export function resultForm(body: Record<string, unknown> | null, fields: Record<string, string>): FormData | Bad {
  const given = (body ?? {}) as Partial<Record<keyof ResultReport, unknown>>;
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  for (const key of TEXT) {
    const value = given[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return { field: key, error: "That isn't a valid value." };
    form.set(key, value);
  }
  const { attendanceYear, fullAid } = given;
  if (attendanceYear !== undefined && attendanceYear !== null) {
    if (!Number.isInteger(attendanceYear)) return { field: "attendanceYear", error: "Pick the year of attendance." };
    form.set("attendanceYear", String(attendanceYear));
  }
  if (fullAid !== undefined && typeof fullAid !== "boolean") return { field: "fullAid", error: "That isn't a valid value." };
  // A checkbox, as the page's: "on" or absent.
  if (fullAid) form.set("fullAid", "on");
  return form;
}
