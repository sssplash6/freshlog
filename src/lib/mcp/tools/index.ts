import type { AnyTool } from "@/lib/mcp/define";
import { account } from "@/lib/mcp/tools/account";
import { applications } from "@/lib/mcp/tools/applications";
import { bugs } from "@/lib/mcp/tools/bugs";
import { home } from "@/lib/mcp/tools/home";
import { hours } from "@/lib/mcp/tools/hours";
import { insights } from "@/lib/mcp/tools/insights";
import { interviews } from "@/lib/mcp/tools/interviews";
import { mentors } from "@/lib/mcp/tools/mentors";
import { partners } from "@/lib/mcp/tools/partners";
import { platform } from "@/lib/mcp/tools/platform";
import { programs } from "@/lib/mcp/tools/programs";
import { results } from "@/lib/mcp/tools/results";
import { sessions } from "@/lib/mcp/tools/sessions";
import { students } from "@/lib/mcp/tools/students";
import { work } from "@/lib/mcp/tools/work";

/**
 * Every tool, one file per area, in the order an app is shown them. The order is
 * part of the answer: a list that came back shuffled would read as a new one.
 *
 * tools.test.ts holds each of these to the rules in define.ts.
 */
export const TOOLS: readonly AnyTool[] = [
  ...account,
  ...home,
  ...students,
  ...hours,
  ...applications,
  ...results,
  ...sessions,
  ...work,
  ...interviews,
  ...programs,
  ...mentors,
  ...platform,
  ...insights,
  ...partners,
  ...bugs,
];
