import "server-only";

import * as z from "zod";

import {
  archiveProgram,
  createCohort,
  createLevel,
  createProgram,
  deleteCohort,
  deleteLevel,
  deleteProgram,
  renameProgram,
  setLevelStandardHours,
  setProgramClassHours,
  setProgramHourBank,
  setProgramSchedulesClasses,
  setProgramSpace,
  setProgramStandardHours,
  setProgramTracksAdmissions,
  setProgramTracksPayment,
} from "@/lib/actions/programs";
import { setProgramResultCategories } from "@/lib/actions/results";
import type { ActionState } from "@/lib/actions/shared";
import { PROGRAM_SPACE } from "@/lib/constants";
import {
  actionRedirect,
  defineTool,
  done,
  formOf,
  fromActionState,
  id,
  refused,
  siteUrl,
  type AnyTool,
  type ToolResult,
} from "@/lib/mcp/define";
import { whatChanged, withLines } from "@/lib/mcp/tools/changes";
import { gateOn, programFor, runsPrograms } from "@/lib/mcp/tools/programs/gate";
import { prisma } from "@/lib/prisma";
import { parseCategories, RESULT_CATEGORIES } from "@/lib/result-kinds";

/** Making a program, a level or a cohort, and a program's Settings page. */

const programId = id("The program, from list_programs.");
const levelId = id("The level, from get_program.");

/** The name an action will store: it takes a run of spaces for one. */
const tidy = (name: string) => name.replace(/\s+/g, " ").trim();

const programName = z.string().trim().min(3).max(80);

type Setter = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Several switches of one program, each its own action. They share a gate, asked
 * before the first, so one is not saved and the next refused.
 */
async function flip(program: string, switches: readonly [name: string, field: string, set: Setter, on: boolean | undefined][]): Promise<ToolResult> {
  const asked = switches.filter(([, , , on]) => on !== undefined);
  if (asked.length === 0) return refused("Say which setting to change.");
  const said: string[] = [];
  for (const [name, field, set, on] of asked) {
    const state = await set(null, formOf({ programId: program, [field]: on }));
    if (!state?.ok) return refused([...said, state?.error ?? "Not saved."].join("\n"), name);
    said.push(`${name}: ${state.message}`);
  }
  return done(said.join("\n"));
}

const createAProgram = defineTool({
  name: "create_program",
  title: "Create a program",
  description:
    "Opens a new, empty program. Platform admins only. Nobody is told, and nobody else can see it until they are given access to it.",
  group: "programs",
  kind: "write",
  input: z.object({ name: programName.describe("Its name, 3 to 80 characters. No two programs share one.") }).strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async (_ctx, { name }) => {
    const state = await createProgram(null, formOf({ name }));
    if (!state?.ok) return fromActionState(state);
    const made = await prisma.program.findUniqueOrThrow({ where: { name: tidy(name) }, select: { id: true } });
    return done(state.message ?? "Created.", { program_id: made.id, url: siteUrl(`/programs/${made.id}`) });
  },
});

const renameAProgram = defineTool({
  name: "rename_program",
  title: "Rename a program",
  description: "Changes a program's name everywhere it is shown, for everybody in it. Its admins only. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z.object({ program_id: programId, name: programName.describe("The new name, 3 to 80 characters.") }).strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, name }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    return withLines(fromActionState(await renameProgram(null, formOf({ programId: program_id, name }))), whatChanged([["Name", found.program.name, tidy(name)]]));
  },
});

const setArchived = defineTool({
  name: "set_program_archived",
  title: "Archive or restore a program",
  description:
    "Archives a program that has finished, or starts it again. Archived, it leaves the pickers and lists and takes no new students; its students, hours and sessions stay as they are. Its admins only. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z.object({ program_id: programId, archived: z.boolean().describe("true archives it, false starts it again.") }).strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, archived }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    return fromActionState(await archiveProgram(null, formOf({ programId: program_id, restore: archived ? "false" : "true" })));
  },
});

const count = (n: number, one: string, many = `${one}s`) => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]);

/**
 * What goes with a program, though its students have left: the database takes
 * these along. And what the database keeps it for, which no confirming helps.
 */
