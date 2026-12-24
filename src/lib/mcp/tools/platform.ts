import * as z from "zod";

import { removeProgramGrant, setPlatformAdmin, setProgramGrant } from "@/lib/actions/grants";
import type { ActionState } from "@/lib/actions/shared";
import { platformFor } from "@/lib/api/v1/platform";
import type { ToolContext } from "@/lib/mcp/context";
import { data, defineTool, done, formOf, fromActionState, id, pageOf, paging, refused, type AnyTool } from "@/lib/mcp/define";

/** Who may do what: access to programs, and the people who run the whole platform. */

const platformAdminsOnly = ({ facts }: ToolContext) => facts.platformAdmin;

const LEVELS = ["ADMIN", "LEADER", "SALES"] as const;

const NOBODY = "Nobody with that id can be given access. get_platform_access lists everybody who can.";
const NO_PROGRAM = "There's no program with one of those ids. get_platform_access lists them all.";

const programIds = z
  .array(id("A program, from get_platform_access."))
  .min(1)
  .max(50)
  .transform((ids) => [...new Set(ids)])
  .describe("The programs, by id. Programs not named are left alone.");

/**
 * The person as Platform settings lists them. The actions take any id at all, a
 * student's included; the page offers staff, mentors and whoever already holds
 * something, so the tools do too.
 */
async function listed({ user }: ToolContext, userId: string) {
  const platform = await platformFor(user);
  const row = platform?.people.find((p) => p.person.id === userId);
  return platform && row ? { row, programs: new Map(platform.programs.map((p) => [p.id, p.name])) } : null;
}

