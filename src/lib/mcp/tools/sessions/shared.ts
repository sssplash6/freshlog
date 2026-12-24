import type { ActionState } from "@/lib/actions/shared";
import { scopeIsEmpty } from "@/lib/authz";
import { USER_STATUS } from "@/lib/constants";
import type { ToolContext } from "@/lib/mcp/context";
import * as z from "zod";

/** What the session and work tools share: who they are listed for, and the words they take and give. */

/** They may change some program's records. */
export const writes = async ({ facts }: ToolContext): Promise<boolean> => !scopeIsEmpty(await facts.writeScope());

/** A mentor whose account is active: the only kind the session and task actions take. */
export const activeMentor = ({ user, facts }: ToolContext): boolean =>
  facts.isMentor && user.status === USER_STATUS.ACTIVE;

/** They may correct something somewhere: their own work as a mentor, or a program they administer. */
export const corrects = async (ctx: ToolContext): Promise<boolean> => activeMentor(ctx) || (await writes(ctx));

/** They read sessions and work from some side: their own as a student, or as a mentor or staff. */
export const takesPart = async ({ facts }: ToolContext): Promise<boolean> =>
  facts.isStudent || facts.isMentor || (await facts.isStaff());

/** The website keeps these in capitals; a tool takes and gives them in lower case. */
export const lower = (word: string): string => word.toLowerCase();

export const attendanceWord = z.enum(["attended", "late", "absent", "rescheduled"]);
export const kindWord = z.enum(["plan", "extra"]);

/** A refusal's field by the name the tool gives it, so the caller is not sent to an argument it doesn't have. */
export function withOurNames(state: ActionState, names: Record<string, string>): ActionState {
  if (!state || state.ok || !state.field) return state;
  return { ...state, field: names[state.field] ?? state.field };
}
