import "server-only";

import * as z from "zod";

import type { ToolContext } from "@/lib/mcp/context";
import { data, defineTool, refused, type AnyTool, type ToolKind, type ToolResult } from "@/lib/mcp/define";
import { runTool } from "@/lib/mcp/run";
import { inputSchemaOf } from "@/lib/mcp/schema";
import { TOOLS } from "@/lib/mcp/tools";

/**
 * The compact address: the same tools behind four.
 *
 * An app that copes badly with two hundred tools is shown one that finds a tool
 * and three that run one. There are three and not one because the kind is what
 * an app asks its person about: a single "run anything" would have to be marked
 * destructive, and every question would come with a warning.
 *
 * `find_tools` is a tool like any other. The three runners are not run through
 * `runTool` themselves: they hand the call to it, so what is counted, guarded
 * and recorded is the tool that did the work, under its own name.
 */

const RUNNER: Record<ToolKind, string> = {
  read: "run_read_tool",
  write: "run_change_tool",
  destructive: "run_destructive_tool",
};

/**
 * How much of the tools one answer describes, in characters of their JSON. An
 * answer holds it twice, as text and as an object, and has to stay under
 * MAX_ANSWER_CHARS with both.
 */
const PAGE_CHARS = 16_000;

/** `tools` are the ones this person has on this connection, already narrowed. */
export function findTools(tools: readonly AnyTool[]): AnyTool {
  const groups = [...new Set(tools.map((tool) => tool.group))];
  return defineTool({
    name: "find_tools",
    title: "Find a tool",
    description: `Finds what this connector can do. Start here: search by what you want done ("log a session", "student hours") or list a group. Search in English, whatever language the person writes in, then call the tool named in run_with, passing its name and its arguments. Groups: ${groups.join(", ")}.`,
    group: "tools",
    kind: "read",
    input: z
      .object({
        query: z.string().trim().max(200).optional().describe("A few English words for what you want to do, whatever language the person writes in. Leave out to list."),
        group: z.string().trim().max(40).optional().describe("Only this group."),
        limit: z.number().int().min(1).max(25).default(10).describe("How many to return, 1 to 25. Fewer come back when their descriptions are long."),
        offset: z.number().int().min(0).default(0).describe("How many to skip, to read on from an earlier answer."),
      })
      .strict(),
    available: () => true,
    run: async (_ctx, { query, group, limit, offset }) => {
      const found = ranked(
        group ? tools.filter((tool) => tool.group === group.toLowerCase()) : tools,
        query ?? ""
      );
      if (found.length === 0) {
        return data(
          { tools: [], total: 0, next_offset: null },
          `No tool matches. Search in English with other words, or list a group: ${groups.join(", ")}.`
        );
      }
      const page: ReturnType<typeof described>[] = [];
      let chars = 0;
      for (const tool of found.slice(offset, offset + limit)) {
        const one = described(tool);
        chars += JSON.stringify(one).length;
        // One always comes back, or reading on would never end.
        if (page.length > 0 && chars > PAGE_CHARS) break;
        page.push(one);
      }
      const end = offset + page.length;
      return data({
        tools: page,
        total: found.length,
        next_offset: page.length > 0 && end < found.length ? end : null,
      });
    },
  });
}

const described = (tool: AnyTool) => ({
  name: tool.name,
  title: tool.title,
  group: tool.group,
  description: tool.description,
  run_with: RUNNER[tool.kind],
  arguments: inputSchemaOf(tool),
});

/** Words that are in every request and say nothing about which tool it wants. */
const FILLER = new Set(
  "a all am an and any anybody anyone are as at be been by can could did do does every everybody everyone for from get give had has have he her him his how i in into is it its let look make may me my need of on one or our out please see she should show so some somebody someone tell that the their them there these they this those to up us want was we were what when where which who whose will with would you your".split(" ")
);

const wordsIn = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** "sessions" finds "session", "logged" finds "log", and "approving" finds "approve". */
function stem(word: string): string {
  const cut = word.replace(/(ing|ed|s)$/, "");
  if (cut.length < 3) return word;
  return cut.length < word.length - 1 ? cut.replace(/([^aeiousl])\1$/, "$1") : cut;
}

