import "server-only";

import * as z from "zod";

import { returnExchange, sendOnExchange } from "@/lib/actions/exchanges";
import { studentRecordFor } from "@/lib/api/v1/admin-student";
import { apiExchange, exchangeParty } from "@/lib/api/v1/exchanges";
import { readerFor } from "@/lib/api/v1/sessions";
import { scopeCovers, scopeIsEmpty, scopeProgramFilter, type AdminScope } from "@/lib/authz";
import { programExchanges, unallocatedExchanges, visibleExchanges, type ExchangeView } from "@/lib/exchanges";
import { formatDuration } from "@/lib/format";
import { data, day, defineTool, done, formOf, fromActionState, id, NOT_FOUND, pageOf, paging, refused, type AnyTool } from "@/lib/mcp/define";
import { exchangeRow, nameOf, opensRecord, readsProgramsOrMentors } from "@/lib/mcp/tools/students/record";
import { prisma } from "@/lib/prisma";
import { programToday } from "@/lib/when";
import type { User } from "@/generated/prisma/client";

/** Exchanges: a student one program lends to another, for a promised amount of time. */

/** Whether an exchange is drawn for this person anywhere: on its student's page, or on that of a program they read. */
const isShown = async (user: User, read: AdminScope, e: Pick<ExchangeView, "studentId" | "fromProgramId" | "toProgramId">) =>
  scopeCovers(read, e.fromProgramId) || scopeCovers(read, e.toProgramId) || (await opensRecord(user, e.studentId));

/** What is left on the to-do list of somebody who sent a student and no longer works with them. */
const reminderRow = (e: ExchangeView) => {
  const row = exchangeRow(apiExchange(e, { canReturn: false, withStudent: true }));
  return {
    id: row.id,
    student: row.student,
    to: row.to,
    open: row.open,
    use_by: row.use_by,
    minutes_unallocated: row.minutes_unallocated,
    can_call_off: false,
  };
};

const listExchanges = defineTool({
  name: "list_exchanges",
  title: "List exchanges",
  description:
    "Open exchanges, where one program lent a student to another for a promised number of minutes. With program_id: every one that program hosts or sent, for its staff. Without: those still waiting for the host to give the time to a mentor, hosted by programs you read or sent by you. An exchange that was called off is on the student's record.",
  group: "hours",
  kind: "read",
  input: z.object({ program_id: id("The program, from list_programs.").optional(), ...paging(100, 50) }).strict(),
  available: readsProgramsOrMentors,
  run: async ({ user, facts }, { program_id, limit, offset }) => {
    const [read, write] = await Promise.all([facts.adminScope(), facts.writeScope()]);
    let found: ExchangeView[];
    if (program_id !== undefined) {
      // Neither loader asks who is reading. A platform admin's scope covers any id, one that is nobody's included.
      if (!scopeCovers(read, program_id) || !(await prisma.program.count({ where: { id: program_id } }))) {
        return refused(NOT_FOUND, "program_id");
      }
      const { hosted, sent } = await programExchanges(program_id);
      found = [...hosted, ...sent];
    } else {
      const [hosted, sent] = await Promise.all([
        scopeIsEmpty(read) ? [] : unallocatedExchanges({ hostedBy: scopeProgramFilter(read) }),
        facts.isMentor ? unallocatedExchanges({ sentBy: user.id }) : [],
      ]);
      found = [...new Map([...hosted, ...sent].map((e) => [e.id, e])).values()];
    }
    const { items, total, next_offset } = pageOf(found, { limit, offset });
    return data({
      exchanges: await Promise.all(
        items.map(async (e) =>
          (await isShown(user, read, e))
            ? exchangeRow(apiExchange(e, { canReturn: exchangeParty(e, user.id, write), withStudent: true }))
            : reminderRow(e)
        )
      ),
      total,
      next_offset,
    });
  },
});

