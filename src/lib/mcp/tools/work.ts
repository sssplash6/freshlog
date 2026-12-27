import type { AnyTool } from "@/lib/mcp/define";
import { classes } from "@/lib/mcp/tools/work/classes";
import { mentorTasks } from "@/lib/mcp/tools/work/mentor-tasks";
import { planItems } from "@/lib/mcp/tools/work/plan-items";
import { studentTasks } from "@/lib/mcp/tools/work/student-tasks";

/** Plan items, student tasks, mentor tasks and classes. */

export const work: AnyTool[] = [...planItems, ...studentTasks, ...mentorTasks, ...classes];