/** From the start of a word, so that "rate" is not found in "separate". A short word only whole, or "log" finds "login". */
const finds = (asked: string, words: readonly string[]) =>
  words.some((word) => (asked.length > 3 ? word.startsWith(asked) : stem(word) === asked || word === asked));

/**
 * Best match first. A word in the name, the title or the keywords counts for
 * more than one in the description, and a word few tools have for more than one
 * that most have: "student" is everywhere, "overdrawn" is what was asked.
 */
function ranked(tools: readonly AnyTool[], query: string): AnyTool[] {
  if (query.trim() === "") return [...tools];
  const said = [...new Set(wordsIn(query))];
  const telling = said.filter((word) => !FILLER.has(word) && word.length > 1);
  // "What can you do" asks for the list. A question with no English in it matches nothing, and is told so.
  if (telling.length === 0) return said.length > 0 ? [...tools] : [];
  const asked = [...new Set(telling.map(stem))];
  const texts = tools.map((tool) => ({
    name: wordsIn(`${tool.name.replaceAll("_", " ")} ${tool.title} ${tool.keywords ?? ""}`),
    rest: wordsIn(`${tool.group} ${tool.description}`),
  }));
  const hits = asked.map((word) => texts.map(({ name, rest }) => (finds(word, name) ? 3 : 0) + (finds(word, rest) ? 1 : 0)));
  const rarity = hits.map((row) => Math.log(1 + tools.length / Math.max(1, row.filter((hit) => hit > 0).length)));
  return tools
    .map((tool, at) => ({ tool, at, score: hits.reduce((sum, row, word) => sum + row[at] * rarity[word], 0) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .map(({ tool }) => tool);
}

export type Runner = {
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  run: (ctx: ToolContext, given: unknown) => Promise<ToolResult>;
};

const RUNNER_WORDS: Record<ToolKind, { title: string; description: string }> = {
  read: {
    title: "Run a tool that looks something up",
    description: "Runs one of the tools find_tools marks run_with: run_read_tool. It changes nothing.",
  },
  write: {
    title: "Run a tool that makes a change",
    description:
      "Runs one of the tools find_tools marks run_with: run_change_tool. It changes something in the person's name, and may email or notify others: the tool's own description says what.",
  },
  destructive: {
    title: "Run a tool that deletes, gives access or can't be undone",
    description:
      "Runs one of the tools find_tools marks run_with: run_destructive_tool. These delete, revoke, replace, move money, give somebody access or can't be taken back. Tell the person exactly what will happen, with names and amounts, and go on only when they say so.",
  },
};

export const RUNNER_INPUT = {
  type: "object",
  properties: {
    name: { type: "string", description: "The tool's name, from find_tools." },
    arguments: {
      type: "object",
      description: "The tool's own arguments, as find_tools describes them. Leave out when it takes none.",
      additionalProperties: true,
    },
  },
  required: ["name"],
  additionalProperties: false,
} as const;

/**
 * One runner for each kind. A name is looked for among everybody's tools and not
 * only this person's: `runTool` asks whose it is, and an attempt at a tool that
 * is not theirs has to reach it to be counted and recorded.
 */
export function runners(kinds: readonly ToolKind[]): Runner[] {
  return kinds.map((kind) => ({
    name: RUNNER[kind],
    ...RUNNER_WORDS[kind],
    kind,
    run: async (ctx, given) => {
      const { name, arguments: args } = (given ?? {}) as { name?: unknown; arguments?: unknown };
      const tool = TOOLS.find((one) => one.name === name);
      if (!tool) return refused("There's no tool with that name. Look for it with find_tools.", "name");
      // The kind is what the person was asked about, so a deletion cannot be sent
      // through the runner that says it changes nothing.
      const wrongWay = tool.kind === kind ? undefined : `name: ${tool.name} runs with ${RUNNER[tool.kind]}, not ${RUNNER[kind]}.`;
      return runTool(tool, ctx, readable(args), { wrongWay });
    },
  }));
}

/** Some apps write a nested object as its JSON. Read it; anything else is the tool's own check to refuse. */
function readable(args: unknown): unknown {
  if (typeof args !== "string") return args;
  if (args.trim() === "") return {};
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}
