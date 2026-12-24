import "server-only";

import type { ActionState } from "@/lib/actions/shared";
import { formatBalance, formatDuration, toDateInputValue } from "@/lib/format";
import { allocationSummary, banksIn } from "@/lib/hours";
import { done, fromActionState, type ToolResult } from "@/lib/mcp/define";
import { withLines } from "@/lib/mcp/tools/changes";
import { prisma } from "@/lib/prisma";

/**
 * What a student holds, before a change and after it. An action's own message
 * gives the new total and leaves out the old one and often the names, so every
 * tool that moves time reads the ledger on both sides and says what differs:
 * the mentor's row, and the bank or the other mentor's it came out of.
 */

export type Holding = {
  program: { id: string; name: string };
  held_by: "mentor" | "unassigned" | "hour_bank";
  mentor: { id: string; name: string } | null;
  minutes: number;
  minutes_left: number;
  use_by: string;
  /** Only where the website shows it: a program that records payments and has no bank. */
  amount_paid_usd?: number | null;
};

const keyOf = (h: Pick<Holding, "program" | "held_by" | "mentor">) => `${h.program.id}:${h.mentor?.id ?? h.held_by}`;

/** The grants a student holds in `programIds`, which the caller has already checked are the reader's. */
export async function holdingsOf(studentProfileId: string, programIds: readonly string[]): Promise<Holding[]> {
  const [{ perMentor }, programs] = await Promise.all([
    allocationSummary(studentProfileId, programIds),
    prisma.program.findMany({ where: { id: { in: [...programIds] } }, select: { id: true, tracksPayment: true, hourBank: true } }),
  ]);
  const paid = new Set(
    programs
      .filter((p) => p.tracksPayment && !banksIn(p, perMentor.some((m) => m.bank && m.program.id === p.id)))
      .map((p) => p.id)
  );
  return perMentor.flatMap((m): Holding[] =>
    // A row with no date is time logged with nothing granted, which nobody holds.
    m.deadline === null
      ? []
      : [
          {
            program: { id: m.program.id, name: m.program.name },
            held_by: m.bank ? "hour_bank" : m.mentor ? "mentor" : "unassigned",
            mentor: m.mentor ? { id: m.mentor.id, name: m.mentor.name ?? m.mentor.email } : null,
            minutes: m.allocated,
            minutes_left: m.remaining,
            use_by: toDateInputValue(m.deadline),
            ...(paid.has(m.program.id) ? { amount_paid_usd: m.amountPaid } : {}),
          },
        ]
  );
}

export const holderName = (h: Pick<Holding, "held_by" | "mentor">) =>
  h.mentor?.name ?? (h.held_by === "hour_bank" ? "the hour bank" : "unassigned time");

/** Every grant that differs, with the old figure beside the new. */
export function changedHours(before: readonly Holding[], after: readonly Holding[]) {
  const was = new Map(before.map((h) => [keyOf(h), h]));
  const is = new Map(after.map((h) => [keyOf(h), h]));
  return [...new Set([...was.keys(), ...is.keys()])].flatMap((key) => {
    const [old, now] = [was.get(key), is.get(key)];
    const same = old && now && old.minutes === now.minutes && old.use_by === now.use_by && old.amount_paid_usd === now.amount_paid_usd;
    if (same) return [];
    const { program, held_by, mentor } = (now ?? old)!;
    const pays = old?.amount_paid_usd !== undefined || now?.amount_paid_usd !== undefined;
    return [
      {
        program,
        held_by,
        mentor,
        minutes_before: old?.minutes ?? 0,
        minutes_after: now?.minutes ?? 0,
        minutes_left: now?.minutes_left ?? 0,
        use_by_before: old?.use_by ?? null,
        use_by_after: now?.use_by ?? null,
        ...(pays ? { amount_paid_usd_before: old?.amount_paid_usd ?? null, amount_paid_usd_after: now?.amount_paid_usd ?? null } : {}),
      },
    ];
  });
}

/**
 * Does a correction to one logged session and says under its answer whose time
 * moved, and how much is left of it now. The action says only that it was saved,
 * and an hour typed as ten would go unseen.
 */
export async function withTimeLeft(
  session: { student: { id: string; name: string }; program: { id: string } },
  act: () => Promise<ToolResult>
): Promise<ToolResult> {
  // Not `holdingsOf`: time logged with nothing granted is held by nobody, and is overdrawn all the same.
  const left = async () =>
    new Map(
      (await allocationSummary(session.student.id, [session.program.id])).perMentor.map((m) => [
        m.bank ? "the hour bank" : m.mentor ? `time with ${m.mentor.name ?? m.mentor.email}` : "unassigned time",
        m.remaining,
      ])
    );
  const was = await left();
  const result = await act();
  if (result.isError) return result;
  const is = await left();
  const moved = [...new Set([...was.keys(), ...is.keys()])].flatMap((held) => {
    const [before, after] = [was.get(held) ?? 0, is.get(held) ?? 0];
    const words = (minutes: number) => (minutes < 0 ? formatBalance(minutes) : `${formatDuration(minutes)} left`);
    return before === after ? [] : [`${session.student.name}'s ${held}: ${words(before)} before, ${words(after)} now.`];
  });
  return withLines(result, moved.length > 0 ? moved : ["No time moved."]);
}

export type HoursChange = ReturnType<typeof changedHours>[number];

function lineOf(student: string, c: HoursChange): string {
  const date =
    c.use_by_after === null ? "" : `, use by ${c.use_by_after}${c.use_by_before && c.use_by_before !== c.use_by_after ? ` (was ${c.use_by_before})` : ""}`;
  const figures = `${formatDuration(c.minutes_before)} before, ${c.use_by_after === null ? "removed" : `${formatDuration(c.minutes_after)} now`}`;
  return `${student}, ${c.program.name}, ${holderName(c)}: ${figures}${date}.`;
}

/**
 * Does one change to a student's time and answers with the action's own words
 * and, under them, every figure that moved.
 */
export async function changeHours(
  student: { id: string; name: string },
  programIds: readonly string[],
  act: () => Promise<ActionState>,
  /** Asked once it is done, for what else the answer should say. */
  more: () => Promise<{ words?: string; value?: Record<string, unknown> }> = async () => ({})
): Promise<ToolResult> {
  const before = await holdingsOf(student.id, programIds);
  const state = await act();
  if (!state?.ok) return fromActionState(state);
  const changes = changedHours(before, await holdingsOf(student.id, programIds));
  const { words, value } = await more();
  const lines = [
    state.message ?? state.receipt?.headline ?? "Done.",
    ...(words ? [words] : []),
    ...changes.map((c) => lineOf(student.name, c)),
  ];
  return done(lines.join("\n"), { student: { id: student.id, name: student.name }, hours: changes, ...value });
}