async function recordsIn(programId: string) {
  const where = { where: { programId } };
  const [results, notes, mentorTasks, changes, sessions, grants, plan, tasks, classes, rates] = await Promise.all([
    prisma.studentResult.count(where),
    prisma.studentNote.count(where),
    prisma.mentorTask.count(where),
    prisma.studentChange.count(where),
    prisma.session.count(where),
    prisma.hourAllocation.count(where),
    prisma.assignment.count(where),
    prisma.studentTask.count(where),
    prisma.scheduledClass.count(where),
    prisma.mentorPayRate.count(where),
  ]);
  return {
    goes: [
      ...count(results, "result"),
      ...count(notes, "note about a student", "notes about students"),
      ...count(mentorTasks, "mentor task"),
      ...count(changes, "line of students' change log", "lines of students' change logs"),
    ],
    keeps: [
      ...count(sessions, "session"),
      ...count(grants, "grant of time", "grants of time"),
      ...count(plan, "plan item"),
      ...count(tasks, "student task"),
      ...count(classes, "class", "classes"),
      ...count(rates, "mentor's rate", "mentors' rates"),
    ],
  };
}

const deleteAProgram = defineTool({
  name: "delete_program",
  title: "Delete a program",
  description:
    "Deletes a program for good, with its levels, cohorts, mentor pairings and mentor tasks, and the results and notes of students who were in it. Platform admins only. Refused while it has a student, sessions or time, or anybody has access to it; set_program_archived keeps everything instead. Can't be undone.",
  group: "programs",
  kind: "destructive",
  input: z
    .object({
      program_id: programId,
      delete_records: z
        .boolean()
        .default(false)
        .describe("true once the person has agreed to lose the records the tool counted. It says when to ask."),
    })
    .strict(),
  // The action takes any admin of the program, and refuses while anybody holds
  // a grant on it, which that admin does.
  available: ({ facts }) => facts.platformAdmin,
  run: async (ctx, { program_id, delete_records }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    const { name } = found.program;
    const { goes, keeps } = await recordsIn(program_id);
    const inUse = await prisma.program.count({ where: { id: program_id, OR: [{ enrollments: { some: {} } }, { staffGrants: { some: {} } }] } });
    // Students and access come first, in the action's own words: they are the person's to clear.
    if (inUse === 0 && keeps.length > 0) {
      return refused(`${name} can't be deleted: it still holds ${keeps.join(", ")}. set_program_archived puts it away and keeps them.`, "program_id");
    }
    if (inUse === 0 && goes.length > 0 && !delete_records) {
      return refused(
        `Nothing was deleted. ${goes.join(", ")} would go with ${name}, for good. set_program_archived keeps them. If the person wants them gone, send delete_records true.`,
        "delete_records"
      );
    }
    return actionRedirect(() => deleteProgram(null, formOf({ programId: program_id })), {
      to: "/admin",
      worked: () => done(`${name} is deleted.${goes.length > 0 ? ` With it went ${goes.join(", ")}.` : ""}`),
    });
  },
});

const setFeatures = defineTool({
  name: "set_program_features",
  title: "Switch a program's features",
  description:
    "Turns a program's options on or off: asking what was paid when time is granted, hour banks, and logging hours as classes. Its admins only. What is already recorded stays. An option left out stays as it is. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      program_id: programId,
      tracks_payment: z.boolean().optional().describe("Whether granting time asks what the student paid."),
      hour_bank: z.boolean().optional().describe("Whether students may hold one hour bank that every mentor draws from. Off, banks already held keep working."),
      class_hours: z.boolean().optional().describe("Whether hours are logged for groups, as classes, and not for single students."),
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, tracks_payment, hour_bank, class_hours }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    return flip(program_id, [
      ["tracks_payment", "tracksPayment", setProgramTracksPayment, tracks_payment],
      ["hour_bank", "hourBank", setProgramHourBank, hour_bank],
      ["class_hours", "classHours", setProgramClassHours, class_hours],
    ]);
  },
});

const setGatedFeatures = defineTool({
  name: "set_program_gated_features",
  title: "Switch applications or the class schedule",
  description:
    "Turns a program's university applications or class schedule on or off. Its admins can turn them off; only a platform admin can turn them on, as applications open students' scores and essays to everybody who works there. What was entered is kept. One left out stays as it is. Nobody is told.",
  group: "programs",
  // On, applications give a whole staff more to read, so it is asked about first.
  kind: "destructive",
  idempotent: true,
  input: z
    .object({
      program_id: programId,
      tracks_applications: z.boolean().optional().describe("Whether each student's page has their scores, essays and university list."),
      schedules_classes: z.boolean().optional().describe("Whether its mentors have a Classes page to book classes on."),
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, tracks_applications, schedules_classes }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    // Asked of both at once, so that one is not switched off and the other then refused.
    if ((tracks_applications || schedules_classes) && !ctx.facts.platformAdmin) {
      return refused("Only a platform admin can turn that on. Nothing was changed.");
    }
    const answer = await flip(program_id, [
      ["tracks_applications", "tracksAdmissions", setProgramTracksAdmissions, tracks_applications],
      ["schedules_classes", "schedulesClasses", setProgramSchedulesClasses, schedules_classes],
    ]);
    if (!tracks_applications || found.program.tracksAdmissions) return answer;
    const [staff, mentors, students] = await Promise.all([
      prisma.programStaff.count({ where: { programId: program_id } }),
      prisma.user.count({ where: { mentorAssignments: { some: { programId: program_id } } } }),
      prisma.studentEnrollment.count({ where: { programId: program_id } }),
    ]);
    return withLines(answer, [
      `Its ${staff} staff and ${mentors} mentor${mentors === 1 ? "" : "s"} can now read the scores, essays and university lists of its ${students} student${students === 1 ? "" : "s"}.`,
    ]);
  },
});

