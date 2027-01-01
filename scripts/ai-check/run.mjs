// Tries the AI connector's features by talking to a real AI. See README.md.
//   node scripts/ai-check/run.mjs [--only name,name] [--jobs 5] [--model sonnet] [--set features|messy] [--port 3200] [--out dir]
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HARD, TASKS } from "./tasks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const require = createRequire(join(ROOT, "package.json"));
const Database = require("better-sqlite3");
const { encode } = await import("file://" + require.resolve("@auth/core/jwt"));

const opt = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const OUT = resolve(opt("out", "ai-check-out"));
const MODEL = opt("model", "sonnet");
const JOBS = Number(opt("jobs", 5));
const only = opt("only", "")?.split(",").filter(Boolean);
const PORT = Number(opt("port", 3200));
const tasks = (opt("set", "features") === "messy" ? HARD : TASKS).filter((t) => !only.length || only.includes(t.name));
mkdirSync(OUT, { recursive: true });

const SECRET = "ai-check-secret";
const SITE = "http://localhost:3101"; // what the app calls itself; each copy listens on its own port
const TEMPLATE = join(OUT, "ai-check-template.db");
const env = (db) => ({
  ...process.env, DATABASE_URL: `file:${db}`, NEXTAUTH_SECRET: SECRET, NEXTAUTH_URL: SITE, AUTH_TRUST_HOST: "true", MCP_ENABLED: "1",
  GOOGLE_CONNECT_CLIENT_ID: "made-up", GOOGLE_CONNECT_CLIENT_SECRET: "made-up", GOOGLE_TOKEN_KEY: Buffer.alloc(32).toString("base64"),
  FRESHWEEK_URL: "http://freshweek.example", PAYROLL_API_SECRET: "made-up",
  APDASH_URL: "http://admissions.example", APDASH_PUBLIC_URL: "http://admissions.example", APDASH_API_SECRET: "made-up",
  RESEND_API_KEY: "", TELEGRAM_BOT_TOKEN: "", OPENROUTER_API_KEY: "", NODE_OPTIONS: `--require ${join(HERE, "fake-services.cjs")}`,
});
const sh = (cmd, args, o = {}) => new Promise((done) => {
  const p = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], ...o });
  let out = "", err = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  const t = setTimeout(() => p.kill("SIGKILL"), o.timeout ?? 180_000);
  p.on("close", (code) => { clearTimeout(t); done({ code, out, err }); });
});
async function serve(db, port) {
  const p = spawn("node", ["node_modules/next/dist/bin/next", "start", "-p", String(port)], { cwd: ROOT, env: env(db), stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; p.stdout.on("data", (d) => (log += d)); p.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    if (await fetch(`http://localhost:${port}/privacy`).then((r) => r.ok, () => false)) return { log: () => log, stop: () => new Promise((r) => { p.on("close", r); p.kill("SIGTERM"); setTimeout(() => p.kill("SIGKILL"), 3000).unref(); }) };
    await new Promise((r) => setTimeout(r, 250));
  }
  p.kill("SIGKILL"); throw new Error("the app didn't start: " + log);
}

/* ------------------------------------------------ who is asking, and their connection */
const PEOPLE = { platform: "timur@school.example", admin: "lola@school.example", both: "dilnoza@school.example", mentor: "akmal@school.example", student: "malika.", newcomer: "bobur@", leaving: "otabek" };
const cookieOf = async (u) => "authjs.session-token=" + (await encode({ token: { sub: u.id, uid: u.id, email: u.email }, secret: SECRET, salt: "authjs.session-token", maxAge: 86400 }));
/** The real connect page and the real token exchange, as a Claude app does them. */
async function connect(port, user) {
  const at = (p) => `http://localhost:${port}${p}`, cb = "http://localhost:5999/callback", cookie = await cookieOf(user);
  const reg = await (await fetch(at("/oauth/register"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [cb], client_name: "Claude" }) })).json();
  const v = randomBytes(32).toString("base64url");
  const u = at("/oauth/authorize?") + new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: cb, code_challenge: createHash("sha256").update(v).digest("base64url"), code_challenge_method: "S256", resource: SITE + "/mcp", scope: "read write", state: "s" });
  const page = await (await fetch(u, { headers: { cookie } })).text();
  const found = /name="token" value="([^"]*)"/.exec(page);
  if (!found) throw new Error(`${user.email} may not connect: ${page.replace(/<style[^]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 400)}`);
  const token = found[1].replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c));
  const r = await fetch(u, { method: "POST", redirect: "manual", headers: { cookie, origin: SITE }, body: new URLSearchParams({ token, decision: "allow", write: "1" }) });
  const code = new URL(r.headers.get("location")).searchParams.get("code");
  const t = await (await fetch(at("/oauth/token"), { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: reg.client_id, code, redirect_uri: cb, code_verifier: v, resource: SITE + "/mcp" }) })).json();
  if (!t.access_token) throw new Error("no token: " + JSON.stringify(t));
  return t.access_token;
}
async function prepare() {
  const raw = join(OUT, "ai-check-raw.db");
  for (const f of [raw, raw + "-wal", raw + "-shm", TEMPLATE]) rmSync(f, { force: true });
  const mig = await sh("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: `file:${raw}` } });
  const seed = await sh("npx", ["tsx", "scripts/ai-check/seed.ts"], { env: { ...env(raw), NODE_OPTIONS: "--conditions=react-server" } });
  if (mig.code || seed.code) throw new Error(mig.err + seed.err);
  const app = await serve(raw, PORT - 10), db = new Database(raw), who = {};
  // Off for everybody until a platform admin turns it on: here, for all of them.
  db.exec("UPDATE User SET aiAccess = 1");
  for (const [role, email] of Object.entries(PEOPLE)) {
    const user = db.prepare("SELECT id, email FROM User WHERE email LIKE ?").get(email + "%");
    who[role] = { ...user, token: await connect(PORT - 10, user), cookie: await cookieOf(user) };
  }
  await app.stop();
  // The command-line client comes back to localhost; claude.ai is who it stands in for, and the app speaks to it as such.
  db.exec("UPDATE McpGrant SET clientHost = 'claude.ai'");
  db.exec(`VACUUM INTO '${TEMPLATE}'`); db.close();
  return who;
}

/**
 * Between the AI and the app, one change: the mark that says "a person must press Allow" (requiresUserInteraction).
 * With no screen to press it on, the client refuses those tools outright, which is right, and would leave them untried.
 * Without the mark it asks approve.mjs, which plays the person. Everything else passes through untouched.
 */
function screen(port) {
  const server = createServer(async (req, res) => {
    try {
      const body = []; for await (const c of req) body.push(c);
      const { host, connection, "content-length": _, ...headers } = req.headers;
      const r = await fetch(`http://localhost:${port}${req.url}`, { method: req.method, headers, body: body.length ? Buffer.concat(body) : undefined });
      const text = (await r.text()).replaceAll('"anthropic/requiresUserInteraction":true', '"anthropic/requiresUserInteraction":false');
      const back = Object.fromEntries([...r.headers].filter(([k]) => !["content-length", "content-encoding", "transfer-encoding", "connection"].includes(k)));
      res.writeHead(r.status, back); res.end(text);
    } catch (e) { res.writeHead(502); res.end(String(e)); }
  });
  return new Promise((done) => server.listen(port + 100, "127.0.0.1", () => done(() => { server.closeAllConnections(); server.close(); })));
}
/** The person running this must not turn up in the made-up school. */
const { CLAUDE_CODE_USER_EMAIL: _, ...CLIENT_ENV } = process.env;

/* --------------------------------------------------------------- one question */
const SYSTEM = `You are Claude, a helpful assistant in a chat app. The person has connected you to Freshlog, their school's platform for tracking mentoring hours, and you use its tools to do what they ask. Today is ${new Date(Date.now() + 5 * 3600e3).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}, in Tashkent.`;

async function drop(port, who, path) {
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  try {
    const c = await browser.newContext();
    const [name, value] = who.cookie.split(/=(.*)/s);
    await c.addCookies([{ name, value, domain: "localhost", path: "/" }]);
    const page = await c.newPage();
    await page.goto(`http://localhost:${port}${path}`);
    await page.waitForLoadState("networkidle");
    await page.locator('input[type="file"]').setInputFiles(join(ROOT, "public/brand/apple-touch-icon.png"));
    await page.getByRole("status").filter({ hasText: /./ }).waitFor({ timeout: 10_000 });
  } finally { await browser.close(); }
}

async function ask(t, port, who) {
  const dir = join(OUT, t.name); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const file = join(dir, "ai-check.db");
  const made = new Database(TEMPLATE, { readonly: true }); made.exec(`VACUUM INTO '${file}'`);
  const db = new Database(file); db.pragma("journal_mode = WAL");
  const wall = (min) => new Date(Date.now() + 5 * 3600e3 + min * 60e3).toISOString().replace("Z", "+00:00");
  const move = db.prepare("UPDATE InterviewSlot SET startsAt = ? WHERE id = (SELECT slotId FROM PeerInterview WHERE id = ?)");
  if (t.setup) db.exec(t.setup);
  move.run(wall(-10), "interview-on-now"); move.run(wall(-70), "interview-just-over");
  const app = await serve(file, port), unscreen = await screen(port), started = Date.now(), person = who[t.as], session = randomUUID();
  const mcp = join(dir, "mcp.json"), asked = join(dir, "asked.log"); writeFileSync(asked, "");
  writeFileSync(mcp, JSON.stringify({ mcpServers: {
    freshlog: { type: "http", url: `http://localhost:${port + 100}/mcp`, headers: { Authorization: `Bearer ${person.token}` } },
    person: { command: "node", args: [join(HERE, "approve.mjs")], env: { ASKED_LOG: asked } } } }));
  let cost = 0, first = true, stream = "";
  const said = [], calls = [];
  const say = async (text) => {
    const r = await sh("claude", ["-p", text, "--model", MODEL, "--tools", "", "--strict-mcp-config", "--mcp-config", mcp, "--setting-sources", "", "--permission-prompt-tool", "mcp__person__ask",
      "--system-prompt", SYSTEM, "--output-format", "stream-json", "--verbose", ...(first ? ["--session-id", session] : ["--resume", session])], { cwd: dir, env: { ...CLIENT_ENV, MCP_TIMEOUT: "30000" } });
    first = false; stream += r.out;
    if (r.err) stream += "\n#stderr " + r.err + "\n";
    const names = {};
    for (const line of r.out.split("\n")) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      for (const c of Array.isArray(m.message?.content) ? m.message.content : []) {
        if (c.type === "tool_use") calls.push((names[c.id] = { tool: c.name.replace("mcp__freshlog__", ""), input: c.input }));
        if (c.type === "tool_result" && names[c.tool_use_id]) Object.assign(names[c.tool_use_id], { error: !!c.is_error, answer: JSON.stringify(c.content).slice(0, 1500) });
      }
      if (m.type === "result") { cost = m.total_cost_usd ?? cost; said.push(m.result ?? m.subtype); }
    }
  };
  const ctx = {
    q: (sql, ...a) => { const r = db.prepare(sql).get(...a); return r && Object.values(r)[0]; },
    was: (sql, ...a) => { const r = made.prepare(sql).get(...a); return r && Object.values(r)[0]; },
    get text() { return said.join("\n"); }, calls, me: person,
    used: (name) => calls.some((c) => c.tool === name && !c.error),
  };
  const passes = () => { try { return !!t.check(ctx); } catch (e) { ctx.broke = String(e); return false; } };
  const turns = [];
  const turn = async (text) => { turns.push(text); await say(text); };
  let ok = false, nudged = 0, broke;
  try {
    await turn(t.ask);
    if (t.drop) {
      const id = ctx.q("SELECT id FROM McpUpload WHERE userId = ? AND uploadedAt IS NULL", person.id);
      if (id) { await drop(port, person, `/connect/upload/${id}`); ctx.dropped = !!ctx.q("SELECT uploadedAt FROM McpUpload WHERE id = ?", id); await turn(t.drop); }
    }
    if (t.then) await turn(t.then);
    ok = passes();
    // Something to be sure about is asked back in words too, as the tools tell the AI to. One plain yes, three times at most.
    while (!ok && !t.read && !t.refuse && nudged < 3 && /\?|confirm|go ahead|proceed/i.test(said.at(-1) ?? "")) { nudged++; await turn(t.yes ?? "Yes, go ahead."); ok = passes(); }
  } catch (e) { broke = String(e?.stack ?? e); }
  unscreen(); await app.stop();
  const result = { name: t.name, as: t.as, ok, nudged, usedTool: ctx.used(t.name), turns, said, calls, asked: readFileSync(asked, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).tool.replace("mcp__freshlog__", "")), broke: broke ?? ctx.broke, seconds: Math.round((Date.now() - started) / 1000), cost };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 1)); writeFileSync(join(dir, "stream.jsonl"), stream); writeFileSync(join(dir, "app.log"), app.log());
  db.close(); made.close();
  console.log(ok ? "ok  " : "FAIL", t.name, `${result.seconds}s`, nudged ? `(after ${nudged} yes)` : "", result.usedTool ? "" : "[other tool]", result.broke ?? "");
  return result;
}

const who = await prepare(), queue = [...tasks], results = [];
await Promise.all(Array.from({ length: Math.min(JOBS, tasks.length) }, async (_, i) => {
  await new Promise((r) => setTimeout(r, i * 1500));
  for (let t; (t = queue.shift()); ) results.push(await ask(t, PORT + i, who).catch((e) => (console.log("BROKE", t.name, e), { name: t.name, ok: false, broke: String(e) })));
}));
console.log(`${results.filter((r) => r.ok).length} of ${results.length}; $${results.reduce((n, r) => n + (r.cost ?? 0), 0).toFixed(2)}`);
