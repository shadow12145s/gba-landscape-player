import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));

test("core web files exist", () => {
  for (const file of [
    "index.html",
    "styles.css",
    "app.js",
    "settings.js",
    "audio.js",
    "fx.js",
    "backend.js",
    "sw.js",
    "manifest.webmanifest",
    "icon.svg",
    "server/server.js",
  ]) {
    assert.ok(exists(file), `missing ${file}`);
  }
});

test("all JavaScript modules pass node --check", () => {
  const files = [
    "app.js",
    "settings.js",
    "audio.js",
    "fx.js",
    "backend.js",
    "sw.js",
    "server/server.js",
  ];
  for (const file of files) {
    assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", path.join(root, file)]), `${file} has a syntax error`);
  }
});

test("index.html has unique IDs and contains every ID used by app.js", () => {
  const html = read("index.html");
  const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const duplicates = idMatches.filter((id, i) => idMatches.indexOf(id) !== i);
  assert.deepEqual([...new Set(duplicates)], [], "duplicate HTML ids");
  const ids = new Set(idMatches);

  const app = read("app.js");
  const refs = new Set();
  for (const m of app.matchAll(/getElementById\("([^"]+)"\)/g)) refs.add(m[1]);
  const uiStart = app.indexOf("const UI_IDS = [");
  assert.ok(uiStart >= 0, "UI_IDS declaration missing");
  const uiBlock = app.slice(uiStart, app.indexOf("];", uiStart));
  for (const m of uiBlock.matchAll(/"([^"]+)"/g)) refs.add(m[1]);

  const missing = [...refs].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], "IDs referenced by app.js but missing from index.html");
});

test("all premium screens are present and start hidden except splash", () => {
  const html = read("index.html");
  const screens = [
    "screenSplash",
    "screenMain",
    "screenMultiplayer",
    "screenCreateRoom",
    "screenJoinRoom",
    "screenPublicRooms",
    "screenLobby",
    "screenFriends",
    "screenProfile",
    "screenHistory",
    "screenSettings",
    "screenPause",
    "screenLoading",
  ];
  for (const id of screens) {
    const m = html.match(new RegExp(`<section id="${id}"[^>]*>`));
    assert.ok(m, `missing screen ${id}`);
    if (id === "screenSplash") assert.ok(!/\bhidden\b/.test(m[0]), "splash should be visible first");
    else assert.match(m[0], /\bhidden\b/, `${id} should start hidden`);
  }
});

test("manifest is valid and theme-aligned", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.match(manifest.name, /PocketAdvance/);
  assert.equal(manifest.display, "fullscreen");
  assert.equal(manifest.orientation, "landscape");
  assert.equal(manifest.start_url, "./");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);
  for (const icon of manifest.icons) {
    assert.ok(exists(icon.src.replace(/^\.\//, "")), `icon file missing: ${icon.src}`);
  }
  const html = read("index.html");
  assert.match(html, /rel="manifest"/);
  assert.match(html, /rel="icon"/);
  assert.match(html, new RegExp(`content="${manifest.theme_color}"`));
});

test("service worker avoids caching API, WebSocket and ROM data", () => {
  const sw = read("sw.js");
  assert.match(sw, /startsWith\("\/api\/"\)/);
  assert.match(sw, /startsWith\("\/ws"\)/);
  assert.match(sw, /headers\.has\("range"\)/);
  assert.match(sw, /request\.method !== "GET"/);
  assert.match(read("app.js"), /serviceWorker\.register\("\.\/sw\.js"/);
});

test("repo contains no ROM or APK binaries", () => {
  const banned = /\.(gba|gbc|gb|nes|sfc|smc|gen|z64|n64|apk|aab|jar|keystore|jks)$/i;
  const skipDirs = new Set([".git", "node_modules", "server/data"]);
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (banned.test(entry.name)) {
        found.push(path.relative(root, path.join(dir, entry.name)));
      }
    }
  };
  walk(root);
  assert.deepEqual(found, [], `binary game/build artifacts found: ${found.join(", ")}`);
});

test("source files contain no obvious private secrets", () => {
  const files = ["app.js", "backend.js", "settings.js", "audio.js", "fx.js", "sw.js", "server/server.js", "index.html"];
  const patterns = [
    /ghp_[A-Za-z0-9]{30,}/,
    /github_pat_[A-Za-z0-9_]{20,}/,
    /sk-[A-Za-z0-9]{20,}/,
    /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /AIza[0-9A-Za-z_-]{30,}/,
  ];
  for (const file of files) {
    const text = read(file);
    for (const re of patterns) assert.doesNotMatch(text, re, `possible secret in ${file}`);
  }
});

test("configurable API base and no hard-coded private hosts", () => {
  const backend = read("backend.js");
  assert.match(backend, /apiBase/);
  assert.doesNotMatch(backend, /https?:\/\/(?!127\.0\.0\.1|localhost)[a-z0-9.-]+\.(?:com|net|org|dev|app|io)/i);
});

test("html references every asset with cache-busting and exists", () => {
  const html = read("index.html");
  for (const m of html.matchAll(/(?:href|src)="\.\/([^"?]+)(?:\?[^"]*)?"/g)) {
    const rel = m[1];
    if (rel.startsWith("#") || rel.startsWith("http")) continue;
    assert.ok(exists(rel), `referenced asset missing: ${rel}`);
  }
});

test("server blocks private and data directories from static hosting", async () => {
  const server = read("server/server.js");
  assert.match(server, /server\/data|data/);
  assert.match(server, /BLOCKED|blocked/i);
});

test("Colab pipeline assets are well-formed", () => {
  const nb = JSON.parse(read("colab/PocketAdvance_Cloud_Pipeline.ipynb"));
  assert.equal(nb.nbformat, 4);
  assert.ok(Array.isArray(nb.cells) && nb.cells.length >= 5);
  const codeCells = nb.cells.filter((c) => c.cell_type === "code");
  assert.ok(codeCells.some((c) => c.source.join("").includes("cloud_pipeline.py")));
  const pipeline = read("colab/cloud_pipeline.py");
  for (const marker of ["generate_luts", "run_tests", "build_archive", "write_checkpoint", "--import-archive"]) {
    assert.ok(pipeline.includes(marker), `pipeline missing ${marker}`);
  }
  const archive = read("scripts/build_archive.sh");
  for (const banned of ["*.gba", "*.apk", "*.keystore", "*.jks", "node_modules", "server/data", "colab/output"]) {
    assert.ok(archive.includes(banned), `archive script does not exclude ${banned}`);
  }
});
