import { notFound, redirect } from "next/navigation";
import * as z from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser } from "@/lib/dal";
import { data, defineTool, done, image, MAX_IMAGE_BYTES, NOT_FOUND, refused, unsure, type AnyTool, type ToolKind, type ToolResult } from "@/lib/mcp/define";
import { idsAmong, KEEP_DAYS, sweepCalls } from "@/lib/mcp/audit";
import { CALLS_PER_DAY, CALLS_PER_MINUTE, forgetHits, take } from "@/lib/mcp/limits";
import { forgetAnswers, inTurn, once, REPEAT_WINDOW_MS, repeatKey } from "@/lib/mcp/repeat";
import { LOOK_ONLY, MAX_ANSWER_CHARS, NOT_YOURS, READ_FAILED, runTool, WRITE_FAILED } from "@/lib/mcp/run";
import { prisma } from "@/lib/prisma";
import { mentor } from "@/test/db";
import { callTool, contextOf, wordsOf } from "@/test/mcp";

vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

beforeEach(() => {
  forgetAnswers();
  forgetHits();
  vi.restoreAllMocks();
  // The failures below are on purpose, and would fill the run's output.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

/** A tool of the test's own, around whatever it should do. */
const tool = (
  run: AnyTool["run"],
  { kind = "write", ...rest }: Partial<Pick<AnyTool, "available" | "idempotent">> & { kind?: ToolKind } = {}
): AnyTool =>
  defineTool({
    name: "try_it",
    title: "Try it",
    description: "A tool for the tests of what is around every tool.",
    group: "tests",
    kind,
    available: () => true,
    ...rest,
    input: z
      .object({
        student_id: z.string().optional().describe("A student."),
        note: z.string().max(5).optional().describe("Words."),
      })
      .strict(),
    run,
  });

const A_CUID = "cm4abcdefghijklmnopqrstuv";

const calls = () => prisma.mcpCall.findMany({ orderBy: { createdAt: "asc" } });

describe("who a tool runs as", () => {
  it("is the person the connection belongs to, though nobody is signed in to the website", async () => {
    const m = await mentor();
    const who = tool(async () => data({ id: (await getCurrentUser())?.id ?? null }), { kind: "read" });
    expect((await callTool(m, who)).structuredContent).toEqual({ id: m.id });
    // And it ends with the call.
    expect(await getCurrentUser()).toBeNull();
  });

  it("never leaks between people calling at the same time", async () => {
    const people = await Promise.all(Array.from({ length: 12 }, () => mentor()));
    // Asks who it is, waits for the others to get in between, and asks again.
    const who = tool(
      async () => {
        const before = (await getCurrentUser())?.id;
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 20));
        const after = (await getCurrentUser())?.id;
        return data({ before, after });
      },
      { kind: "read" }
    );
    const answers = await Promise.all(people.map((person) => callTool(person, who)));
    expect(answers.map((a) => a.structuredContent)).toEqual(people.map(({ id }) => ({ before: id, after: id })));
  });
});

