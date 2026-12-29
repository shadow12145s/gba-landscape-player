import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const MAX_BODY = 16 * 1024;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const COLORS = ["#e07a5f", "#e9c46a", "#81b29a", "#7c9cff", "#c77dff", "#f28482"];
const ROOM_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_JOIN_FAILURES = 8;
const JOIN_WINDOW_MS = 60 * 1000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".ipynb": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function safeName(raw, fallback = "Player") {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 20);
  return cleaned || fallback;
}

function isColor(value) {
  return typeof value === "string" && COLORS.includes(value);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password ?? ""), salt, 32).toString("hex");
}

function verifyPassword(password, salt, expectedHex) {
  try {
    const actual = Buffer.from(hashPassword(password, salt), "hex");
    const expected = Buffer.from(expectedHex, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function makeCode() {
  const bytes = crypto.randomBytes(4);
  let out = "";
  for (let i = 0; i < 4; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function makeId(bytes = 8) {
  return crypto.randomBytes(bytes).toString("hex");
}

function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          reject(Object.assign(new Error("Body must be a JSON object"), { status: 400 }));
          return;
        }
        resolve(value);
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "db.json");
    this.data = { players: {}, matches: [], nextMatchId: 1 };
    this.writeTimer = null;
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        this.data.players = parsed.players || {};
        this.data.matches = Array.isArray(parsed.matches) ? parsed.matches : [];
        this.data.nextMatchId = parsed.nextMatchId || this.data.matches.length + 1;
      }
    } catch (err) {
      if (err?.code !== "ENOENT") console.warn("[store] Could not read db, starting fresh:", err.message);
    }
    await fsp.mkdir(this.dataDir, { recursive: true });
  }

  scheduleSave() {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.save().catch((err) => console.warn("[store] save failed:", err.message));
    }, 250);
  }

  async save() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.data, null, 2));
    await fsp.rename(tmp, this.file);
  }

  touchPlayer(tokenHash, defaults = {}) {
    let player = this.data.players[tokenHash];
    if (!player) {
      player = {
        id: makeId(6),
        name: safeName(defaults.name),
        color: isColor(defaults.color) ? defaults.color : COLORS[Math.floor(Math.random() * COLORS.length)],
        createdAt: Date.now(),
        lastSeen: Date.now(),
        matches: 0,
      };
      this.data.players[tokenHash] = player;
    } else {
      if (defaults.name) player.name = safeName(defaults.name, player.name);
      if (isColor(defaults.color)) player.color = defaults.color;
      player.lastSeen = Date.now();
    }
    this.scheduleSave();
    return player;
  }

  getPlayer(token) {
    if (!token) return null;
    return this.data.players[sha256(token)] || null;
  }

  recordMatch(room) {
    const id = this.data.nextMatchId++;
    const match = {
      id,
      roomCode: room.code,
      title: room.title || "Unknown Game",
      core: room.core || "gba",
      mode: room.mode || "coop",
      players: [room.host?.name, room.guest?.name].filter(Boolean),
      playerIds: [room.host?.playerId, room.guest?.playerId].filter(Boolean),
      startedAt: Date.now(),
    };
    this.data.matches.push(match);
    if (this.data.matches.length > 1000) this.data.matches.splice(0, this.data.matches.length - 1000);
    for (const pid of match.playerIds) {
      for (const p of Object.values(this.data.players)) {
        if (p.id === pid) p.matches = (p.matches || 0) + 1;
      }
    }
    this.scheduleSave();
    return match;
  }

  historyFor(playerId, limit = 20) {
    return this.data.matches
      .filter((m) => m.playerIds?.includes(playerId))
      .slice(-limit)
      .reverse();
  }
}

