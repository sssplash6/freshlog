import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, enroll, grant, mentor, pairing, platformAdmin, program, student } from "@/test/db";

/** The admins' notes about a student: the website's Notes, its rules, its words. */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const notes = await import("@/app/api/v1/students/[id]/notes/route");
const note = await import("@/app/api/v1/notes/[id]/route");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const read = async (id: string) => notes.GET(new Request("http://test"), ctx(id));
const add = (id: string, body: unknown) =>
  notes.POST(new Request("http://test", { method: "POST", body: JSON.stringify(body) }), ctx(id));
const edit = (id: string, body: unknown) =>
  note.PATCH(new Request("http://test", { method: "PATCH", body: JSON.stringify(body) }), ctx(id));
const remove = (id: string) => note.DELETE(new Request("http://test", { method: "DELETE" }), ctx(id));
const as = (id: string) => {
  actor.value = { id };
};

beforeEach(() => {
  actor.value = null;
});

async function setUp() {
  const ga = await program("Global Admissions");
  const aziz = await student({ programId: ga.id, name: "Aziz Tursunov" });
  const nodira = await admin("Nodira Aliyeva");
  await grant({ userId: nodira.id, programId: ga.id });
  return { ga, aziz, nodira };
}

describe("GET and POST /api/v1/students/:id/notes, PATCH and DELETE /api/v1/notes/:id", () => {
  it("answers 401, and a mentor who reaches them the 404 of a student who does not exist", async () => {
    const { ga, aziz } = await setUp();
    expect((await read(aziz.id)).status).toBe(401);
    const akmal = await mentor("Akmal Karimov");
    await pairing({ mentorId: akmal.id, programId: ga.id });
    as(akmal.id);
    expect((await read(aziz.id)).status).toBe(404);
    expect((await add(aziz.id, { program: ga.id, body: "Hi" })).status).toBe(404);
  });

  it("adds a note in the website's words, then lists it as its writer's to correct and delete", async () => {
    const { ga, aziz, nodira } = await setUp();
    as(nodira.id);
    expect(await (await add(aziz.id, { program: ga.id, body: "  " })).json()).toEqual({ ok: false, error: "Write the note first.", field: "body" });
    expect(await (await add(aziz.id, { program: ga.id, body: "Paid late in March." })).json()).toMatchObject({ ok: true, message: "Note added." });
    const page = await (await read(aziz.id)).json();
    expect(page).toEqual({
      notes: [
        {
          id: expect.any(String),
          body: "Paid late in March.",
          at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          edited: false,
          author: { id: nodira.id, name: "Nodira Aliyeva" },
          program: null,
          can: { edit: true, delete: true },
        },
      ],
      programs: [{ id: ga.id, label: "Global Admissions" }],
      max: 2000,
    });
    const [first] = page.notes;
    expect(await (await edit(first.id, { body: "Paid late in April." })).json()).toMatchObject({ ok: true, message: "Note saved." });
    expect((await (await read(aziz.id)).json()).notes[0]).toMatchObject({ body: "Paid late in April.", edited: true });
    expect(await (await remove(first.id)).json()).toMatchObject({ ok: true, message: "Note deleted." });
    expect((await (await read(aziz.id)).json()).notes).toEqual([]);
  });

  it("asks which program when the admin runs two of theirs, names the program on each note, and shows each admin only their programs' notes", async () => {
    const { ga, aziz, nodira } = await setUp();
    const masters = await program("Master's Program");
    await enroll({ studentId: aziz.id, programId: masters.id });
    await grant({ userId: nodira.id, programId: masters.id });
    as(nodira.id);
    expect(await (await add(aziz.id, { body: "Which one?" })).json()).toEqual({ ok: false, error: "Pick the program the note is for.", field: "programId" });
    await add(aziz.id, { program: ga.id, body: "About GA." });
    await add(aziz.id, { program: masters.id, body: "About the Master's." });
    const both = await (await read(aziz.id)).json();
    expect(both.notes.map((n: { body: string; program: string | null }) => [n.body, n.program])).toEqual([
      ["About GA.", "Global Admissions"],
      ["About the Master's.", "Master's Program"],
    ]);
    expect(both.programs.map((p: { label: string }) => p.label)).toEqual(["Global Admissions", "Master's Program"]);
    const lola = await admin("Lola Karimova");
    await grant({ userId: lola.id, programId: ga.id });
    as(lola.id);
    const hers = await (await read(aziz.id)).json();
    // Another admin's note: hers to read, not to change.
    expect(hers.notes.map((n: { body: string; can: unknown }) => [n.body, n.can])).toEqual([["About GA.", { edit: false, delete: false }]]);
    expect(await (await edit(both.notes[0].id, { body: "Mine now." })).json()).toEqual({ ok: false, error: "That note isn't yours to change." });
    expect((await remove(both.notes[0].id)).status).toBe(400);
  });

  it("lets a Leader read and add nothing, and a platform admin delete anyone's note", async () => {
    const { ga, aziz, nodira } = await setUp();
    as(nodira.id);
    await add(aziz.id, { program: ga.id, body: "Kept." });
    const leader = await admin("Lola Leader");
    await grant({ userId: leader.id, programId: ga.id, role: "LEADER" });
    as(leader.id);
    const page = await (await read(aziz.id)).json();
    expect(page.programs).toEqual([]);
    expect(page.notes.map((n: { body: string }) => n.body)).toEqual(["Kept."]);
    expect((await add(aziz.id, { program: ga.id, body: "Mine." })).status).toBe(403);
    const root = await platformAdmin();
    as(root.id);
    const theirs = (await (await read(aziz.id)).json()).notes[0];
    expect(theirs.can).toEqual({ edit: false, delete: true });
    expect((await remove(theirs.id)).status).toBe(200);
  });
});
