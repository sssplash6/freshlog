import { isValidElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AiAccessSwitch } from "@/components/forms/ai-access";
import { mentor, platformAdmin, program, student } from "@/test/db";

const session = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@/lib/auth", () => ({ auth: async () => (session.id ? { user: { id: session.id } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
afterEach(() => vi.unstubAllEnvs());

function switches(node: ReactNode): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(switches);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [...(node.type === AiAccessSwitch ? [node.props] : []), ...Object.values(node.props).flatMap((v) => switches(v as ReactNode))];
}

describe("Claude and ChatGPT on the Platform page", () => {
  it("lists the team, all off, and no student; and nothing while the connector is off", async () => {
    const [boss, m] = [await platformAdmin(), await mentor()];
    const kid = await student({ programId: (await program()).id });
    session.id = boss.id;
    const { default: Page } = await import("./page");
    vi.stubEnv("MCP_ENABLED", "1");
    const shown = switches(await Page());
    const ids = shown.map((s) => s.userId);
    expect(ids).toEqual(expect.arrayContaining([boss.id, m.id]));
    expect(ids).not.toContain(kid.userId);
    expect(shown.every((s) => s.on === false)).toBe(true);
    vi.stubEnv("MCP_ENABLED", "");
    expect(switches(await Page())).toEqual([]);
  });
});
