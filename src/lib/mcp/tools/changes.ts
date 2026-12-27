import type { ToolResult } from "@/lib/mcp/define";

/**
 * What a save moved, the old value beside the new.
 *
 * On the website the person sees the field before they change it. In a chat the
 * answer is all they get, so a save that only says "Saved." can't be checked, and
 * a wrong one can't be put right: nobody knows what stood there.
 */

type Value = string | number | boolean | null | undefined;

const show = (value: Value) => (value === null || value === undefined || value === "" ? "nothing" : value === true ? "yes" : value === false ? "no" : String(value));

/** One sentence for each that differs: "GPA: 3.7 before, 3.9 now." */
export const whatChanged = (fields: readonly (readonly [name: string, before: Value, after: Value])[]): string[] =>
  fields.flatMap(([name, before, after]) => (show(before) === show(after) ? [] : [`${name}: ${show(before)} before, ${show(after)} now.`]));

/** An answer with more lines under its first words, when it worked. */
export function withLines(result: ToolResult, lines: readonly string[], value: Record<string, unknown> = {}): ToolResult {
  const [first, ...rest] = result.content;
  if (result.isError || first?.type !== "text") return result;
  const text = [first.text, ...lines].join("\n");
  const structured = { ...result.structuredContent, ...value };
  return {
    ...result,
    content: [{ type: "text", text }, ...rest, ...(Object.keys(value).length > 0 ? [{ type: "text" as const, text: JSON.stringify(value) }] : [])],
    ...(Object.keys(structured).length > 0 ? { structuredContent: { ...structured, message: text } } : {}),
  };
}
