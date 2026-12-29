const TOKEN_KEY = "pocketadvance.token";
const PLAYER_KEY = "pocketadvance.player";

export class BackendClient {
  constructor(settingsStore) {
    this.settingsStore = settingsStore;
    this.base = "";
    this.online = false;
    // Per-tab identity: lets two tabs on one device act as host and guest.
    this.storage = (() => {
      try {
        sessionStorage.setItem("pocketadvance.probe", "1");
        sessionStorage.removeItem("pocketadvance.probe");
        return sessionStorage;
      } catch {
        return localStorage;
      }
    })();
    this.token = this.storage.getItem(TOKEN_KEY) || "";
    try {
      this.player = JSON.parse(this.storage.getItem(PLAYER_KEY) || "null");
    } catch {
      this.player = null;
    }
    this.ws = null;
    this.wsRoom = "";
    this.wsReady = false;
    this.handlers = { room: new Set(), started: new Set(), closed: new Set(), status: new Set(), error: new Set() };
    this.pingTimer = null;
    this.rttMs = null;
    this.probed = false;
    this.connecting = null;
  }

  on(event, fn) {
    this.handlers[event]?.add(fn);
    return () => this.handlers[event]?.delete(fn);
  }

  emit(event, payload) {
    for (const fn of this.handlers[event] || []) {
      try { fn(payload); } catch (err) { console.warn(`[backend] handler ${event} failed`, err); }
    }
  }

  setStatus(status, detail = "") {
    this.emit("status", { status, detail, base: this.base, online: this.online });
  }

  candidateBase() {
    const configured = this.settingsStore?.data?.network?.apiBase || "";
    if (configured) return configured.replace(/\/+$/, "");
    if (location.protocol === "http:" || location.protocol === "https:") return location.origin;
    return "";
  }

  async probe(force = false) {
    if (this.probed && !force) return this.online;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const base = this.candidateBase();
      if (!base) {
        this.online = false;
        this.base = "";
        this.setStatus("offline", "No backend URL configured");
        return false;
      }
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2500);
        const res = await fetch(`${base}/api/health`, { signal: ctrl.signal, cache: "no-store" });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data?.ok) throw new Error("Unexpected health response");
        this.base = base;
        this.online = true;
        this.probed = true;
        this.setStatus("online", `${data.service || "backend"} v${data.version || "?"}`);
        return true;
      } catch (err) {
        this.base = "";
        this.online = false;
        this.probed = true;
        this.setStatus("offline", err.message || "Backend unreachable");
        return false;
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  async request(path, { method = "GET", body, auth = true } = {}) {
    if (!this.online) throw new Error("Multiplayer backend is offline");
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(auth && this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  async ensureSession(name) {
    const ok = await this.probe(true);
    if (!ok) throw new Error("Backend offline — you can still play with a room code");
    const body = { name: name || this.settingsStore?.data?.profile?.name || "Player" };
    if (this.token) body.token = this.token;
    if (this.settingsStore?.data?.profile?.color) body.color = this.settingsStore.data.profile.color;
    const data = await this.request("/api/auth/guest", { method: "POST", body, auth: false });
    this.token = data.token;
    this.player = data.player;
    this.storage.setItem(TOKEN_KEY, this.token);
    this.storage.setItem(PLAYER_KEY, JSON.stringify(this.player));
    return this.player;
  }

  async refreshProfile() {
    if (!this.online || !this.token) return null;
    const data = await this.request("/api/profile");
    if (data.player) {
      this.player = data.player;
      this.storage.setItem(PLAYER_KEY, JSON.stringify(data.player));
    }
    return data;
  }

  async createRoom({ isPublic = true, password = "", mode = "coop", core = "gba", title = "", code = "" }) {
    const data = await this.request("/api/rooms", {
      method: "POST",
      body: { isPublic, password, mode, core, title, code },
    });
    return data.room;
  }

  async joinRoom(code, password = "") {
    const data = await this.request(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body: { password },
    });
    return data.room;
  }

  async fetchPublicRooms() {
    const data = await this.request("/api/rooms/public", { auth: false });
    return data.rooms || [];
  }

  async setReady(code, ready) {
    return this.request(`/api/rooms/${encodeURIComponent(code)}/ready`, { method: "POST", body: { ready } });
  }

  async updateRoomMeta(code, meta) {
    return this.request(`/api/rooms/${encodeURIComponent(code)}/meta`, { method: "POST", body: meta });
  }

  async startMatch(code) {
    return this.request(`/api/rooms/${encodeURIComponent(code)}/start`, { method: "POST", body: {} });
  }

  async leaveRoom(code) {
    return this.request(`/api/rooms/${encodeURIComponent(code)}/leave`, { method: "POST", body: {} });
  }

  async closeRoom(code) {
    return this.request(`/api/rooms/${encodeURIComponent(code)}`, { method: "DELETE" });
  }

  async getRoom(code) {
    return this.request(`/api/rooms/${encodeURIComponent(code)}`, { auth: false });
  }

  async getHistory() {
    if (!this.online || !this.token) return [];
    const data = await this.request("/api/history");
    return data.history || [];
  }

  wsUrl() {
    const base = this.base || this.candidateBase();
    if (!base) return "";
    return `${base.replace(/^http/i, "ws")}/ws?token=${encodeURIComponent(this.token)}`;
  }

  // Opens a single shared lobby socket. Callbacks receive room events for subscribed rooms.
  connectSocket() {
    if (!this.token || !this.online) return Promise.reject(new Error("Backend session unavailable"));
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl());
      this.ws = ws;
      ws.onopen = () => {
        settled = true;
        this.wsReady = true;
        this.startPing();
        this.setStatus("online", "Lobby socket connected");
        if (this.wsRoom) ws.send(JSON.stringify({ type: "room.subscribe", code: this.wsRoom }));
        resolve();
      };
      ws.onmessage = (evt) => {
        let msg;
        try { msg = JSON.parse(evt.data); } catch { return; }
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "room.state") this.emit("room", msg.room);
        else if (msg.type === "room.started") this.emit("started", msg);
        else if (msg.type === "room.closed") {
          this.emit("closed", msg);
          if (this.wsRoom === msg.code) this.wsRoom = "";
        } else if (msg.type === "pong") {
          if (msg.ts) this.rttMs = Math.max(1, Date.now() - msg.ts);
        } else if (msg.type === "error") {
          this.emit("error", msg.error || "Lobby error");
        }
      };
      ws.onclose = () => {
        this.wsReady = false;
        this.stopPing();
        if (this.ws === ws) this.ws = null;
        if (!settled) reject(new Error("Could not open lobby socket"));
        else this.setStatus("online", "Lobby socket closed");
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error("Lobby socket error"));
        }
      };
    });
  }

  subscribeRoom(code) {
    this.wsRoom = code || "";
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.wsRoom) {
      this.ws.send(JSON.stringify({ type: "room.subscribe", code: this.wsRoom }));
    }
  }

  sendReady(code, ready) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "room.ready", code, ready }));
    }
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      }
    }, 3000);
  }

  stopPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  disconnect() {
    this.stopPing();
    this.wsRoom = "";
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.wsReady = false;
  }
}