const send = defineTool({
  name: "send_student_on_exchange",
  title: "Send a student on exchange",
  description:
    "Lends a student to another program for up to a number of minutes. They join it as a visitor at once, and its admins give the time to a mentor of theirs; hours in their own program don't change. For an admin of the sending program or a mentor who works in it. Both programs' admins and the student are told, note included.",
  group: "hours",
  kind: "write",
  input: z
    .object({
      student_id: id("The student, from list_students."),
      from_program_id: id("Their own program that lends them: send_on_exchange in get_student has the choices."),
      to_program_id: id("The program that hosts them, from the same place."),
      minutes: z.number().int().min(1).max(600_000).describe("The most the host may give them, in whole minutes."),
      use_by: day("The last day the time can be used, in Tashkent."),
      note: z.string().trim().min(1).max(500).optional().describe("Why, or what they need. Both programs and the student read it."),
    })
    .strict(),
  available: readsProgramsOrMentors,
  run: async ({ user }, { student_id, from_program_id, to_program_id, minutes, use_by, note }) => {
    // `lend` is what the student's page offers this person: where they may send from, and where to.
    const record = await studentRecordFor(await readerFor(user), student_id, { mentors: true, mentorLens: false });
    if (!record) return refused(NOT_FOUND, "student_id");
    if (!record.lend) return refused("You don't work in a program that could send them.", "student_id");
    if (!record.lend.from.some((p) => p.id === from_program_id)) {
      return refused("You can't send them from a program with that id. get_student lists the ones you can.", "from_program_id");
    }
    const to = record.lend.to.find((p) => p.id === to_program_id);
    // The page offers no program they are already in, as a member or a visitor.
    if (!to) return refused("They can't be sent to a program with that id: it isn't running, or they are in it already. get_student lists the ones they can.", "to_program_id");
    if (use_by < programToday()) return refused("That day is over. Pick today or later.", "use_by");
    const state = await sendOnExchange(
      null,
      formOf({ studentProfileId: record.student.id, fromProgramId: from_program_id, toProgramId: to.id, minutes, deadline: use_by, note })
    );
    if (!state?.ok) return fromActionState(state);
    return done(`${state.message}\nPromised by ${to.name} before: ${formatDuration(0)}. Now: ${formatDuration(minutes)}. No mentor holds it yet.`, {
      exchange_id: state.receipt?.id ?? null,
      student: { id: record.student.id, name: record.student.name },
      minutes_before: 0,
      minutes_after: minutes,
      mentor: null,
      use_by,
    });
  },
});

const callOff = defineTool({
  name: "return_student_from_exchange",
  title: "Call an exchange off",
  description:
    "Ends an exchange nothing was logged under. The student leaves the host program, and the hours it gave its mentors for them and their plan items there are deleted for good; hours in their own program don't change. For whoever sent them or an admin of either program. The sender, both programs' admins and the student are told.",
  group: "hours",
  kind: "destructive",
  input: z
    .object({
      exchange_id: id("The exchange, from list_exchanges or get_student."),
      note: z.string().trim().min(1).max(500).optional().describe("Why. Both programs and the student read it."),
    })
    .strict(),
  available: readsProgramsOrMentors,
  run: async ({ user, facts }, { exchange_id, note }) => {
    const row = await prisma.programExchange.findUnique({
      where: { id: exchange_id },
      select: { studentId: true, fromProgramId: true, toProgramId: true, sentById: true },
    });
    if (!row) return refused(NOT_FOUND, "exchange_id");
    const seen = (await visibleExchanges(user, { id: row.studentId })).find((e) => e.id === exchange_id);
    const read = await facts.adminScope();
    // The button is on a page, and the page may have closed since they were sent.
    if (!seen || !(await isShown(user, read, row))) return refused(NOT_FOUND, "exchange_id");
    if (!exchangeParty(row, user.id, await facts.writeScope())) {
      return refused("You can see this exchange, but only whoever sent them or an admin of either program can call it off.", "exchange_id");
    }
    const items = () => prisma.assignment.count({ where: { studentId: row.studentId, programId: row.toProgramId } });
    const planned = await items();
    const state = await returnExchange(null, formOf({ exchangeId: exchange_id, note }));
    if (!state?.ok || seen.status !== "OPEN") return fromActionState(state);
    // The host's plan is the host's, and so is how it shared the time out: the
    // program that sent them hears of the hours it promised, and on whom they were.
    const host = scopeCovers(read, row.toProgramId);
    const deleted = host ? planned - (await items()) : 0;
    const student = nameOf(seen.student.user);
    const lost = seen.mentors.map((m) => ({
      mentor: m.mentor && { id: m.mentor.id, name: nameOf(m.mentor) },
      minutes_before: m.allocated,
      minutes_after: 0,
    }));
    const { allocated } = seen.figures;
    const holders = lost.map((l) => l.mentor?.name ?? "nobody yet");
    return done(
      [
        state.message,
        `${student}, ${seen.toProgram.name}, promised: ${formatDuration(seen.minutes)} before, nothing now.`,
        ...(host
          ? lost.map((l) => `${student}, ${seen.toProgram.name}, ${l.mentor?.name ?? "no mentor yet"}: ${formatDuration(l.minutes_before)} before, removed.`)
          : allocated > 0
            ? [`${formatDuration(allocated)} of it was on ${holders.join(", ")}, and is removed.`]
            : []),
        ...(deleted > 0 ? [`${deleted} ${deleted === 1 ? "plan item" : "plan items"} there went with it.`] : []),
      ].join("\n"),
      {
        student: { id: seen.studentId, name: student },
        minutes_promised_before: seen.minutes,
        minutes_promised_after: 0,
        ...(host ? { hours: lost } : { minutes_allocated_before: allocated, held_by: holders }),
        ...(deleted > 0 ? { plan_items_deleted: deleted } : {}),
      }
    );
  },
});

export const exchanges: AnyTool[] = [listExchanges, send, callOff];
