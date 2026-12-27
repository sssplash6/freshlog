import type { AnyTool } from "@/lib/mcp/define";
import { getHoursAnalytics } from "@/lib/mcp/tools/insights/hours";
import { listMyMentorReports, listRatings, rateMentor } from "@/lib/mcp/tools/insights/ratings";

/** Hours analytics, and what students think of their mentors. */

export const insights: AnyTool[] = [getHoursAnalytics, listRatings, listMyMentorReports, rateMentor];