const setSpace = defineTool({
  name: "set_program_space",
  title: "Show a program as an institute",
  description:
    "Chooses whether the people who work only in a program see it as an institute of its own, and under what name. Platform admins only. It changes what they see, not what they may do. A field left out stays as it is. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      program_id: programId,
      as_institute: z.boolean().optional().describe("true: as an institute. false: as an ordinary program, keeping the name for later."),
      institute_name: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .nullable()
        .optional()
        .describe("The institute's name, up to 80 characters. null goes back to the program's own."),
    })
    .strict(),
  available: ({ facts }) => facts.platformAdmin,
  run: async (ctx, { program_id, as_institute, institute_name }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    if (as_institute === undefined && institute_name === undefined) return refused("Say what to change.");
    const institute = as_institute ?? found.program.space === PROGRAM_SPACE.INSTITUTE;
    return fromActionState(
      await setProgramSpace(
        null,
        formOf({
          programId: program_id,
          space: institute ? PROGRAM_SPACE.INSTITUTE : PROGRAM_SPACE.PROGRAM,
          // Left out, the action keeps the name; blank clears it.
          spaceName: institute_name === null ? "" : institute_name,
        })
      )
    );
  },
});

const standard = {
  minutes: z.number().int().min(1).max(600_000).nullable().describe("Minutes each student gets on joining, or null with days null for none."),
  days: z.number().int().min(1).max(1095).nullable().describe("Days they have to use them in, 1 to 1095, or null."),
};

const setStandard = defineTool({
  name: "set_program_standard_hours",
  title: "Set the hours students join with",
  description:
    "Sets the minutes a student is given on joining a program, and the days to use them in. Give both, or null for both to turn it off. Only students who join from now on; nobody's hours change. A level can have its own. Its admins only. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z.object({ program_id: programId, ...standard }).strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, minutes, days }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    const was = found.program;
    return withLines(
      fromActionState(await setProgramStandardHours(null, formOf({ programId: program_id, minutes, days }))),
      whatChanged([
        ["Minutes", was.standardMinutes, minutes],
        ["Days", was.standardDays, days],
      ])
    );
  },
});

const categories = (what: string) => z.array(z.enum(RESULT_CATEGORIES)).max(RESULT_CATEGORIES.length).optional().describe(what);

const setCategories = defineTool({
  name: "set_program_result_categories",
  title: "Choose which results a program records",
  description:
    "Sets which kinds of result a program keeps on its Results page, and which of those its students report themselves. A list given replaces the one there; one left out stays. A kind taken off is hidden, not deleted. Its admins only. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z
    .object({
      program_id: programId,
      records: categories("Every kind the program should record. An empty list records none."),
      students_report: categories("Every kind students report themselves, from those the program records."),
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, records, students_report }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    if (!records && !students_report) return refused("Say what to change.");
    const record = records ?? parseCategories(found.program.resultCategories);
    // The action drops these without a word.
    const extra = (students_report ?? []).filter((c) => !record.includes(c));
    if (extra.length > 0) return refused(`The program doesn't record ${extra.join(", ")}, so students can't report it.`, "students_report");
    const report = students_report ?? parseCategories(found.program.studentResultCategories);
    return withLines(
      fromActionState(await setProgramResultCategories(null, formOf({ programId: program_id, record, report }))),
      whatChanged([
        ["Records", parseCategories(found.program.resultCategories).join(", "), record.join(", ")],
        ["Students report", parseCategories(found.program.studentResultCategories).join(", "), report.join(", ")],
      ])
    );
  },
});

const partName = z.string().trim().min(1).max(200);