describe("what is asked before a tool runs", () => {
  it("refuses a change on a connection that may only look", async () => {
    const run = vi.fn(async () => done("Done."));
    for (const kind of ["write", "destructive"] as const) {
      const result = await callTool(await mentor(), tool(run, { kind }), {}, { write: false });
      expect(wordsOf(result)).toBe(LOOK_ONLY);
      expect(result.isError).toBe(true);
    }
    expect((await callTool(await mentor(), tool(run, { kind: "read" }), {}, { write: false })).isError).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("refuses a tool that is not this person's, called by name", async () => {
    const run = vi.fn(async () => done("Done."));
    expect((await callTool(await mentor(), tool(run, { available: async () => false }))).isError).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("names the argument that is wrong, and refuses one it does not know", async () => {
    const m = await mentor();
    const run = vi.fn(async () => done("Done."));
    expect(wordsOf(await callTool(m, tool(run), { note: "far too long" }))).toContain("note: ");
    expect(wordsOf(await callTool(m, tool(run), { user_id: "somebody-else" }))).toContain("user_id");
    expect(wordsOf(await callTool(m, tool(run), { allow_repeat: "yes" }))).toContain("allow_repeat");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("NUL characters, which text copied out of a PDF is full of", () => {
  it("are taken out before the tool sees them, wherever they are", async () => {
    const m = await mentor();
    const seen: unknown[] = [];
    const keep = defineTool({
      ...tool(async () => done("Done.")),
      input: z
        .object({
          student_id: z.string().describe("A student."),
          lines: z.array(z.object({ words: z.string().describe("Words.") })).describe("Lines."),
        })
        .strict(),
      run: async (_ctx, args) => {
        seen.push(args);
        return done("Done.");
      },
    });
    await callTool(m, keep, { student_id: "a\u0000b", lines: [{ words: "\u0000Verbal\u0000 talk" }] });
    expect(seen).toEqual([{ student_id: "ab", lines: [{ words: "Verbal talk" }] }]);
  });
});

describe("what escapes a tool", () => {
  it("turns a redirect or a not-found into a refusal", async () => {
    const m = await mentor();
    for (const leave of [() => redirect("/login"), () => notFound()]) {
      const result = await callTool(m, tool(async () => leave()));
      expect(result.isError).toBe(true);
      expect(wordsOf(result)).not.toContain("NEXT_");
    }
    expect((await calls()).map((c) => c.outcome)).toEqual(["REFUSED", "REFUSED"]);
  });

  it("says nothing of what crashed, and that a change may have happened", async () => {
    const m = await mentor();
    const crash = async (): Promise<ToolResult> => {
      throw new Error("SELECT secret FROM User");
    };
    expect(wordsOf(await callTool(m, tool(crash)))).toBe(WRITE_FAILED);
    expect(wordsOf(await callTool(m, tool(crash, { kind: "read" })))).toBe(READ_FAILED);
    expect((await calls()).map((c) => c.outcome)).toEqual(["ERROR", "ERROR"]);
  });
});

// The staff bot tells a person "nothing was changed" for every error without the
// mark, so each way a call can end is held to it here.
describe("whether a change was made", () => {
  const UNKNOWN = { outcome: "unknown" };
  const boom = async (): Promise<ToolResult> => {
    throw new Error("boom");
  };
  const kinds = ["write", "destructive"] as const;

  it("is marked unknown when it broke off, in the words there have always been", async () => {
    const m = await mentor();
    for (const kind of kinds) {
      for (const idempotent of [true, false]) {
        expect(await callTool(m, tool(boom, { kind, idempotent }))).toEqual({
          isError: true,
          content: [{ type: "text", text: "Something went wrong. Nothing was changed, or it may have been: check before trying again." }],
          structuredContent: UNKNOWN,
        });
      }
    }
    // Looking something up changes nothing, whatever became of it.
    expect((await callTool(m, tool(boom, { kind: "read" }))).structuredContent).toBeUndefined();
  });

  it("is marked for everybody who was waiting for the same one", async () => {
    const m = await mentor();
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return boom();
    });
    const answers = await Promise.all([1, 2, 3].map(() => callTool(m, tool(run))));
    expect(run).toHaveBeenCalledTimes(1);
    for (const one of answers) expect([one.isError, one.structuredContent]).toEqual([true, UNKNOWN]);
    // Asked again once that is known, it is somebody who looked and wants it.
    const later = await callTool(m, tool(run));
    expect([run.mock.calls.length, later.structuredContent]).toEqual([2, UNKNOWN]);
  });

  it("is said of a twin when a not-found got out, which does not run it again either", async () => {
    const m = await mentor();
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return notFound();
    });
    const answers = await Promise.all([1, 2].map(() => callTool(m, tool(run))));
    expect(run).toHaveBeenCalledTimes(1);
    for (const one of answers) expect(one.structuredContent).toEqual(UNKNOWN);
  });

  it("is marked when a redirect got out that no gate makes, and not when a gate's did", async () => {
    const m = await mentor();
    const after = async (to: string, kind: ToolKind = "write") => (await callTool(m, tool(async () => redirect(to), { kind }))).structuredContent;
    expect(await after("/programs/new-one")).toEqual(UNKNOWN);
    expect(await after("/programs/new-one", "read")).toBeUndefined();
    expect([await after("/login"), await after("/mentor")]).toEqual([undefined, undefined]);
  });

  it("is marked when a not-found got out, which may be of something read after the change", async () => {
    const m = await mentor();
    const rename = tool(async () => {
      await prisma.user.update({ where: { id: m.id }, data: { name: "After" } });
      return notFound();
    });
    const result = await callTool(m, rename);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.id } })).name).toBe("After");
    expect([result.isError, wordsOf(result), result.structuredContent]).toEqual([true, NOT_FOUND, UNKNOWN]);
    expect((await callTool(m, tool(async () => notFound(), { kind: "read" }))).structuredContent).toBeUndefined();
  });

  it("stays marked when a tool says so itself, however long its words are", async () => {
    const m = await mentor();
    for (const words of ["The first half was saved.", "x".repeat(MAX_ANSWER_CHARS + 1)]) {
      expect((await callTool(m, tool(async () => unsure(words)))).structuredContent).toEqual(UNKNOWN);
    }
  });

  it("is not marked by anything that stops a call before the work, for nothing was done", async () => {
    const m = await mentor();
    const run = vi.fn(async () => done("Done."));
    const refusals = [
      await callTool(m, tool(run), {}, { write: false }),
      await callTool(m, tool(run, { available: () => false })),
      await callTool(m, tool(run), { note: "far too long" }),
      await callTool(m, tool(run), { allow_repeat: "yes" }),
      await callTool(m, tool(async () => refused("The card is full."))),
    ];
    while (take("write", m.id));
    refusals.push(await callTool(m, tool(run)));
    for (const one of refusals) expect([one.isError, one.structuredContent]).toEqual([true, undefined]);
    expect(run).not.toHaveBeenCalled();
  });

  it("is never an error once it worked", async () => {
    const m = await mentor();
    const long = await callTool(m, tool(async () => data({ rows: "x".repeat(MAX_ANSWER_CHARS) })));
    expect(long.isError).toBeUndefined();
    const twice = [await callTool(m, tool(async () => done("Done."))), await callTool(m, tool(async () => done("Done.")))];
    expect(twice.map((one) => one.isError)).toEqual([undefined, undefined]);
  });
});

