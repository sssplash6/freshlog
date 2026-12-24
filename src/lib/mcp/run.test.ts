import { notFound, redirect } from "next/navigation";
import * as z from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser } from "@/lib/dal";
import { data, defineTool, done, refused, type AnyTool, type ToolKind, type ToolResult } from "@/lib/mcp/define";
import { CALLS_PER_MINUTE, forgetHits } from "@/lib/mcp/limits";
import { forgetAnswers, once, REPEAT_WINDOW_MS } from "@/lib/mcp/repeat";
import { LOOK_ONLY, MAX_ANSWER_CHARS, READ_FAILED, runTool, WRITE_FAILED } from "@/lib/mcp/run";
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

describe("the record of it", () => {
  it("keeps who, what, how it went and which ids, and none of the words", async () => {
    const m = await mentor();
    const ctx = await contextOf(m);
    await runTool(tool(async () => done("Done.")), ctx, { student_id: "cmabc123", note: "sad" });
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
      ids: JSON.stringify({ student_id: "cmabc123" }),
    });
    expect(rows[1]).toMatchObject({ outcome: "REFUSED", ids: null });
    expect(JSON.stringify(rows)).not.toMatch(/sad|secret|aziz/i);
  });

  it("outlives the person", async () => {
    const m = await mentor();
    await callTool(m, tool(async () => done("Done.")));
    await prisma.user.delete({ where: { id: m.id } });
    expect((await calls())[0]).toMatchObject({ userId: null, grantId: null, tool: "try_it" });
  });
});
