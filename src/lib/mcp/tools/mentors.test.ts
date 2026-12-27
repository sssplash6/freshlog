import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers } from "@/lib/mcp/repeat";
import { prisma } from "@/lib/prisma";
import {
  admin,
  allocation,
  cohort,
  enroll,
  grant,
  level,
  mentor,
  pairing,
  platformAdmin,
  program,
  session,
  student,
} from "@/test/db";
import { anEmail, callTool, wordsOf } from "@/test/mcp";
import type { User } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
beforeEach(() => {
  forgetAnswers();
  forgetHits();
});

/**
 * Two programs, each with an admin and a mentor, and a mentor in both. `both`
 * runs the other program and may only look at this one, so what turns them away
 * is the gate on the record and not the tool list.
 */
async function school() {
  const [mine, other] = [await program("Mine"), await program("Other")];
  const [boss, stranger, both] = [await admin("Boss One"), await admin("Stranger One"), await admin("Both Ways")];
  await grant({ userId: boss.id, programId: mine.id });
  await grant({ userId: stranger.id, programId: other.id });
  await grant({ userId: both.id, programId: mine.id, role: "LEADER" });
  await grant({ userId: both.id, programId: other.id });
  const [here, there, shared] = [await mentor("Here Only"), await mentor("There Only"), await mentor("Shared Mentor")];
  const herePair = await pairing({ mentorId: here.id, programId: mine.id });
  const therePair = await pairing({ mentorId: there.id, programId: other.id });
  await pairing({ mentorId: shared.id, programId: mine.id });
  const sharedThere = await pairing({ mentorId: shared.id, programId: other.id });
  return { mine, other, boss, stranger, both, here, there, shared, herePair, therePair, sharedThere };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const answer = async (user: User, tool: string, args: object = {}): Promise<any> => {
  const result = await callTool(user, tool, args);
  if (result.isError) throw new Error(wordsOf(result));
  return result.structuredContent;
};
const words = async (user: User, tool: string, args: object = {}) => wordsOf(await callTool(user, tool, args));
const refusal = async (user: User, tool: string, args: object = {}) => {
  const result = await callTool(user, tool, args);
  expect(result.isError).toBe(true);
  return wordsOf(result);
};
const userOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const placesOf = async (mentorId: string) =>
  (await prisma.mentorAssignment.findMany({ where: { mentorId }, select: { programId: true, levelId: true, cohortId: true } }))
    .map((a) => a.cohortId ?? a.levelId ?? a.programId)
    .sort();
const archived = (id: string) => prisma.user.update({ where: { id }, data: { status: "ARCHIVED" } });

describe("list_mentors", () => {
  it("lists the mentors of one's own programs, and only their places there", async () => {
    const { mine, boss, there, here, shared } = await school();
    const got = await answer(boss, "list_mentors");
    expect(got.mentors.map((m: { mentor_id: string }) => m.mentor_id).sort()).toEqual([here.id, shared.id].sort());
    expect(got.mentors.find((m: { mentor_id: string }) => m.mentor_id === shared.id).teaches).toEqual([{ program_id: mine.id, place: "Mine" }]);
    expect(JSON.stringify(got)).not.toContain(there.name);
    expect((await callTool(here, "list_mentors")).isError).toBe(true);
  });

  it("does not say which of them also works in somebody else's program", async () => {
    const { other, boss } = await school();
    const said = await refusal(boss, "list_mentors", { program_id: other.id });
    expect(await refusal(boss, "list_mentors", { program_id: "nope" })).toBe(said);
  });

  it("finds the ones with no link, and the archived ones only when asked", async () => {
    const { boss, here, shared, herePair } = await school();
    await prisma.mentorAssignment.update({ where: { id: herePair.id }, data: { calendlyUrl: "https://book.test.invalid/a" } });
    const ids = async (args: object) => (await answer(boss, "list_mentors", args)).mentors.map((m: { mentor_id: string }) => m.mentor_id);
    expect(await ids({ missing_booking_link: true })).toEqual([shared.id]);
    await archived(here.id);
    expect(await ids({})).toEqual([shared.id]);
    expect(await ids({ status: "archived" })).toEqual([here.id]);
  });
});

describe("get_mentor_record", () => {
  async function rated() {
    const all = await school();
    const { mine, other, shared } = all;
    const s = await student({ programId: mine.id, name: "Known Student" });
    const elsewhere = await student({ programId: other.id, name: "Elsewhere Student" });
    await allocation({ studentId: s.id, mentorId: shared.id, minutes: 100, amountPaid: 4321 });
    await allocation({ studentId: elsewhere.id, mentorId: shared.id, minutes: 500 });
    const met = await session({ studentId: s.id, mentorId: shared.id, minutes: 40 });
    await prisma.session.update({
      where: { id: met.id },
      data: { note: "covered drafts", studentAnswer: "CONFIRMED", studentRating: 2, studentNote: "felt rushed", studentAnsweredAt: new Date() },
    });
    await session({ studentId: elsewhere.id, mentorId: shared.id, minutes: 70 });
    return all;
  }

  it("shows staff their own programs' part of it", async () => {
    const { boss, shared } = await rated();
    const got = await answer(boss, "get_mentor_record", { mentor_id: shared.id });
    expect(got).toMatchObject({
      archived: false,
      in_period: { completed_minutes: 40, meetings: 1 },
      ever_granted: { granted_minutes: 100, remaining_minutes: 60 },
      students_total: 1,
      rating: { average: 2, count: 1 },
    });
    expect(got.latest_sessions).toEqual([expect.objectContaining({ student: "Known Student", student_rating: 2, student_note: "felt rushed" })]);
    for (const kept of ["Elsewhere", "Other", "4321"]) expect(JSON.stringify(got)).not.toContain(kept);
  });

  it("gives a mentor all of their own, and never what a student said of them", async () => {
    const { shared } = await rated();
    const got = await answer(shared, "get_mentor_record");
    expect(got).toMatchObject({ in_period: { completed_minutes: 110 }, students_total: 2 });
    expect(got.latest_sessions).toHaveLength(2);
    expect(JSON.stringify(got)).not.toContain("felt rushed");
    expect(JSON.stringify(got)).not.toContain("student_rating");
    expect(JSON.stringify(got)).toContain("covered drafts");
  });

  it("is nobody else's: a colleague, another program's admin, a student", async () => {
    const { mine, boss, stranger, here, there } = await rated();
    const s = await student({ programId: mine.id });
    const said = await refusal(boss, "get_mentor_record", { mentor_id: "nope" });
    expect(said).toContain("nothing with that id");
    expect(await refusal(boss, "get_mentor_record", { mentor_id: there.id })).toBe(said);
    expect(await refusal(boss, "get_mentor_record", { mentor_id: stranger.id })).toBe(said); // not a mentor
    expect(await refusal(stranger, "get_mentor_record", { mentor_id: here.id })).toBe(said);
    expect(await refusal(there, "get_mentor_record", { mentor_id: here.id })).toBe(said);
    expect((await callTool(await userOf(s.userId), "get_mentor_record", { mentor_id: here.id })).isError).toBe(true);
  });

  it("counts the days asked for", async () => {
    const { boss, shared } = await rated();
    const got = await answer(boss, "get_mentor_record", { mentor_id: shared.id, from: "2020-01-01", to: "2020-01-31" });
    expect(got).toMatchObject({ in_period: { completed_minutes: 0 }, sessions_in_period: 0, ever_granted: { granted_minutes: 100 } });
  });
});

describe("get_mentor_card", () => {
  const link = (id: string) => prisma.mentorAssignment.update({ where: { id }, data: { calendlyUrl: "https://book.test.invalid/a" } });

  it("gives a student the booking page only where they have time, and else the email", async () => {
    const { mine, here, herePair } = await school();
    await link(herePair.id);
    const s = await student({ programId: mine.id });
    const me = await userOf(s.userId);
    expect((await answer(me, "get_mentor_card", { mentor_id: here.id })).teaches).toEqual([{ program_id: mine.id, place: "Mine", email: here.email }]);
    await allocation({ studentId: s.id, mentorId: here.id, minutes: 60 });
    const got = await answer(me, "get_mentor_card", { mentor_id: here.id });
    expect(got.teaches).toEqual([{ program_id: mine.id, place: "Mine", booking_page: "https://book.test.invalid/a" }]);
    expect(JSON.stringify(got)).not.toContain(here.email);
  });

  it("reaches nobody outside the program, and nobody who has left", async () => {
    const { mine, here, there, shared } = await school();
    const s = await student({ programId: mine.id });
    const waiting = await student({ programId: mine.id, status: "PENDING" });
    const me = await userOf(s.userId);
    const said = await refusal(me, "get_mentor_card", { mentor_id: "nope" });
    expect(await refusal(me, "get_mentor_card", { mentor_id: there.id })).toBe(said);
    expect(await refusal(await userOf(waiting.userId), "get_mentor_card", { mentor_id: here.id })).toBe(said);
    expect(await refusal(there, "get_mentor_card", { mentor_id: here.id })).toBe(said);
    // A colleague sees the program they share, and not the other one.
    expect((await answer(here, "get_mentor_card", { mentor_id: shared.id })).teaches).toEqual([{ program_id: mine.id, place: "Mine", email: shared.email }]);

    await archived(shared.id);
    expect(await refusal(here, "get_mentor_card", { mentor_id: shared.id })).toBe(said);
    expect(await refusal(me, "get_mentor_card", { mentor_id: shared.id })).toBe(said);
  });
});

describe("register_mentors", () => {
  const person = (first: string) => ({ email: anEmail(), first_name: first, last_name: "Newcomer" });

  it("registers one, with their id", async () => {
    const { mine, boss } = await school();
    const one = person("Test");
    const got = await answer(boss, "register_mentors", { mentors: [one], access: "limited", program_ids: [mine.id] });
    const made = await prisma.user.findUniqueOrThrow({ where: { email: one.email } });
    expect(got.mentors).toEqual([{ mentor_id: made.id, name: "Test Newcomer" }]);
    expect(made.mentorAccess).toBe("LIMITED");
    expect(await placesOf(made.id)).toEqual([mine.id]);
    expect(await prisma.notification.count({ where: { userId: made.id } })).toBe(1);
  });

  it("takes the ones it can of several, and names the rest", async () => {
    const { mine, boss, there } = await school();
    const good = person("Good");
    const got = await callTool(boss, "register_mentors", {
      mentors: [good, { ...person("Taken"), email: there.email }, { ...person("Bad"), email: "not-an-email" }],
      access: "general",
      program_ids: [mine.id],
    });
    expect(wordsOf(got)).toContain("1 mentor registered in Mine");
    expect(wordsOf(got)).toContain(there.email);
    expect(wordsOf(got)).toContain("not a valid email");
    expect(got.structuredContent!.mentors).toHaveLength(1);
    expect(await prisma.mentorAssignment.count({ where: { mentorId: there.id } })).toBe(1);
  });

  it("places them only in running programs one administers, all or none", async () => {
    const { mine, other, boss, both } = await school();
    const old = await program("Old");
    await grant({ userId: boss.id, programId: old.id });
    await prisma.program.update({ where: { id: old.id }, data: { status: "ARCHIVED" } });
    const one = person("Nobody");
    const ask = (user: User, program_ids: string[]) => refusal(user, "register_mentors", { mentors: [one], access: "general", program_ids });
    const said = await ask(boss, ["nope"]);
    expect(await ask(boss, [mine.id, other.id])).toBe(said);
    expect(await ask(boss, [old.id])).toBe(said);
    expect(await ask(both, [mine.id])).toBe(said);
    expect((await callTool(boss, "register_mentors", { mentors: [one], access: "general" })).isError).toBe(true);
    // Nor without saying which access: it is never chosen for the person.
    expect((await callTool(boss, "register_mentors", { mentors: [one], program_ids: [mine.id] })).isError).toBe(true);
    expect(await prisma.user.count({ where: { email: one.email } })).toBe(0);
  });

  it("does not say a place twice when the whole program is named", async () => {
    const { mine, boss } = await school();
    const l = await level({ programId: mine.id });
    const c = await cohort({ programId: mine.id, levelId: l.id });
    const got = await answer(boss, "register_mentors", { mentors: [person("Wide")], access: "general", program_ids: [mine.id], level_ids: [l.id], cohort_ids: [c.id] });
    expect(await placesOf(got.mentors[0].mentor_id)).toEqual([mine.id]);
    const narrow = await answer(boss, "register_mentors", { mentors: [person("Narrow")], access: "general", level_ids: [l.id], cohort_ids: [c.id] });
    expect(await placesOf(narrow.mentors[0].mentor_id)).toEqual([l.id]);
  });
});

describe("get_mentor_edit_state and update_mentor", () => {
  it("changes general or limited access for an admin of all the mentor's programs only", async () => {
    const { boss, here, shared } = await school();
    const accessOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).mentorAccess;
    expect(await answer(boss, "get_mentor_edit_state", { mentor_id: here.id })).toMatchObject({ access: "general", can_change_access: true });
    expect(wordsOf(await callTool(boss, "update_mentor", { mentor_id: here.id, access: "limited" }))).toContain("limited");
    expect(await accessOf(here.id)).toBe("LIMITED");
    expect(await answer(boss, "get_mentor_edit_state", { mentor_id: shared.id })).toMatchObject({ can_change_access: false });
    expect((await callTool(boss, "update_mentor", { mentor_id: shared.id, access: "limited" })).isError).toBe(true);
    expect(await accessOf(shared.id)).toBe("GENERAL");
  });

  it("reads the places as update_mentor takes them", async () => {
    const { mine, other, boss, shared, both } = await school();
    const got = await answer(boss, "get_mentor_edit_state", { mentor_id: shared.id });
    expect(got).toMatchObject({ name: "Shared Mentor", can_change_name_and_email: false, program_ids: [mine.id], level_ids: [], cohort_ids: [] });
    expect(JSON.stringify(got)).not.toContain(other.id);
    // They read this program, and change only the other.
    expect(await answer(both, "get_mentor_edit_state", { mentor_id: shared.id })).toMatchObject({ program_ids: [other.id] });
  });

  it("replaces one's own places, and leaves another program's alone", async () => {
    const { mine, other, boss, shared } = await school();
    const c = await cohort({ programId: mine.id });
    await words(boss, "update_mentor", { mentor_id: shared.id, cohort_ids: [c.id] });
    expect(await placesOf(shared.id)).toEqual([c.id, other.id].sort());
    await words(boss, "update_mentor", { mentor_id: shared.id, program_ids: [] });
    expect(await placesOf(shared.id)).toEqual([other.id]);
  });

  it("says every place it added and took away, and what went with them", async () => {
    const { mine, other, boss, shared } = await school();
    const c = await cohort({ programId: mine.id, name: "Autumn" });
    await prisma.mentorAssignment.updateMany({ where: { mentorId: shared.id, programId: mine.id }, data: { calendlyUrl: "https://book.test.invalid/a" } });
    const moved = await words(boss, "update_mentor", { mentor_id: shared.id, cohort_ids: [c.id] });
    expect(moved).toContain(`Added: ${mine.name} / Autumn. They were told.`);
    expect(moved).toContain(`Taken away: ${mine.name} (with its booking link). They were not told.`);
    // Their place in a program this person doesn't run stays, and is not spoken of.
    const none = await words(boss, "update_mentor", { mentor_id: shared.id, program_ids: [] });
    expect(none).toContain(`Taken away: ${mine.name} / Autumn. `);
    expect(none).not.toMatch(new RegExp(`${other.name}|in no program`));

    const top = await platformAdmin();
    const email = anEmail();
    const renamed = await words(top, "update_mentor", { mentor_id: shared.id, name: "New Name", email, program_ids: [] });
    expect(renamed).toContain("Name: Shared Mentor before, New Name now.");
    expect(renamed).toContain(`Sign-in email: ${shared.email} before, ${email} now.`);
    expect(renamed).toContain("AI app connections have ended");
    expect(renamed).toContain("They are in no program now.");
  });

  it("is one place, and the places asked for last, when an app sends changes at once", async () => {
    const { mine, other, boss, there } = await school();
    const args = { program_id: mine.id, mentor_id: there.id };
    await Promise.all([callTool(boss, "assign_mentor_to_program", args), callTool(boss, "assign_mentor_to_program", args)]);
    expect(await placesOf(there.id)).toEqual([mine.id, other.id].sort());
    const top = await platformAdmin();
    await Promise.all([[mine.id, other.id], [other.id]].map((program_ids) => callTool(top, "update_mentor", { mentor_id: there.id, program_ids })));
    expect(await placesOf(there.id)).toEqual([other.id]);
  });

  it("keeps places that are not mentioned, and their booking links", async () => {
    const { mine, other, shared, sharedThere } = await school();
    await prisma.mentorAssignment.update({ where: { id: sharedThere.id }, data: { calendlyUrl: "https://book.test.invalid/a" } });
    const top = await platformAdmin();
    await words(top, "update_mentor", { mentor_id: shared.id, name: "Renamed Person" });
    expect(await userOf(shared.id)).toMatchObject({ name: "Renamed Person", email: shared.email });
    expect(await placesOf(shared.id)).toEqual([mine.id, other.id].sort());
    expect((await prisma.mentorAssignment.findUniqueOrThrow({ where: { id: sharedThere.id } })).calendlyUrl).toBeTruthy();
    // An archived program is on no picker, so leaving it out is not asking to remove it.
    await prisma.program.update({ where: { id: other.id }, data: { status: "ARCHIVED" } });
    await words(top, "update_mentor", { mentor_id: shared.id, program_ids: [mine.id] });
    expect(await placesOf(shared.id)).toEqual([mine.id, other.id].sort());
  });

  it("moves a name or an email for a platform admin only", async () => {
    const { boss, here } = await school();
    const email = anEmail();
    expect((await callTool(boss, "update_mentor", { mentor_id: here.id, email })).isError).toBe(true);
    expect((await callTool(boss, "update_mentor", { mentor_id: here.id, name: "Other Name", program_ids: [] })).isError).toBe(true);
    expect(await userOf(here.id)).toMatchObject({ name: here.name, email: here.email });
    expect(await prisma.mentorAssignment.count({ where: { mentorId: here.id } })).toBe(1);
    await words(await platformAdmin(), "update_mentor", { mentor_id: here.id, email });
    expect((await userOf(here.id)).email).toBe(email);
  });

  it("answers for another program's mentor as for none", async () => {
    const { other, boss, both, here, there } = await school();
    for (const tool of ["get_mentor_edit_state", "update_mentor", "archive_mentor", "restore_mentor"]) {
      const args = tool === "update_mentor" ? { program_ids: [] } : {};
      const said = await refusal(boss, tool, { mentor_id: "nope", ...args });
      expect(said, tool).toContain("nothing with that id");
      expect(await refusal(boss, tool, { mentor_id: there.id, ...args }), tool).toBe(said);
      expect(await refusal(both, tool, { mentor_id: here.id, ...args }), tool).toBe(said);
      expect(await refusal(await platformAdmin(), tool, { mentor_id: "nope", ...args }), tool).toBe(said);
      expect((await callTool(there, tool, { mentor_id: here.id, ...args })).isError, tool).toBe(true);
    }
    // A place in a program that is not theirs.
    expect((await callTool(boss, "update_mentor", { mentor_id: here.id, program_ids: [other.id] })).isError).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: there.id } })).status).toBe("ACTIVE");
  });
});