const createALevel = defineTool({
  name: "create_level",
  title: "Add a level to a program",
  description:
    "Adds a level to a program, for one divided into levels with cohorts under them. Refused while the program has cohorts outside any level. Its admins only. Nobody is told.",
  group: "programs",
  kind: "write",
  input: z.object({ program_id: programId, name: partName.describe('Its name: "Emerging".') }).strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, name }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    const state = await createLevel(null, formOf({ programId: program_id, name }));
    if (!state?.ok) return fromActionState(state);
    const made = await prisma.programLevel.findFirstOrThrow({ where: { programId: program_id, name }, select: { id: true } });
    return done(state.message ?? "Added.", { level_id: made.id });
  },
});

const deleteALevel = defineTool({
  name: "delete_level",
  title: "Delete an empty level",
  description:
    "Deletes a level for good. Refused while it has a student, a mentor or a cohort. Admins of its program only. Can't be undone.",
  group: "programs",
  kind: "destructive",
  input: z.object({ level_id: levelId }).strict(),
  available: runsPrograms,
  run: async (ctx, { level_id }) => {
    const level = await prisma.programLevel.findUnique({ where: { id: level_id }, select: { programId: true } });
    const refusal = await gateOn(ctx, level, "level_id");
    return refusal ?? fromActionState(await deleteLevel(null, formOf({ levelId: level_id })));
  },
});

const setLevelStandard = defineTool({
  name: "set_level_standard_hours",
  title: "Set the hours a level's students join with",
  description:
    "Sets the minutes a student is given on joining one level, and the days to use them in, in place of the program's. Give both, or null for both to take the program's. Only students who join from now on. Admins of its program only. Nobody is told.",
  group: "programs",
  kind: "write",
  idempotent: true,
  input: z.object({ level_id: levelId, ...standard }).strict(),
  available: runsPrograms,
  run: async (ctx, { level_id, minutes, days }) => {
    const level = await prisma.programLevel.findUnique({
      where: { id: level_id },
      select: { programId: true, standardMinutes: true, standardDays: true },
    });
    const refusal = await gateOn(ctx, level, "level_id");
    if (refusal) return refusal;
    return withLines(
      fromActionState(await setLevelStandardHours(null, formOf({ levelId: level_id, minutes, days }))),
      whatChanged([
        ["Minutes", level?.standardMinutes, minutes],
        ["Days", level?.standardDays, days],
      ])
    );
  },
});

const createACohort = defineTool({
  name: "create_cohort",
  title: "Add a cohort to a program",
  description:
    "Adds a cohort to a program, or to one of its levels if it has levels. Its admins only. Nobody is told.",
  group: "programs",
  kind: "write",
  input: z
    .object({
      program_id: programId,
      name: partName.describe('Its name: "Fall 2026".'),
      level_id: levelId.optional().describe("The level it goes under, from get_program. Needed in a program with levels; leave out otherwise."),
    })
    .strict(),
  available: runsPrograms,
  run: async (ctx, { program_id, name, level_id }) => {
    const found = await programFor(ctx, program_id, "write");
    if ("refusal" in found) return found.refusal;
    // In a program with no levels the action ignores a level it is given.
    if (level_id && (await prisma.programLevel.count({ where: { id: level_id, programId: program_id } })) === 0) {
      return refused("That level isn't in this program.", "level_id");
    }
    const state = await createCohort(null, formOf({ programId: program_id, name, levelId: level_id }));
    if (!state?.ok) return fromActionState(state);
    const made = await prisma.cohort.findFirstOrThrow({
      where: { programId: program_id, name, levelId: level_id ?? null },
      select: { id: true },
    });
    return done(state.message ?? "Added.", { cohort_id: made.id });
  },
});

const deleteACohort = defineTool({
  name: "delete_cohort",
  title: "Delete an empty cohort",
  description: "Deletes a cohort for good. Refused while it has a student or a mentor. Admins of its program only. Can't be undone.",
  group: "programs",
  kind: "destructive",
  input: z.object({ cohort_id: id("The cohort, from get_program.") }).strict(),
  available: runsPrograms,
  run: async (ctx, { cohort_id }) => {
    const cohort = await prisma.cohort.findUnique({ where: { id: cohort_id }, select: { programId: true } });
    const refusal = await gateOn(ctx, cohort, "cohort_id");
    return refusal ?? fromActionState(await deleteCohort(null, formOf({ cohortId: cohort_id })));
  },
});

export const programSetup: AnyTool[] = [
  createAProgram,
  renameAProgram,
  setArchived,
  setFeatures,
  setGatedFeatures,
  setSpace,
  setStandard,
  setCategories,
  createALevel,
  setLevelStandard,
  createACohort,
  deleteALevel,
  deleteACohort,
  deleteAProgram,
];
