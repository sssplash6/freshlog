// Builds the Safari copy of the call logger from `extension/`, the one source
// both browsers share, into `safari/extension/` (ignored by git), which the
// Xcode project in this folder packages. Run it before every Xcode build:
//
//   node safari/build.mjs
//
// The two behave the same; Safari only needs three things done another way:
//
// 1. Its service worker cannot be an ES module, so `background.js` and the two
//    files it imports are joined into one plain script.
// 2. Its manifest takes no `world: "MAIN"` content scripts, but its
//    `scripting.registerContentScripts` does (Safari 16.4+). So the manifest
//    entry for `rtc-probe.js` becomes a registration the background script
//    makes when it starts, with the same page, timing and world.
// 3. It has no notifications for extensions. `background.js` asks "Log it?" in
//    a small window of its own there (`ask.html`), so the permission is dropped.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "extension");
const out = path.join(import.meta.dirname, "extension");

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, {
  recursive: true,
  filter: (file) => !/README\.md$/.test(file),
});

// 1. One plain background script.
const plain = (file) =>
  fs
    .readFileSync(path.join(src, file), "utf8")
    .replace(/^import .* from ".*";\n/gm, "")
    .replace(/^export /gm, "");
for (const file of ["settings.js", "tracker.js", "background.js"]) {
  if (/^\s*import\s*\(|^export (default|\{)/m.test(fs.readFileSync(path.join(src, file), "utf8"))) {
    throw new Error(`${file}: only "export function/const" and static imports can be joined`);
  }
}
fs.writeFileSync(
  path.join(out, "background.js"),
  `// Built by safari/build.mjs from settings.js, tracker.js and background.js. Do not edit.\n(() => {\n${[
    "settings.js",
    "tracker.js",
    "background.js",
  ]
    .map(plain)
    .join("\n")}\n})();\n`,
);

// 2 and 3. The manifest, and the main-world scripts it can no longer declare.
const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8"));
delete manifest.background.type;
const mainWorld = manifest.content_scripts.filter((c) => c.world === "MAIN");
manifest.content_scripts = manifest.content_scripts.filter((c) => c.world !== "MAIN");
manifest.permissions = manifest.permissions.filter((p) => p !== "notifications");
if (mainWorld.length > 0) {
  manifest.permissions.push("scripting");
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), ...mainWorld.flatMap((c) => c.matches)])];
  const scripts = mainWorld.map((c, i) => ({
    id: `main-world-${i}`,
    matches: c.matches,
    js: c.js,
    runAt: c.run_at ?? "document_idle",
    world: "MAIN",
  }));
  fs.appendFileSync(
    path.join(out, "background.js"),
    `
// Built by safari/build.mjs: the manifest's world: "MAIN" content scripts,
// registered here because Safari's manifest cannot declare them.
(async () => {
  const scripts = ${JSON.stringify(scripts)};
  try {
    const have = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
    const missing = scripts.filter((s) => !have.has(s.id));
    if (missing.length > 0) await chrome.scripting.registerContentScripts(missing);
  } catch (error) {
    console.error("Freshlog call logger: could not register", error);
  }
})();
`,
  );
}
fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`Built ${path.relative(root, out)} (version ${manifest.version})`);
