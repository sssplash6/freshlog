import { describe, expect, it, vi } from "vitest";

import { loggedFromDraft } from "@/lib/logged-session";
import { prisma } from "@/lib/prisma";
import { allocation, assignment, mentor, pairing, program, student } from "@/test/db";

/**
 * The receipt a reloaded log page shows. It may only ever say Logged about a
 * row that is there, and only about the draft that row came from.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const { logSession } = await import("@/lib/actions/sessions");

async function setup() {
  const p = await program("Master's");
  const s = await student({ programId: p.id });
  const m = await mentor("Umid");
  await pairing({ mentorId: m.id, programId: p.id });
  await allocation({ studentId: s.id, mentorId: m.id, programId: p.id, minutes: 300 });
  actor.value = m;
  const draft = {
    programId: p.id,
    minutes: "45",
    date: "2026-09-03",
    note: "Essay outline",
    attendance: "ATTENDED",
    timeKind: "PLAN",
  };
  const reader = {
    mentorId: m.id,
    student: { profileId: s.id, label: "Aziza", programs: [{ value: p.id, label: p.name }] },
    theirs: "you",
  };
  const log = async (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [k, v] of Object.entries({ studentProfileId: s.id, ...fields })) data.append(k, v);
    const state = await logSession(null, data);
    if (!state?.ok) throw new Error(`not logged: ${state?.error}`);
    return state.receipt!;
  };
  return { p, s, m, draft, reader, log };
}

describe("loggedFromDraft", () => {
  it("says nothing when nothing was saved", async () => {
    const { draft, reader } = await setup();
    await expect(loggedFromDraft(draft, reader)).resolves.toBeUndefined();
  });

  it("gives the receipt the action gave", async () => {
    const { draft, reader, log } = await setup();
    const receipt = await log(draft);
    const again = await loggedFromDraft(draft, reader);
    expect(again).toMatchObject({ id: receipt.id, notes: receipt.notes });
    expect(again!.headline).toBe("Logged 45 min with Aziza.");
    expect(again!.notes).toEqual(["4h 15m remaining with you."]);
  });

  it("knows a rescheduled meeting, extra time and a new agenda item", async () => {
    const { draft, reader, log } = await setup();
    for (const change of [
      { minutes: "30", attendance: "RESCHEDULED" },
      { minutes: "31", timeKind: "EXTRA" },
    ]) {
      const receipt = await log({ ...draft, ...change });
      await expect(loggedFromDraft({ ...draft, ...change }, reader)).resolves.toMatchObject({
        id: receipt.id,
        notes: receipt.notes,
      });
    }
    const named = { ...draft, minutes: "32", assignmentId: "new:Supplemental Essays" };
    const receipt = await log(named);
    await expect(loggedFromDraft(named, reader)).resolves.toMatchObject({ id: receipt.id });
  });

  it("accepts an address that holds only the start of the note", async () => {
    const { draft, reader, log } = await setup();
    const receipt = await log(draft);
    await expect(loggedFromDraft({ ...draft, note: undefined }, reader)).resolves.toMatchObject({
      id: receipt.id,
    });
  });

  it("leaves a different meeting of the same length on the form", async () => {
    const { p, s, m, draft, reader, log } = await setup();
    await log(draft);
    const task = await assignment({ studentId: s.id, mentorId: m.id, programId: p.id });
    for (const change of [
      { note: "Interview practice" },
      { attendance: "ABSENT" },
      { timeKind: "EXTRA" },
      { minutes: "60" },
      { date: "2026-09-04" },
      { assignmentId: task.id },
      { minutes: undefined },
      { date: undefined },
    ]) {
      await expect(loggedFromDraft({ ...draft, ...change }, reader)).resolves.toBeUndefined();
    }
  });

  it("forgets it after a minute, once it is voided, and for another mentor", async () => {
    const { draft, reader, log } = await setup();
    const { id } = await log(draft);
    const other = await mentor("Akmal");
    await expect(
      loggedFromDraft(draft, { ...reader, mentorId: other.id })
    ).resolves.toBeUndefined();

    await prisma.session.update({ where: { id }, data: { status: "VOIDED" } });
    await expect(loggedFromDraft(draft, reader)).resolves.toBeUndefined();

    await prisma.session.update({
      where: { id },
      data: { status: "ACTIVE", createdAt: new Date(Date.now() - 61_000) },
    });
    await expect(loggedFromDraft(draft, reader)).resolves.toBeUndefined();
  });
});
