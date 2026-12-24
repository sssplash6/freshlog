import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchClientDocument, type FetchDocument } from "@/lib/mcp/oauth/client-document";
import { allowedRedirect, clientFrom, forgetClients, redirectListed } from "@/lib/mcp/oauth/clients";

const ID = "https://chatgpt.com/oauth/abc/client.json";
const CALLBACK = "https://chatgpt.com/connector/oauth/abc_-1";

beforeEach(() => {
  forgetClients();
  vi.stubEnv("MCP_STATIC_CLIENT_ID", "");
  vi.stubEnv("MCP_CLIENT_HOSTS", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

const serving = (body: unknown, maxAgeSeconds: number | null = null) =>
  vi.fn<FetchDocument>(async () => ({ body, maxAgeSeconds }));
const good = { client_id: ID, client_name: "ChatGPT", redirect_uris: [CALLBACK] };

describe("where a person may be sent back to", () => {
  it("is Claude, ChatGPT and their own computer", () => {
    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      CALLBACK,
      "http://localhost/callback",
      "http://localhost:3118/callback",
      "http://127.0.0.1:65535/callback",
    ]) expect(allowedRedirect(uri), uri).toBe(true);
  });

  it("is nowhere else", () => {
    for (const uri of [
      "http://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
      "https://CLAUDE.ai/api/mcp/auth_callback",
      "https://chatgpt.com/connector/oauth/",
      "https://chatgpt.com/connector/oauth/a%2Fb",
      "https://chatgpt.com/connector/oauth/a#b",
      `${CALLBACK}\n`,
      "https://localhost:3118/callback",
      "http://localhost:3118/callback/",
      "http://localhost:/callback",
      "http://localhost:3118/callback?x=1",
      "http://localhost.evil.example/callback",
      "http://127.0.0.2:3118/callback",
      "http://[::1]:3118/callback",
      "freshlog://auth",
    ]) expect(allowedRedirect(uri), uri).toBe(false);
  });

  it("matches the document letter for letter, but for a loopback port", () => {
    const listed = [CALLBACK, "http://localhost:3000/callback"];
    expect(redirectListed(CALLBACK, listed)).toBe(true);
    expect(redirectListed(`${CALLBACK}2`, listed)).toBe(false);
    expect(redirectListed("http://localhost:41234/callback", listed)).toBe(true);
    expect(redirectListed("http://127.0.0.1:41234/callback", listed)).toBe(false);
  });
});

describe("an app's document", () => {
  it("is believed about its redirects, and its name is kept apart from its host", async () => {
    expect(await clientFrom(ID, CALLBACK, serving(good))).toEqual({ id: ID, host: "chatgpt.com", name: "ChatGPT" });
  });

  it.each<[string, unknown]>([
    ["claims another address", { ...good, client_id: "https://chatgpt.com/oauth/other/client.json" }],
    ["claims none", { redirect_uris: [CALLBACK] }],
    ["lists no redirects", { client_id: ID }],
    ["lists something else as redirects", { client_id: ID, redirect_uris: [1] }],
    ["is a list", [good]],
    ["is nothing", null],
  ])("is refused when it %s", async (_, body) => {
    expect(await clientFrom(ID, CALLBACK, serving(body))).toHaveProperty("refused");
  });

  it("is refused when it cannot be read, and asked for again next time", async () => {
    const down = vi.fn<FetchDocument>().mockRejectedValueOnce(new Error("answered 503")).mockResolvedValue({ body: good, maxAgeSeconds: null });
    expect(await clientFrom(ID, CALLBACK, down)).toHaveProperty("refused");
    expect(await clientFrom(ID, CALLBACK, down)).toHaveProperty("id");
  });

  it("is kept for as long as it says, and never over an hour", async () => {
    const reads = async (maxAge: number | null, seconds: number) => {
      forgetClients();
      const fetcher = serving(good, maxAge);
      await clientFrom(ID, CALLBACK, fetcher, 0);
      await clientFrom(ID, CALLBACK, fetcher, seconds * 1000);
      return fetcher.mock.calls.length;
    };
    expect(await reads(null, 3599)).toBe(1);
    expect(await reads(null, 3600)).toBe(2);
    expect(await reads(86_400, 3600)).toBe(2);
    expect(await reads(60, 61)).toBe(2);
    expect(await reads(0, 0)).toBe(2);
  });
});

describe("reading it", () => {
  const answer = (body: BodyInit | null, init: ResponseInit = {}) => {
    const fetch = vi.fn(async (...args: [string, RequestInit]) => {
      void args;
      return new Response(body, { headers: { "Content-Type": "application/json" }, ...init });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("follows no redirect and does not wait for ever", async () => {
    const fetch = answer(JSON.stringify(good), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=300" } });
    expect(await fetchClientDocument(ID)).toEqual({ body: good, maxAgeSeconds: 300 });
    const options = fetch.mock.calls[0][1];
    expect(options.redirect).toBe("error");
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("gives up on anything but a small JSON document", async () => {
    answer("<html>", { headers: { "Content-Type": "text/html" } });
    await expect(fetchClientDocument(ID)).rejects.toThrow("not JSON");
    answer("{}", { status: 404, headers: { "Content-Type": "application/json" } });
    await expect(fetchClientDocument(ID)).rejects.toThrow("404");
    answer("not json");
    await expect(fetchClientDocument(ID)).rejects.toThrow();
    // Without a length to go by, so it has to be counted on the way in.
    let sent = 0;
    answer(
      new ReadableStream({
        pull(controller) {
          sent += 1;
          controller.enqueue(new Uint8Array(16 * 1024));
          if (sent > 1000) controller.close();
        },
      })
    );
    await expect(fetchClientDocument(ID)).rejects.toThrow("bytes");
    expect(sent).toBeLessThan(10);
  });
});