describe("assign_mentor_to_program and remove_mentor_from_program", () => {
  it("assigns a mentor of any program, and tells them once", async () => {
    const { mine, boss, there } = await school();
    const args = { program_id: mine.id, mentor_id: there.id };
    expect(await words(boss, "assign_mentor_to_program", args)).toBe("There Only assigned to Mine.");
    expect(await words(boss, "assign_mentor_to_program", args)).toContain("already assigned");
    expect(await prisma.notification.count({ where: { userId: there.id } })).toBe(1);
    // A second place there is the edit form's.
    const c = await cohort({ programId: mine.id });
    expect(await refusal(boss, "assign_mentor_to_program", { ...args, cohort_id: c.id })).toContain("update_mentor");
  });

  it("takes nobody who has left or is no mentor, into nobody else's program", async () => {
    const { mine, other, boss, both, there, here } = await school();
    const ask = (user: User, program_id: string, mentor_id: string) => refusal(user, "assign_mentor_to_program", { program_id, mentor_id });
    const said = await ask(boss, mine.id, "nope");
    expect(await ask(boss, mine.id, boss.id)).toBe(said);
    await archived(there.id);
    expect(await ask(boss, mine.id, there.id)).toBe(said);
    expect(await ask(boss, other.id, here.id)).toBe(await ask(boss, "nope", here.id));
    await ask(both, mine.id, there.id);
    expect(await placesOf(there.id)).toEqual([other.id]);
  });

  it("removes a place of one's own program only", async () => {
    const { boss, both, here, there, herePair, therePair } = await school();
    const said = await refusal(boss, "remove_mentor_from_program", { pairing_id: "nope" });
    expect(await refusal(boss, "remove_mentor_from_program", { pairing_id: therePair.id })).toBe(said);
    await refusal(both, "remove_mentor_from_program", { pairing_id: herePair.id });
    expect(await placesOf(here.id)).toHaveLength(1);
    expect(await words(boss, "remove_mentor_from_program", { pairing_id: herePair.id })).toBe("Here Only is no longer in Mine.");
    expect(await placesOf(here.id)).toEqual([]);
    expect(await placesOf(there.id)).toHaveLength(1);
  });
});