export function createApp(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, "data");
  const store = new Store(dataDir);
  const rooms = new Map();
  const roomClients = new Map(); // code -> Set<ws>
  const clientMeta = new WeakMap(); // ws -> { tokenHash, playerId, roomCode }
  const joinFailures = new Map(); // ip -> timestamps[]
  const startedAt = Date.now();
  const cpuSockets = new Map(); // code -> elapsed

  const authOf = (req) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    return { token, hash: token ? sha256(token) : "", player: store.getPlayer(token) };
  };

  const sanitizeRoom = (room) => ({
    code: room.code,
    host: { name: room.host.name, color: room.host.color, ready: room.host.ready, connected: room.host.connected },
    guest: room.guest
      ? { name: room.guest.name, color: room.guest.color, ready: room.guest.ready, connected: room.guest.connected }
      : null,
    isPublic: room.isPublic,
    hasPassword: !!room.passwordHash,
    mode: room.mode,
    core: room.core,
    title: room.title,
    status: room.status,
    createdAt: room.createdAt,
  });

  function broadcast(code) {
    const room = rooms.get(code);
    const clients = roomClients.get(code);
    if (!room || !clients) return;
    const payload = JSON.stringify({ type: "room.state", room: sanitizeRoom(room) });
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(payload);
    }
  }

  function closeRoom(code) {
    const room = rooms.get(code);
    if (!room) return;
    if (room.joinTimer) clearTimeout(room.joinTimer);
    broadcast(code);
    const clients = roomClients.get(code);
    if (clients) {
      for (const ws of clients) {
        const meta = clientMeta.get(ws);
        if (meta) meta.roomCode = null;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "room.closed", code }));
      }
      roomClients.delete(code);
    }
    rooms.delete(code);
  }

  function leaveRoomForPlayer(room, tokenHash) {
    if (room.host.tokenHash === tokenHash) {
      closeRoom(room.code);
      return;
    }
    if (room.guest?.tokenHash === tokenHash) {
      room.guest = null;
      if (room.status === "playing") room.status = "waiting";
      broadcast(room.code);
    }
  }

  function getOrCreateRoomForHost(player, tokenHash, body) {
    const isPublic = body.isPublic !== false;
    const password = typeof body.password === "string" ? body.password.slice(0, 32) : "";
    let requestedCode = typeof body.code === "string" ? body.code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) : "";
    let code = requestedCode.length === 4 ? requestedCode : makeCode();
    let guard = 0;
    while (rooms.has(code) && guard++ < 50) code = makeCode();
    if (rooms.has(code)) throw Object.assign(new Error("Room code collision, retry"), { status: 503 });
    const salt = password ? crypto.randomBytes(16).toString("hex") : "";
    const room = {
      code,
      host: {
        playerId: player.id,
        tokenHash,
        name: player.name,
        color: player.color,
        ready: true,
        connected: true,
      },
      guest: null,
      isPublic,
      passwordHash: password ? hashPassword(password, salt) : "",
      passwordSalt: salt,
      mode: ["dual", "coop", "turn"].includes(body.mode) ? body.mode : "coop",
      core: safeName(body.core || "gba", "gba").slice(0, 12),
      title: String(body.title || "Waiting for ROM…").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) || "Waiting for ROM…",
      status: "waiting",
      createdAt: Date.now(),
      lastSeen: Date.now(),
    };
    rooms.set(code, room);
    return room;
  }

  function cleanupRooms() {
    const now = Date.now();
    for (const room of [...rooms.values()]) {
      if (now - room.lastSeen > ROOM_TTL_MS) closeRoom(room.code);
    }
  }
  const cleanupTimer = setInterval(cleanupRooms, 60_000);
  cleanupTimer.unref?.();

  async function handleApi(req, res, url) {
    const pathname = url.pathname;
    const method = req.method || "GET";

    if (method === "GET" && pathname === "/api/health") {
      return json(res, 200, {
        ok: true,
        service: "pocketadvance-lobby",
        version: "2.0.0",
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        rooms: rooms.size,
        publicRooms: [...rooms.values()].filter((r) => r.isPublic && r.status === "waiting").length,
      });
    }

    if (method === "POST" && pathname === "/api/auth/guest") {
      const body = await readJson(req);
      const token = body.token && typeof body.token === "string" && body.token.length >= 16 && body.token.length <= 128
        ? body.token
        : crypto.randomBytes(24).toString("hex");
      const player = store.touchPlayer(sha256(token), { name: body.name, color: body.color });
      return json(res, 200, { token, player: { id: player.id, name: player.name, color: player.color, matches: player.matches || 0 } });
    }

    if (method === "GET" && pathname === "/api/profile") {
      const auth = authOf(req);
      if (!auth.player) return json(res, 401, { error: "Unknown session" });
      return json(res, 200, {
        player: { ...auth.player, matches: auth.player.matches || 0 },
        history: store.historyFor(auth.player.id),
      });
    }

    if (method === "GET" && pathname === "/api/rooms/public") {
      const list = [...rooms.values()]
        .filter((r) => r.isPublic && r.status === "waiting")
        .map(sanitizeRoom)
        .sort((a, b) => b.createdAt - a.createdAt);
      return json(res, 200, { rooms: list });
    }

    if (method === "POST" && pathname === "/api/rooms") {
      const auth = authOf(req);
      if (!auth.player) return json(res, 401, { error: "Create a player session first" });
      const body = await readJson(req);
      const room = getOrCreateRoomForHost(auth.player, auth.hash, body);
      return json(res, 201, { room: sanitizeRoom(room) });
    }

    const roomMatch = pathname.match(/^\/api\/rooms\/([A-Z0-9]{4})(?:\/(join|ready|start|leave|meta))?$/);
    if (roomMatch) {
      const code = roomMatch[1];
      const action = roomMatch[2] || "";
      const room = rooms.get(code);
      if (!room) return json(res, 404, { error: "Room not found" });
      room.lastSeen = Date.now();

      if (method === "GET" && !action) {
        return json(res, 200, { room: sanitizeRoom(room) });
      }

      if (method === "POST" && action === "join") {
        const ip = req.socket.remoteAddress || "unknown";
        const now = Date.now();
        const recent = (joinFailures.get(ip) || []).filter((t) => now - t < JOIN_WINDOW_MS);
        if (recent.length >= MAX_JOIN_FAILURES) {
          joinFailures.set(ip, recent);
          return json(res, 429, { error: "Too many join attempts. Wait a minute." });
        }
        const body = await readJson(req);
        const auth = authOf(req);
        if (!auth.player) return json(res, 401, { error: "Create a player session first" });
        if (room.host.tokenHash === auth.hash) return json(res, 400, { error: "You are already hosting this room" });
        if (room.guest && room.guest.tokenHash !== auth.hash) return json(res, 409, { error: "Room is full" });
        if (room.status !== "waiting") return json(res, 409, { error: "Match already in progress" });
        if (room.passwordHash) {
          const ok = verifyPassword(body.password, room.passwordSalt, room.passwordHash);
          if (!ok) {
            recent.push(now);
            joinFailures.set(ip, recent);
            return json(res, 403, { error: "Incorrect room password" });
          }
        }
        room.guest = {
          playerId: auth.player.id,
          tokenHash: auth.hash,
          name: auth.player.name,
          color: auth.player.color,
          ready: false,
          connected: true,
        };
        room.host.ready = true;
        broadcast(code);
        return json(res, 200, { room: sanitizeRoom(room) });
      }

      if (method === "POST" && action === "ready") {
        const auth = authOf(req);
        if (!auth.player) return json(res, 401, { error: "Unknown session" });
        const body = await readJson(req);
        if (room.host.tokenHash === auth.hash) {
          room.host.ready = body.ready !== false;
        } else if (room.guest?.tokenHash === auth.hash) {
          room.guest.ready = body.ready === true;
        } else {
          return json(res, 403, { error: "Not a member of this room" });
        }
        broadcast(code);
        return json(res, 200, { room: sanitizeRoom(room) });
      }

      if (method === "POST" && action === "meta") {
        const auth = authOf(req);
        if (!auth.player) return json(res, 401, { error: "Unknown session" });
        if (room.host.tokenHash !== auth.hash) return json(res, 403, { error: "Only the host can update match info" });
        const body = await readJson(req);
        if (body.title) room.title = String(body.title).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) || room.title;
        if (body.core) room.core = safeName(body.core, room.core).slice(0, 12);
        if (["dual", "coop", "turn"].includes(body.mode)) room.mode = body.mode;
        broadcast(code);
        return json(res, 200, { room: sanitizeRoom(room) });
      }

      if (method === "POST" && action === "start") {
        const auth = authOf(req);
        if (!auth.player) return json(res, 401, { error: "Unknown session" });
        if (room.host.tokenHash !== auth.hash) return json(res, 403, { error: "Only the host can start the match" });
        if (room.status !== "waiting") return json(res, 409, { error: "Match already started" });
        if (!room.guest) return json(res, 409, { error: "Wait for a second player to join" });
        if (!room.guest.ready) return json(res, 409, { error: "Guest must be ready first" });
        room.status = "playing";
        room.startedAt = Date.now();
        const match = store.recordMatch(room);
        broadcast(code);
        const clients = roomClients.get(code);
        if (clients) {
          const payload = JSON.stringify({ type: "room.started", code, matchId: match.id });
          for (const ws of clients) if (ws.readyState === 1) ws.send(payload);
        }
        return json(res, 200, { room: sanitizeRoom(room), matchId: match.id });
      }

      if (method === "POST" && action === "leave") {
        const auth = authOf(req);
        if (!auth.player) return json(res, 401, { error: "Unknown session" });
        if (room.host.tokenHash !== auth.hash && room.guest?.tokenHash !== auth.hash) {
          return json(res, 403, { error: "Not a member of this room" });
        }
        leaveRoomForPlayer(room, auth.hash);
        return json(res, 200, { ok: true });
      }

      if (method === "DELETE" && !action) {
        const auth = authOf(req);
        if (!auth.player) return json(res, 401, { error: "Unknown session" });
        if (room.host.tokenHash !== auth.hash) return json(res, 403, { error: "Only the host can close the room" });
        closeRoom(code);
        return json(res, 200, { ok: true });
      }
    }

    const historyMatch = pathname.match(/^\/api\/history$/);
    if (method === "GET" && historyMatch) {
      const auth = authOf(req);
      if (!auth.player) return json(res, 401, { error: "Unknown session" });
      return json(res, 200, { history: store.historyFor(auth.player.id) });
    }

    return json(res, 404, { error: "Not found" });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", process.env.CORS_ORIGIN || "*");
    res.setHeader("access-control-allow-headers", "content-type, authorization");
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return json(res, 400, { error: "Bad request" });
    }
    try {
      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
        return;
      }
      // Static app hosting (handy for local / self-hosted deployments)
      if (options.serveStatic === false) return json(res, 404, { error: "Not found" });
      let rel = decodeURIComponent(url.pathname);
      if (rel === "/") rel = "/index.html";
      const filePath = path.normalize(path.join(ROOT, rel));
      if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
        return json(res, 403, { error: "Forbidden" });
      }
      const blocked = /(^|[/\\])(\.git|server[/\\]data|node_modules|backups)([/\\]|$)/.test(rel);
      if (blocked) return json(res, 403, { error: "Forbidden" });
      const stat = await fsp.stat(filePath).catch(() => null);
      if (!stat || !stat.isFile()) return json(res, 404, { error: "Not found" });
      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        "content-type": MIME[ext] || "application/octet-stream",
        "content-length": stat.size,
        "cache-control": ext === ".html" || ext === ".js" || ext === ".css" ? "no-cache" : "public, max-age=3600",
      };
      res.writeHead(200, headers);
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      const status = err?.status || 500;
      if (status >= 500) console.error("[server]", err);
      if (!res.headersSent) json(res, status, { error: err?.message || "Server error" });
      else res.end();
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });
  server.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const token = url.searchParams.get("token") || "";
    const player = store.getPlayer(token);
    if (!player) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, { tokenHash: sha256(token), playerId: player.id, playerName: player.name });
    });
  });

  wss.on("connection", (ws, req, identity) => {
    const meta = { tokenHash: identity.tokenHash, playerId: identity.playerId, roomCode: null, alive: true };
    clientMeta.set(ws, meta);

    const send = (obj) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(obj));
    };

    const attachToRoom = (code) => {
      const room = rooms.get(code);
      if (!room) {
        send({ type: "error", error: "Room not found" });
        return;
      }
      const isMember = room.host.tokenHash === meta.tokenHash || room.guest?.tokenHash === meta.tokenHash;
      if (!isMember) {
        send({ type: "error", error: "Not a member of this room" });
        return;
      }
      if (meta.roomCode && meta.roomCode !== code) {
        const oldClients = roomClients.get(meta.roomCode);
        oldClients?.delete(ws);
      }
      meta.roomCode = code;
      if (!roomClients.has(code)) roomClients.set(code, new Set());
      roomClients.get(code).add(ws);
      if (room.host.tokenHash === meta.tokenHash) room.host.connected = true;
      if (room.guest?.tokenHash === meta.tokenHash) room.guest.connected = true;
      room.lastSeen = Date.now();
      send({ type: "room.state", room: sanitizeRoom(room) });
      broadcast(code);
    };

    ws.on("pong", () => {
      meta.alive = true;
    });

    ws.on("message", (raw) => {
      meta.alive = true;
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        send({ type: "error", error: "Invalid message" });
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ping") {
        send({ type: "pong", ts: msg.ts ?? Date.now() });
        return;
      }
      if (msg.type === "room.subscribe") {
        const code = String(msg.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
        attachToRoom(code);
        return;
      }
      if (msg.type === "room.ready") {
        const room = rooms.get(String(msg.code || "").toUpperCase());
        if (!room) return send({ type: "error", error: "Room not found" });
        if (room.host.tokenHash === meta.tokenHash) room.host.ready = msg.ready !== false;
        else if (room.guest?.tokenHash === meta.tokenHash) room.guest.ready = msg.ready === true;
        else return send({ type: "error", error: "Not a room member" });
        broadcast(room.code);
        return;
      }
      if (msg.type === "room.start") {
        const room = rooms.get(String(msg.code || "").toUpperCase());
        if (!room) return send({ type: "error", error: "Room not found" });
        if (room.host.tokenHash !== meta.tokenHash) return send({ type: "error", error: "Only the host can start" });
        if (!room.guest) return send({ type: "error", error: "Waiting for a second player" });
        if (!room.guest.ready) return send({ type: "error", error: "Guest is not ready" });
        if (room.status !== "waiting") return send({ type: "error", error: "Already started" });
        room.status = "playing";
        room.startedAt = Date.now();
        const match = store.recordMatch(room);
        broadcast(room.code);
        const clients = roomClients.get(room.code);
        if (clients) {
          const payload = JSON.stringify({ type: "room.started", code: room.code, matchId: match.id });
          for (const c of clients) if (c.readyState === 1) c.send(payload);
        }
        return;
      }
      if (msg.type === "room.leave") {
        const room = rooms.get(String(msg.code || "").toUpperCase());
        if (!room) return;
        leaveRoomForPlayer(room, meta.tokenHash);
        if (meta.roomCode) {
          roomClients.get(meta.roomCode)?.delete(ws);
          meta.roomCode = null;
        }
        return;
      }
      send({ type: "error", error: "Unknown message type" });
    });

    ws.on("close", () => {
      if (meta.roomCode) {
        const set = roomClients.get(meta.roomCode);
        set?.delete(ws);
        const room = rooms.get(meta.roomCode);
        if (room) {
          if (room.host.tokenHash === meta.tokenHash) room.host.connected = false;
          if (room.guest?.tokenHash === meta.tokenHash) room.guest.connected = false;
          broadcast(room.code);
        }
        meta.roomCode = null;
      }
    });

    ws.isAlive = true;
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const meta = clientMeta.get(ws);
      if (meta && !meta.alive) {
        ws.terminate();
        continue;
      }
      meta.alive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 30_000);
  heartbeat.unref?.();

  return {
    server,
    wss,
    store,
    rooms,
    async start(port = 0, host = "127.0.0.1") {
      await store.load();
      await new Promise((resolve) => server.listen(port, host, resolve));
      return server.address();
    },
    async stop() {
      clearInterval(heartbeat);
      clearInterval(cleanupTimer);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
      if (store.writeTimer) clearTimeout(store.writeTimer);
      await store.save().catch(() => {});
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "0.0.0.0";
  const app = createApp();
  app.start(port, host).then((addr) => {
    console.log(`PocketAdvance server listening on http://${addr.address}:${addr.port}`);
  });
}