const getPlatformAccess = defineTool({
  name: "get_platform_access",
  title: "See who has access to what",
  description:
    "Who runs the whole platform and who holds which program at which level, with every program's id. Lists staff, mentors and anybody already holding access. Also the mentor sign-up domain, whether emails are really sent, and when the last weekly summary went out. Platform admins only.",
  group: "platform",
  kind: "read",
  input: z
    .object({
      search: z.string().trim().max(100).optional().describe("Part of a name or an email. Leave out for everybody."),
      with_access_only: z.boolean().default(false).describe("true: only people who hold a program or run the platform."),
      ...paging(100, 50),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async ({ user }, { search, with_access_only, limit, offset }) => {
    const platform = await platformFor(user);
    if (!platform) return refused(NOBODY);
    const nameOf = new Map(platform.programs.map((p) => [p.id, p.name]));
    const wanted = search?.toLowerCase();
    const people = platform.people.filter(
      (p) =>
        (!wanted || p.person.name.toLowerCase().includes(wanted) || p.person.email.toLowerCase().includes(wanted)) &&
        (!with_access_only || p.platformAdmin || p.grants.length > 0)
    );
    const { items, total, next_offset } = pageOf(people, { limit, offset });
    return data({
      people: items.map((p) => ({
        user_id: p.person.id,
        name: p.person.name,
        email: p.person.email,
        runs_platform: p.platformAdmin,
        programs: p.grants.map((g) => ({ program_id: g.program, name: nameOf.get(g.program) ?? null, level: g.level })),
      })),
      total,
      next_offset,
      programs: platform.programs.map((p) => ({ program_id: p.id, name: p.name })),
      organisation: {
        mentor_signup_domain: platform.organisation.mentorDomain,
        emails_are_sent: platform.organisation.emailLive,
        last_weekly_summary: platform.organisation.lastWeeklySummary,
      },
    });
  },
});

/**
 * One program after another through `act`, saying at the end what was done. Each
 * is the action's own write, so if one is refused the ones before it stand, and
 * the answer says so.
 */
async function eachProgram(ids: readonly string[], act: (programId: string) => Promise<ActionState>) {
  const said: string[] = [];
  for (const programId of ids) {
    const state = await act(programId);
    if (state && !state.ok) {
      return refused(said.length > 0 ? `${state.error} Before that: ${said.join(" ")}` : state.error, "program_ids");
    }
    said.push(state?.message ?? "Done.");
  }
  return said;
}

const grantProgramAccess = defineTool({
  name: "grant_program_access",
  title: "Give access to a program",
  description:
    "Gives one person a level in one or more programs, replacing the level they had there. ADMIN manages the program's students, mentors, sessions and time; LEADER is shown its students, feedback and the program; SALES its students and the program. Other programs stay as they are. Takes effect at once; nobody is told. Platform admins only.",
  group: "platform",
  keywords: "make admin invite staff",
  // It widens what somebody can see and change, so it is asked about like a removal.
  kind: "destructive",
  idempotent: true,
  input: z
    .object({
      user_id: id("The person, from get_platform_access."),
      program_ids: programIds,
      level: z.enum(LEVELS).describe("The level, the same in each program named."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { user_id, program_ids, level }) => {
    const found = await listed(ctx, user_id);
    if (!found) return refused(NOBODY, "user_id");
    if (program_ids.some((programId) => !found.programs.has(programId))) return refused(NO_PROGRAM, "program_ids");
    // The action's words are the same whether this gave them something or took something from them.
    const before = program_ids.map((programId) => {
      const held = found.row.grants.find((g) => g.program === programId);
      return `${found.programs.get(programId)}: ${held?.level ?? "no access"} before, ${level} now.`;
    });
    const said = await eachProgram(program_ids, (programId) =>
      setProgramGrant(null, formOf({ userId: user_id, programId, role: level }))
    );
    return Array.isArray(said) ? done([said.join(" "), ...before].join("\n")) : said;
  },
});

const revokeProgramAccess = defineTool({
  name: "revoke_program_access",
  title: "Take away access to a program",
  description:
    "Takes one person's access to one or more programs away, at once. Programs not named stay as they are. It does not touch the sessions or students they have as a mentor, and somebody who runs the platform still sees every program. Nobody is told. Platform admins only.",
  group: "platform",
  keywords: "remove admin staff",
  kind: "destructive",
  idempotent: true,
  input: z.object({ user_id: id("The person, from get_platform_access."), program_ids: programIds }).strict(),
  available: platformAdminsOnly,
  run: async (ctx, { user_id, program_ids }) => {
    const found = await listed(ctx, user_id);
    if (!found) return refused(NOBODY, "user_id");
    if (program_ids.some((programId) => !found.programs.has(programId))) return refused(NO_PROGRAM, "program_ids");
    const { person, grants, platformAdmin } = found.row;
    // The action answers the same whether or not there was anything to remove.
    const held = program_ids.filter((programId) => grants.some((g) => g.program === programId));
    if (held.length === 0) return done(`${person.name} had no access there, so nothing changed.`);
    const said = await eachProgram(held, (programId) => removeProgramGrant(null, formOf({ userId: user_id, programId })));
    if (!Array.isArray(said)) return said;
    const names = held.map((programId) => found.programs.get(programId)).join(", ");
    return done(
      `${person.name} no longer has access to ${names}.${platformAdmin ? " They run the platform, so they still see every program." : ""}`
    );
  },
});

const setPlatformAdminTool = defineTool({
  name: "set_platform_admin",
  title: "Choose who runs the platform",
  description:
    "Makes one person a platform admin, or stops them being one. A platform admin sees and changes every program, present and future, sees pay, and decides who has access. Programs they hold separately stay. The last one can't be removed. You can remove yourself, and then can't undo it. Nobody is told. Platform admins only.",
  group: "platform",
  kind: "destructive",
  idempotent: true,
  input: z
    .object({
      user_id: id("The person, from get_platform_access."),
      runs_platform: z.boolean().describe("true: they run the platform. false: they no longer do."),
    })
    .strict(),
  available: platformAdminsOnly,
  run: async (ctx, { user_id, runs_platform }) => {
    if (!(await listed(ctx, user_id))) return refused(NOBODY, "user_id");
    return fromActionState(await setPlatformAdmin(null, formOf({ userId: user_id, platformAdmin: runs_platform })));
  },
});

export const platform: AnyTool[] = [getPlatformAccess, grantProgramAccess, revokeProgramAccess, setPlatformAdminTool];