describe("archive_mentor and restore_mentor", () => {
  it("archives and brings back, with their places", async () => {
    const { mine, boss, here } = await school();
    await words(boss, "archive_mentor", { mentor_id: here.id });
    expect((await userOf(here.id)).status).toBe("ARCHIVED");
    expect((await answer(boss, "get_mentor_record", { mentor_id: here.id })).archived).toBe(true);
    await words(boss, "restore_mentor", { mentor_id: here.id });
    expect((await userOf(here.id)).status).toBe("ACTIVE");
    expect(await placesOf(here.id)).toEqual([mine.id]);
  });

  it("is not for one of two programs' admins, nor for an account that is also an admin's", async () => {
    const { mine, boss, shared, here } = await school();
    expect(await refusal(boss, "archive_mentor", { mentor_id: shared.id })).toContain("a program you don't administer");
    await grant({ userId: here.id, programId: mine.id, role: "SALES" });
    expect(await refusal(boss, "archive_mentor", { mentor_id: here.id })).toContain("only a platform admin");
    for (const m of [shared, here]) expect((await userOf(m.id)).status).toBe("ACTIVE");
  });
});

describe("a student in two programs", () => {
  it("is offered the mentor's card for the one they share only", async () => {
    const { mine, other, there } = await school();
    const s = await student({ programId: mine.id });
    const me = await userOf(s.userId);
    expect((await callTool(me, "get_mentor_card", { mentor_id: there.id })).isError).toBe(true);
    await enroll({ studentId: s.id, programId: other.id });
    expect((await answer(me, "get_mentor_card", { mentor_id: there.id })).teaches).toHaveLength(1);
  });
});