describe("the repeat guard", () => {
  const counted = (idempotent?: boolean) => {
    const run = vi.fn(async () => done(`Done, number ${run.mock.calls.length}.`));
    return { run, it: tool(run, { idempotent }) };
  };

  it("answers the same call again with the first result, and says so", async () => {
    const m = await mentor();
    const { run, it: once } = counted();
    await callTool(m, once, { student_id: "s1", note: "a" });
    // The order arguments come in is not a difference.
    const again = await callTool(m, once, { note: "a", student_id: "s1" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(again.isError).toBeUndefined();
    expect(wordsOf(again)).toContain("not done twice");
    expect(wordsOf(again)).toContain("Done, number 1.");
    expect((await calls()).map((c) => c.outcome)).toEqual(["OK", "REPEATED"]);
  });

  it("holds while the first is still running", async () => {
    const m = await mentor();
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return done("Done.");
    });
    await Promise.all([callTool(m, tool(run)), callTool(m, tool(run)), callTool(m, tool(run))]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("lets through other arguments, other people, and somebody who means it", async () => {
    const [m, other] = [await mentor(), await mentor()];
    const { run, it: once } = counted();
    await callTool(m, once, { student_id: "s1" });
    await callTool(m, once, { student_id: "s2" });
    await callTool(other, once, { student_id: "s1" });
    await callTool(m, once, { student_id: "s1", allow_repeat: true });
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("does not hold back a second try after a refusal or a crash", async () => {
    const m = await mentor();
    const run = vi
      .fn<() => Promise<ToolResult>>()
      .mockResolvedValueOnce(refused("Not yet."))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(done("Done."));
    await callTool(m, tool(run));
    await callTool(m, tool(run));
    expect(wordsOf(await callTool(m, tool(run)))).toBe("Done.");
  });

  it("still knows the first one after a forced second one failed", async () => {
    const m = await mentor();
    // After one that broke off nobody knows how it stands, so that is not called done.
    for (const [fails, words] of [
      [async () => refused("The card is full."), "not done twice"],
      [async () => { throw new Error("boom"); }, "Not done now."],
    ] as const) {
      forgetAnswers();
      const run = vi.fn<() => Promise<ToolResult>>().mockResolvedValueOnce(done("Done, the first.")).mockImplementationOnce(fails);
      await callTool(m, tool(run));
      expect((await callTool(m, tool(run), { allow_repeat: true })).isError).toBe(true);
      const again = wordsOf(await callTool(m, tool(run)));
      expect(again).toContain(words);
      expect(again).toContain("Done, the first.");
      expect(run).toHaveBeenCalledTimes(2);
    }
  });

  it("goes back past every one that failed, and to none when the first did too", async () => {
    const ask = (key: string, result: ToolResult, anyway = false) => once(key, async () => result, { anyway });
    await ask("k", done("First."));
    for (const why of ["No.", "Still no."]) expect(wordsOf((await ask("k", refused(why), true)).result)).toBe(why);
    const again = await ask("k", done("Again."));
    expect([again.repeated, wordsOf(again.result)]).toEqual([true, "First."]);

    await ask("j", refused("No."));
    await ask("j", refused("No."), true);
    expect((await ask("j", done("At last."))).repeated).toBe(false);
  });

  /** A change that takes a moment, so that others can be sent meanwhile. */
  const slow = () => {
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return done(`Done, number ${run.mock.calls.length}.`);
    });
    return run;
  };

  // An app that hears nothing sends the whole request again, and a model that
  // was told to say allow_repeat has said it in both.
  it("does one more once, however often that request is sent", async () => {
    const m = await mentor();
    const run = slow();
    const ask = (args = {}) => callTool(m, tool(run), args);
    await ask();
    const forced = await Promise.all([1, 2, 3].map(() => ask({ allow_repeat: true })));
    forced.push(await ask({ allow_repeat: true }));
    expect(run).toHaveBeenCalledTimes(2);
    expect(forced.filter((one) => wordsOf(one).includes("not done twice"))).toHaveLength(3);
    for (const one of forced) expect(wordsOf(one)).toContain("Done, number 2.");
    // Saying allow_repeat again would change nothing, so it is not suggested.
    expect(wordsOf(forced[3])).toContain("wait a minute and a half");
    expect(wordsOf(forced[3])).not.toContain("allow_repeat");
    await ask();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does one more only once the first is over, for nobody can know before that whether it worked", async () => {
    const m = await mentor();
    const run = slow();
    const first = callTool(m, tool(run));
    await vi.waitUntil(() => run.mock.calls.length === 1, { interval: 1 });
    const early = await callTool(m, tool(run), { allow_repeat: true });
    await first;
    expect(run).toHaveBeenCalledTimes(1);
    expect(wordsOf(early)).toContain("Send allow_repeat: true only if");
    await callTool(m, tool(run), { allow_repeat: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("allows a third on purpose when the time is up", async () => {
    let now = 0;
    const more = async () => (await once("k", async () => done("Done."), { anyway: true, clock: () => now })).repeated;
    expect([await more(), await more()]).toEqual([false, true]);
    now = REPEAT_WINDOW_MS + 1;
    expect(await more()).toBe(false);
  });

  it("tells two dates apart, and will not guess about what it can't compare", () => {
    const key = (args: unknown) => repeatKey("somebody", "try_it", args);
    const on = (day: string) => key({ when: [{ day: new Date(day) }] });
    expect(on("2026-01-01")).not.toBe(on("2026-02-02"));
    expect(on("2026-01-01")).toBe(on("2026-01-01"));
    for (const odd of [new Map(), new Set(), new File([], "x")]) expect(() => key({ odd })).toThrow("can't compare");
    expect(key({ a: undefined, b: Object.create(null) })).toBe(key({ b: {} }));
  });

  it("is not for reads or for a change that is the same done twice", async () => {
    const m = await mentor();
    const { run, it: idempotent } = counted(true);
    await callTool(m, idempotent);
    await callTool(m, idempotent);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("ends 90 seconds after the first one worked", async () => {
    let now = 0;
    const clock = () => now;
    const work = vi.fn(async () => done("Done."));
    await once("k", work, { clock });
    now = REPEAT_WINDOW_MS;
    expect((await once("k", work, { clock })).repeated).toBe(true);
    now = REPEAT_WINDOW_MS + 1;
    expect((await once("k", work, { clock })).repeated).toBe(false);
    expect(work).toHaveBeenCalledTimes(2);
  });
});

describe("one person's changes, sent all at once", () => {
  /** A record that every change reads, thinks about, and saves whole, as most tools do. */
  const record = () => {
    let saved: Record<string, string> = {};
    const change = (idempotent?: boolean) =>
      tool(
        async (_ctx, given) => {
          const read = saved;
          await new Promise((resolve) => setTimeout(resolve, 5));
          saved = { ...read, ...given };
          return done("Saved.");
        },
        { idempotent }
      );
    return { change, saved: () => saved };
  };

  it("are made one after another, so none puts back what another has just changed", async () => {
    const m = await mentor();
    for (const idempotent of [true, false]) {
      const { change, saved } = record();
      await Promise.all([callTool(m, change(idempotent), { student_id: "s1" }), callTool(m, change(idempotent), { note: "a" })]);
      expect(saved()).toEqual({ student_id: "s1", note: "a" });
    }
  });

  it("go on after one that was refused or broke", async () => {
    const m = await mentor();
    const answers = await Promise.all([
      callTool(m, tool(async () => refused("No.")), { note: "1" }),
      callTool(m, tool(async () => { throw new Error("boom"); }), { note: "2" }),
      callTool(m, tool(async () => done("Done.")), { note: "3" }),
    ]);
    expect(answers.map(wordsOf)).toEqual(["No.", WRITE_FAILED, "Done."]);
  });

  it("ask again whose the tool is when their turn comes", async () => {
    const m = await mentor();
    let theirs = true;
    const give = tool(async () => { theirs = false; return done("Given away."); }, { available: () => theirs });
    const answers = await Promise.all([callTool(m, give, { note: "1" }), callTool(m, give, { note: "2" })]);
    expect(answers.map(wordsOf).sort()).toEqual(["Given away.", NOT_YOURS].sort());
  });

  it("keep nobody else waiting, and no looking up", async () => {
    const [m, other] = [await mentor(), await mentor()];
    let finish = () => {};
    const stuck = callTool(m, tool(() => new Promise((resolve) => (finish = () => resolve(done("At last."))))));
    await vi.waitUntil(() => finish.toString() !== "() => {}", { interval: 1 });
    expect(wordsOf(await callTool(other, tool(async () => done("Done."))))).toBe("Done.");
    expect((await callTool(m, tool(async () => data({}), { kind: "read" }))).isError).toBeUndefined();
    finish();
    expect(wordsOf(await stuck)).toBe("At last.");
  });

  it("are not started when the ones before take too long, and are not blocked for good by one that never ends", async () => {
    const never = inTurn("p", () => new Promise<string>(() => {}), () => "late", { turnMs: 60 });
    void never;
    const work = vi.fn(async () => "done");
    expect(await inTurn("p", work, () => "late", { waitMs: 10 })).toBe("late");
    expect(work).not.toHaveBeenCalled();
    expect(await inTurn("p", work, () => "late", { waitMs: 5000 })).toBe("done");
  });
});

describe("a call sent again after something else was changed", () => {
  const setting = (idempotent?: boolean) => {
    const state = { note: "", times: 0 };
    const set = tool(
      async (_ctx, given: { note?: string }) => {
        state.note = given.note ?? "";
        state.times++;
        return done(`It is ${state.note}.`);
      },
      { idempotent }
    );
    return { state, set };
  };

  it("is never reported as done when it may have been undone", async () => {
    const m = await mentor();
    for (const between of ["the same tool", "another", "one that is the same done twice"]) {
      forgetAnswers();
      const { state, set } = setting();
      const undo = { ...tool(async () => { state.note = "b"; return done("Undone."); }, { idempotent: between.startsWith("one") }), name: "undo_it" };
      await callTool(m, set, { note: "a" });
      await (between === "the same tool" ? callTool(m, set, { note: "b" }) : callTool(m, undo));
      const back = await callTool(m, set, { note: "a" });
      expect([back.isError, state.note], between).toEqual([true, "b"]);
      expect(wordsOf(back)).toContain("Not done now.");
      expect(wordsOf(back)).toContain("The first time it answered: It is a.");
      // And the way on that it names works.
      expect(wordsOf(await callTool(m, set, { note: "a", allow_repeat: true }))).toBe("It is a.");
      expect(state.note).toBe("a");
    }
  });

  it("is never reported as done when what came between broke off, and may have undone it", async () => {
    const m = await mentor();
    for (const idempotent of [true, false]) {
      forgetAnswers();
      const { state, set } = setting();
      const undo = { ...tool(async (): Promise<ToolResult> => { state.note = "b"; throw new Error("boom"); }, { idempotent }), name: "undo_it" };
      await callTool(m, set, { note: "a" });
      await callTool(m, undo);
      const back = await callTool(m, set, { note: "a" });
      expect([back.isError, state.note]).toEqual([true, "b"]);
      expect(wordsOf(back)).toContain("Not done now.");
    }
  });

  it("is still held back when an app sends a whole batch twice", async () => {
    const m = await mentor();
    const { state, set } = setting();
    for (let time = 0; time < 2; time++) for (const note of ["a", "b"]) await callTool(m, set, { note });
    expect(state.times).toBe(2);
  });

  it("is an ordinary repeat when what came between failed, or was somebody else's", async () => {
    const [m, other] = [await mentor(), await mentor()];
    const { set } = setting();
    await callTool(m, set, { note: "a" });
    await callTool(m, tool(async () => refused("No.")), { note: "x" });
    await callTool(other, set, { note: "b" });
    const again = await callTool(m, set, { note: "a" });
    expect(again.isError).toBeUndefined();
    expect(wordsOf(again)).toContain("not done twice");
  });
});

describe("how often and how much", () => {
  it("stops a person whose app is in a loop, and nobody else", async () => {
    const [m, other] = [await mentor(), await mentor()];
    const ctx = await contextOf(m);
    const remove = tool(async () => done("Gone."), { kind: "destructive" });
    for (let i = 0; i < CALLS_PER_MINUTE.destructive; i++) await runTool(remove, ctx, { student_id: `s${i}` });
    const result = await runTool(remove, ctx, { student_id: "one more" });
    expect(result.isError).toBe(true);
    expect(wordsOf(result)).toContain("Too many calls");
    expect((await calls()).at(-1)?.outcome).toBe("LIMITED");
    expect((await callTool(other, remove)).isError).toBeUndefined();
    // Looking things up is counted apart from changing them.
    expect((await runTool(tool(async () => data({}), { kind: "read" }), ctx, {})).isError).toBeUndefined();
  });

  it("keeps one row of a loop, however long it goes on", async () => {
    const m = await mentor();
    const ctx = await contextOf(m);
    const remove = tool(async () => done("Gone."), { kind: "destructive" });
    for (let i = 0; i < CALLS_PER_MINUTE.destructive + 25; i++) await runTool(remove, ctx, { student_id: `s${i}` });
    const outcomes = (await calls()).map((c) => c.outcome);
    expect(outcomes.filter((o) => o === "LIMITED")).toHaveLength(1);
    expect(outcomes).toHaveLength(CALLS_PER_MINUTE.destructive + 1);
  });

  it("counts an attempt at a tool the connection may not use", async () => {
    const ctx = await contextOf(await mentor(), { write: false });
    const remove = tool(async () => done("Gone."), { kind: "destructive" });
    for (let i = 0; i < CALLS_PER_MINUTE.destructive; i++) expect(wordsOf(await runTool(remove, ctx, {}))).toBe(LOOK_ONLY);
    expect(wordsOf(await runTool(remove, ctx, {}))).toContain("Too many calls");
  });

  it("ends the day's calls at some point", async () => {
    const m = await mentor();
    for (let i = 0; i < CALLS_PER_DAY; i++) take("day", m.id);
    const run = vi.fn(async () => data({}));
    expect(wordsOf(await callTool(m, tool(run, { kind: "read" })))).toContain("5,000 calls in a day");
    expect(run).not.toHaveBeenCalled();
    expect((await callTool(await mentor(), tool(run, { kind: "read" }))).isError).toBeUndefined();
  });

  it("leaves out the structured copy when only the two together are too long", async () => {
    const m = await mentor();
    const half = "x".repeat(MAX_ANSWER_CHARS / 2);
    const both = await callTool(m, tool(async () => data({ rows: half }), { kind: "read" }));
    expect(both.isError).toBeUndefined();
    expect(both.structuredContent).toBeUndefined();
    expect(JSON.parse(wordsOf(both))).toEqual({ rows: half });
    const short = await callTool(m, tool(async () => data({ rows: "x" }), { kind: "read" }));
    expect(short.structuredContent).toEqual({ rows: "x" });
  });

  it("sends a small picture and not a large one", async () => {
    const m = await mentor();
    const picture = (bytes: number, kind: ToolKind) =>
      callTool(m, tool(async () => image(new Uint8Array(bytes), "image/png"), { kind }));
    expect(wordsOf(await picture(MAX_IMAGE_BYTES, "read"))).toBe("[image/png]");
    const large = await picture(MAX_IMAGE_BYTES + 3, "read");
    expect([large.isError, wordsOf(large)]).toEqual([true, expect.stringContaining("website")]);
    expect(wordsOf(await picture(MAX_IMAGE_BYTES + 3, "write"))).toMatch(/^Done\./);
  });

  it("refuses an answer too long to read, but never says a change that happened did not", async () => {
    const m = await mentor();
    const long = async () => data({ rows: "x".repeat(MAX_ANSWER_CHARS) });
    const read = await callTool(m, tool(long, { kind: "read" }));
    expect(read.isError).toBe(true);
    expect(wordsOf(read)).toContain("smaller limit");
    const write = await callTool(m, tool(long));
    expect(write.isError).toBeUndefined();
    expect(wordsOf(write)).toMatch(/^Done\./);
  });
});

describe("the server's log", () => {
  it("says where a tool broke and nothing of what it was given", async () => {
    const m = await mentor();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const secret = "a private note\n    at Aziz's own words";
    // Prisma prints the whole call, note and all, when a field is wrong.
    const invalid = tool(async () => {
      await prisma.notification.create({ data: { title: secret, message: secret, userId: 5 } as never });
      return done("Done.");
    });
    const unreadable = tool(async () => done(JSON.parse(secret)));
    const mistake = tool(async () => done((undefined as unknown as { name: string }).name));
    for (const broken of [invalid, unreadable, mistake]) await callTool(m, broken, { note: "sad" }).then(forgetAnswers);
    const lines = log.mock.calls.map((line) => line.map(String).join(" "));
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).not.toMatch(/private|Aziz|sad/);
    expect(lines[0]).toContain("PrismaClientValidationError");
    expect(lines[1]).toContain("SyntaxError");
    // A mistake of our own keeps its words, which are the program's.
    expect(lines[2]).toContain("Cannot read properties of undefined");
    for (const line of lines) expect(line).toMatch(/\n\s+at /);
  });
});

describe("the record of it", () => {
  it("keeps who, what, how it went and which ids, and none of the words", async () => {
    const m = await mentor();
    const ctx = await contextOf(m);
    await runTool(tool(async () => done("Done.")), ctx, { student_id: A_CUID, note: "sad" });
    // Refused before it ran, and recorded all the same.
    await runTool(tool(async () => done("Done.")), ctx, { student_id: "aziz@example.com", note: "a secret about Aziz" });
    const rows = await calls();
    expect(rows[0]).toMatchObject({
      userId: m.id,
      grantId: ctx.grantId,
      clientHost: "claude.ai",
      tool: "try_it",
      kind: "write",
      outcome: "OK",
      ids: JSON.stringify({ student_id: A_CUID }),
    });
    expect(rows[1]).toMatchObject({ outcome: "REFUSED", ids: null });
    expect(JSON.stringify(rows)).not.toMatch(/sad|secret|aziz/i);
  });

  it("keeps nothing of an argument the tool does not have, whatever it is called", async () => {
    const m = await mentor();
    await callTool(m, tool(async () => done("Done.")), { student_id: A_CUID, card_id: "8600123412341234" });
    expect((await calls())[0]).toMatchObject({ outcome: "REFUSED", ids: null });
  });

  it("takes for an id only what this app gives out as one", () => {
    const upload = "a-_4".repeat(10) + "xyz";
    expect(JSON.parse(idsAmong({ student_id: A_CUID, upload_id: upload, session_ids: [A_CUID, "8600123412341234"] })!)).toEqual({
      student_id: A_CUID,
      upload_id: upload,
      session_ids: [A_CUID],
    });
    for (const no of ["8600123412341234", "998901234567", "AA1234567", "1".repeat(43), "aziz1", `${A_CUID}x`, 5, null]) {
      expect(idsAmong({ card_id: no }), String(no)).toBeNull();
    }
    expect(idsAmong({ note: A_CUID })).toBeNull();
  });

  it("goes in time: what was looked up first, what was changed later", async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const row = (kind: ToolKind, days: number) =>
      prisma.mcpCall.create({
        data: { tool: `${kind} ${days}`, kind, clientHost: "claude.ai", outcome: "OK", durationMs: 1, createdAt: new Date(now - days * day) },
      });
    for (const kind of ["read", "write"] as const) for (const days of [1, KEEP_DAYS.read + 1, KEEP_DAYS.change + 1]) await row(kind, days);
    await sweepCalls(now);
    expect((await calls()).map((c) => c.tool).sort()).toEqual(["read 1", "write 1", `write ${KEEP_DAYS.read + 1}`]);
  });

  it("outlives the person", async () => {
    const m = await mentor();
    await callTool(m, tool(async () => done("Done.")));
    await prisma.user.delete({ where: { id: m.id } });
    expect((await calls())[0]).toMatchObject({ userId: null, grantId: null, tool: "try_it" });
  });
});
