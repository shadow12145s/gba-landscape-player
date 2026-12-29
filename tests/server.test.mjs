import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createApp } from "../server/server.js";

let app;
let base;
let dataDir;

async function api(pathname, { method = "GET", token, body } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function guest(name) {
  const { json } = await api("/api/auth/guest", { method: "POST", body: { name } });
  return json;
}

function openWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws?token=${token}`);
    const inbox = [];
    ws.on("message", (raw) => inbox.push(JSON.parse(raw.toString())));
    ws.on("open", () => resolve({ ws, inbox }));
    ws.on("error", reject);
  });
}

async function waitFor(inbox, predicate, timeout = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const hit = inbox.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for WS message");
}

before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pa-test-"));
  app = createApp({ dataDir });
  const addr = await app.start(0, "127.0.0.1");
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await app.stop();
  await fs.rm(dataDir, { recursive: true, force: true });
});

test("health endpoint reports ok", async () => {
  const { status, json } = await api("/api/health");
  assert.equal(status, 200);
  assert.equal(json.ok, true);
});

test("guest auth creates stable session", async () => {
  const a = await guest("  Alice<script>  ");
  assert.match(a.token, /^[a-f0-9]{48}$/);
  assert.equal(a.player.name, "Alice<script>");
  const again = await api("/api/auth/guest", { method: "POST", body: { token: a.token, name: "Alice" } });
  assert.equal(again.json.token, a.token);
  assert.equal(again.json.player.name, "Alice");
  const profile = await api("/api/profile", { token: a.token });
  assert.equal(profile.status, 200);
  assert.equal(profile.json.player.id, a.player.id);
});

test("unauthenticated and invalid actions are rejected", async () => {
  assert.equal((await api("/api/rooms", { method: "POST", body: {} })).status, 401);
  assert.equal((await api("/api/history")).status, 401);
  assert.equal((await api("/api/rooms/ZZZZ/join", { method: "POST", body: {} })).status, 404);
  const solo = await guest("Solo");
  const badReady = await api("/api/rooms/ZZZZ/ready", { method: "POST", token: solo.token, body: { ready: true } });
  assert.equal(badReady.status, 404);
});

test("private room password gate + full lobby flow + history", async () => {
  const host = await guest("Host");
  const guestA = await guest("Guest");
  const outsider = await guest("Outsider");

  const created = await api("/api/rooms", {
    method: "POST",
    token: host.token,
    body: { isPublic: false, password: "s3cret", mode: "turn", core: "gba", title: "Test Game" },
  });
  assert.equal(created.status, 201);
  const code = created.json.room.code;
  assert.match(code, /^[A-Z0-9]{4}$/);
  assert.equal(created.json.room.hasPassword, true);
  assert.equal(created.json.room.password, undefined);

  const listed = await api("/api/rooms/public");
  assert.equal(listed.json.rooms.some((r) => r.code === code), false);

  const wrong = await api(`/api/rooms/${code}/join`, { method: "POST", token: guestA.token, body: { password: "nope" } });
  assert.equal(wrong.status, 403);

  const hostJoin = await api(`/api/rooms/${code}/join`, { method: "POST", token: host.token, body: { password: "s3cret" } });
  assert.equal(hostJoin.status, 400);

  const joined = await api(`/api/rooms/${code}/join`, { method: "POST", token: guestA.token, body: { password: "s3cret" } });
  assert.equal(joined.status, 200);
  assert.equal(joined.json.room.guest.name, "Guest");

  const full = await api(`/api/rooms/${code}/join`, { method: "POST", token: outsider.token, body: { password: "s3cret" } });
  assert.equal(full.status, 409);

  const hostWs = await openWs(host.token);
  const guestWs = await openWs(guestA.token);
  hostWs.ws.send(JSON.stringify({ type: "room.subscribe", code }));
  guestWs.ws.send(JSON.stringify({ type: "room.subscribe", code }));
  await waitFor(hostWs.inbox, (m) => m.type === "room.state" && m.room.guest?.name === "Guest");
  await waitFor(guestWs.inbox, (m) => m.type === "room.state");

  // Non-host cannot start; guest must be ready first
  guestWs.ws.send(JSON.stringify({ type: "room.start", code }));
  await waitFor(guestWs.inbox, (m) => m.type === "error" && /host/i.test(m.error));
  hostWs.ws.send(JSON.stringify({ type: "room.start", code }));
  await waitFor(hostWs.inbox, (m) => m.type === "error" && /ready/i.test(m.error));

  guestWs.ws.send(JSON.stringify({ type: "room.ready", code, ready: true }));
  await waitFor(hostWs.inbox, (m) => m.type === "room.state" && m.room.guest?.ready === true);

  // Host starts over REST; both WS clients get room.started
  const started = await api(`/api/rooms/${code}/start`, { method: "POST", token: host.token, body: {} });
  assert.equal(started.status, 200);
  assert.equal(started.json.room.status, "playing");
  assert.ok(started.json.matchId >= 1);
  await waitFor(hostWs.inbox, (m) => m.type === "room.started" && m.code === code);
  await waitFor(guestWs.inbox, (m) => m.type === "room.started" && m.code === code);

  const guestHistory = await api("/api/history", { token: guestA.token });
  assert.equal(guestHistory.json.history.length, 1);
  assert.equal(guestHistory.json.history[0].title, "Test Game");
  assert.deepEqual(guestHistory.json.history[0].players, ["Host", "Guest"]);

  hostWs.ws.send(JSON.stringify({ type: "ping", ts: 12345 }));
  const pong = await waitFor(hostWs.inbox, (m) => m.type === "pong" && m.ts === 12345);
  assert.equal(pong.ts, 12345);

  hostWs.ws.close();
  guestWs.ws.close();
});

test("public room listing and guest leave clears slot", async () => {
  const host = await guest("PubHost");
  const joiner = await guest("Joiner");
  const created = await api("/api/rooms", {
    method: "POST",
    token: host.token,
    body: { isPublic: true, mode: "dual", core: "snes", title: "Public Game" },
  });
  const code = created.json.room.code;
  const listed = await api("/api/rooms/public");
  assert.ok(listed.json.rooms.some((r) => r.code === code && r.host.name === "PubHost" && !r.hasPassword));

  const joined = await api(`/api/rooms/${code}/join`, { method: "POST", token: joiner.token, body: {} });
  assert.equal(joined.status, 200);

  const left = await api(`/api/rooms/${code}/leave`, { method: "POST", token: joiner.token, body: {} });
  assert.equal(left.status, 200);
  const state = await api(`/api/rooms/${code}`);
  assert.equal(state.json.room.guest, null);

  // Host closing removes room
  const del = await api(`/api/rooms/${code}`, { method: "DELETE", token: host.token });
  assert.equal(del.status, 200);
  assert.equal((await api(`/api/rooms/${code}`)).status, 404);
});

test("websocket rejects unknown tokens and malformed payloads", async () => {
  await assert.rejects(() => openWs("not-a-real-token"));
  const p = await guest("WsUser");
  const { ws, inbox } = await openWs(p.token);
  ws.send("not json");
  await waitFor(inbox, (m) => m.type === "error" && /Invalid message/.test(m.error));
  ws.send(JSON.stringify({ type: "nope" }));
  await waitFor(inbox, (m) => m.type === "error" && /Unknown message/.test(m.error));
  ws.close();
});

test("room creation validates mode and clamps title length", async () => {
  const p = await guest("Validator");
  const created = await api("/api/rooms", {
    method: "POST",
    token: p.token,
    body: { mode: "hacked", title: "X".repeat(200), isPublic: false },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.room.mode, "coop");
  assert.equal(created.json.room.title.length, 60);
});
