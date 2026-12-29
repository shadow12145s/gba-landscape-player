import { settingsStore, GRAPHICS_PRESETS, COLOR_CHOICES } from "./settings.js";
import { uiAudio } from "./audio.js";
import { createFxOverlay } from "./fx.js";
import { BackendClient } from "./backend.js";

// EmulatorJS cores render to WebGL canvases with preserveDrawingBuffer=false by default,
// which makes the frame buffer unreadable for post-FX shaders and canvas streams between
// animation frames. Force-preserve the buffer for emulator WebGL contexts.
(function forcePreservedDrawingBuffer() {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function getContextPatched(type, attrs) {
    if (type === "webgl" || type === "experimental-webgl" || type === "webgl2") {
      attrs = { ...(attrs || {}), preserveDrawingBuffer: true };
    }
    return origGetContext.call(this, type, attrs);
  };
})();

const EJS_DATA_PATH = "https://cdn.emulatorjs.org/stable/data/";
const PEERJS_CDN = "https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js";
const PEER_PREFIX = "pocketadv-";
const DB_NAME = "PocketAdvanceDB";
const DB_VERSION = 1;
const STORE_NAME = "roms";
const KEY_SAVED = "savedRom";
const KEY_PENDING = "pendingRom";

// Capture RetroArch/EmulatorJS WebAudio stream safely so P2 receives live audio over WebRTC
const audioTap = { ctx: null, dest: null, tapped: new WeakSet() };
(function installAudioTap() {
  const OrigAC = window.AudioContext || window.webkitAudioContext;
  if (!OrigAC || typeof AudioNode === "undefined") return;
  const origConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (...args) {
    const res = origConnect.apply(this, args);
    try {
      const target = args[0];
      if (target && target.context && target === target.context.destination) {
        if (!audioTap.ctx || audioTap.ctx !== target.context) {
          audioTap.ctx = target.context;
          audioTap.dest = target.context.createMediaStreamDestination();
        }
        if (!audioTap.tapped.has(this)) {
          audioTap.tapped.add(this);
          origConnect.call(this, audioTap.dest);
        }
      }
    } catch {
      // Never break native audio playback
    }
    return res;
  };
})();

const MODE_INFO = {
  dual: "Simultaneous separate P1 & P2 controllers (Port 1 & Port 2) — works on NES, SNES, Genesis & N64.",
  coop: "Both phones active simultaneously on Player 1 (OR-merged inputs) — works on GBA, GB, GBC & any game.",
  turn: "Pass-the-controller mode — one player controls Player 1 at a time.",
};

const DUAL_CAPABLE_CORES = new Set(["nes", "snes", "segaMD", "n64"]);
const FOUR_BTN_CORES = new Set(["snes", "n64"]);
const ASPECT_4_3_CORES = new Set(["nes", "snes", "segaMD", "n64"]);

const els = {
  rotateHint: document.getElementById("rotateHint"),
  btnRotateFullscreen: document.getElementById("btnRotateFullscreen"),
  btnForceLandscape: document.getElementById("btnForceLandscape"),
  btnDismissRotate: document.getElementById("btnDismissRotate"),
  romBadge: document.getElementById("romBadge"),
  netBadge: document.getElementById("netBadge"),
  romInput: document.getElementById("romInput"),
  coreSelect: document.getElementById("coreSelect"),
  btnOpenRom: document.getElementById("btnOpenRom"),
  btnChooseFile: document.getElementById("btnChooseFile"),
  btnResumeSaved: document.getElementById("btnResumeSaved"),
  btnOpenOnlineLauncher: document.getElementById("btnOpenOnlineLauncher"),
  btnForgetRom: document.getElementById("btnForgetRom"),
  romMeta: document.getElementById("romMeta"),
  metaTitle: document.getElementById("metaTitle"),
  metaDetails: document.getElementById("metaDetails"),
  chkRemember: document.getElementById("chkRemember"),
  dropZone: document.getElementById("dropZone"),
  launcher: document.getElementById("launcher"),
  bootOverlay: document.getElementById("bootOverlay"),
  bootStatus: document.getElementById("bootStatus"),
  errorBanner: document.getElementById("errorBanner"),
  errorText: document.getElementById("errorText"),
  btnErrorClose: document.getElementById("btnErrorClose"),
  remoteVideo: document.getElementById("remoteVideo"),
  btnTapAudio: document.getElementById("btnTapAudio"),
  guestWaitOverlay: document.getElementById("guestWaitOverlay"),
  guestWaitText: document.getElementById("guestWaitText"),
  btnOnline: document.getElementById("btnOnline"),
  btnQuickSwap: document.getElementById("btnQuickSwap"),
  quickSwapLabel: document.getElementById("quickSwapLabel"),
  btnSaveState: document.getElementById("btnSaveState"),
  btnLoadState: document.getElementById("btnLoadState"),
  btnFastForward: document.getElementById("btnFastForward"),
  btnMute: document.getElementById("btnMute"),
  btnReset: document.getElementById("btnReset"),
  btnEjsMenu: document.getElementById("btnEjsMenu"),
  btnTogglePad: document.getElementById("btnTogglePad"),
  btnRotateToggle: document.getElementById("btnRotateToggle"),
  btnFullscreen: document.getElementById("btnFullscreen"),
  dpad: document.getElementById("dpad"),
  toast: document.getElementById("toast"),
  // Modal
  onlineModal: document.getElementById("onlineModal"),
  btnCloseOnline: document.getElementById("btnCloseOnline"),
  tabHost: document.getElementById("tabHost"),
  tabJoin: document.getElementById("tabJoin"),
  panelHost: document.getElementById("panelHost"),
  panelJoin: document.getElementById("panelJoin"),
  modeChips: document.getElementById("modeChips"),
  modeDesc: document.getElementById("modeDesc"),
  corePortHint: document.getElementById("corePortHint"),
  hostIdleBox: document.getElementById("hostIdleBox"),
  hostActiveBox: document.getElementById("hostActiveBox"),
  btnCreateRoom: document.getElementById("btnCreateRoom"),
  hostRoomCode: document.getElementById("hostRoomCode"),
  btnCopyCode: document.getElementById("btnCopyCode"),
  btnCopyLink: document.getElementById("btnCopyLink"),
  hostDot: document.getElementById("hostDot"),
  hostStatusText: document.getElementById("hostStatusText"),
  hostPing: document.getElementById("hostPing"),
  turnBox: document.getElementById("turnBox"),
  roleStatusLabel: document.getElementById("roleStatusLabel"),
  btnSwapTurn: document.getElementById("btnSwapTurn"),
  btnCloseRoom: document.getElementById("btnCloseRoom"),
  joinIdleBox: document.getElementById("joinIdleBox"),
  joinActiveBox: document.getElementById("joinActiveBox"),
  joinCodeInput: document.getElementById("joinCodeInput"),
  btnJoinRoom: document.getElementById("btnJoinRoom"),
  joinError: document.getElementById("joinError"),
  joinDot: document.getElementById("joinDot"),
  joinStatusText: document.getElementById("joinStatusText"),
  joinPing: document.getElementById("joinPing"),
  joinMetaText: document.getElementById("joinMetaText"),
  btnLeaveRoom: document.getElementById("btnLeaveRoom"),
};

let emulatorBooted = false;
let gameStarted = false;
let currentCore = "gba";
let currentTitle = "";
let fastForwardOn = false;
let isMuted = false;
let currentRomUrl = null;
let rotateDismissed = false;
let toastTimer = null;
let activeVolume = 1;

// Online P1/P2 state
const net = {
  role: "solo", // "solo" | "host" | "guest"
  mode: "coop", // "dual" | "coop" | "turn"
  activeTurn: 1, // 1 or 2 (used in "turn" mode)
  portsSwapped: false, // false: Host=P1, Guest=P2 | true: Host=P2, Guest=P1 (used in "dual" mode)
  roomCode: "",
  peer: null,
  conn: null,
  mediaCall: null,
  pingTimer: null,
  peerLoaded: false,
  mediaStream: null,     // captured canvas video stream for cleanup
  localHeld: new Set(),  // button IDs held on Host
  remoteHeld: new Set(), // button IDs held on Guest
  portState: { 0: new Set(), 1: new Set() }, // actual active button IDs pushed to EmulatorJS ports 0 & 1
};

const isTouchDevice =
  window.matchMedia("(pointer: coarse)").matches ||
  "ontouchstart" in window ||
  navigator.maxTouchPoints > 0;

if (!isTouchDevice) {
  document.body.classList.remove("pad-visible");
  els.btnTogglePad.classList.remove("active");
  els.btnTogglePad.setAttribute("aria-pressed", "false");
}

function showToast(msg, ms = 2000) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, ms);
}

function haptic(ms = 7) {
  if (!settingsStore.data.controls.haptics) return;
  if (typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(ms);
    } catch {
      // ignore
    }
  }
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function applyConsoleLayout(core) {
  document.body.classList.toggle("aspect-4-3", ASPECT_4_3_CORES.has(core));
  document.body.classList.toggle("buttons-4", FOUR_BTN_CORES.has(core));
  setTimeout(() => window.EJS_emulator?.handleResize?.(), 100);
}

// ---------- IndexedDB helper ----------
function openDB() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet(key, value) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

async function idbDel(key) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

// ---------- ROM Header Inspector ----------
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 2147483000) + 1;
}

function detectCore(filename) {
  const override = els.coreSelect.value;
  if (override && override !== "auto") return override;
  const lower = filename.toLowerCase();
  if (lower.endsWith(".gb")) return "gb";
  if (lower.endsWith(".gbc")) return "gbc";
  if (lower.endsWith(".nes") || lower.endsWith(".fds")) return "nes";
  if (lower.endsWith(".sfc") || lower.endsWith(".smc") || lower.endsWith(".snes")) return "snes";
  if (lower.endsWith(".md") || lower.endsWith(".gen") || lower.endsWith(".smd")) return "segaMD";
  if (lower.endsWith(".n64") || lower.endsWith(".z64") || lower.endsWith(".v64")) return "n64";
  return "gba";
}

function parseRomInfo(name, buffer, forcedCore = null) {
  const bytes = new Uint8Array(buffer);
  const ext = name.split(".").pop()?.toLowerCase() || "gba";
  const core = forcedCore || detectCore(name);
  let title = name.replace(/\.[^.]+$/, "");
  let code = core.toUpperCase();

  if (ext === "gba" && bytes.length >= 0xc0 && bytes[0xb2] === 0x96) {
    const rawTitle = Array.from(bytes.slice(0xa0, 0xac))
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ""))
      .join("")
      .trim();
    const rawCode = Array.from(bytes.slice(0xac, 0xb0))
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ""))
      .join("")
      .trim();
    if (rawTitle) title = rawTitle;
    if (rawCode) code = rawCode;
  } else if ((ext === "gb" || ext === "gbc") && bytes.length >= 0x150) {
    const rawTitle = Array.from(bytes.slice(0x134, 0x143))
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ""))
      .join("")
      .trim();
    if (rawTitle) title = rawTitle;
  }

  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  let fp = `${name}:${bytes.length}:${code}:${core}:`;
  for (let i = 0; i < sample.length; i += 64) {
    fp += sample[i].toString(16);
  }

  return {
    name,
    title,
    code,
    core,
    size: bytes.length,
    gameId: hashString(fp),
  };
}

function renderSavedMeta(record) {
  if (!record) {
    els.romMeta.hidden = true;
    els.btnResumeSaved.hidden = true;
    return;
  }
  els.metaTitle.textContent = record.title || record.name;
  els.metaDetails.textContent = `${record.code} • ${record.core.toUpperCase()} • ${formatBytes(record.size)}`;
  els.romMeta.hidden = false;
  els.btnResumeSaved.hidden = false;
}

// ---------- Landscape / Fullscreen ----------
function updateRotateHint() {
  const isPortrait = window.matchMedia("(orientation: portrait)").matches;
  const isMobileWidth = Math.min(window.innerWidth, window.innerHeight) < 700 || isTouchDevice;
  const forced = document.body.classList.contains("force-landscape");
  if (!isPortrait && forced) {
    document.body.classList.remove("force-landscape");
    els.btnRotateToggle?.classList.remove("active");
    els.btnRotateToggle?.setAttribute("aria-pressed", "false");
  }
  els.rotateHint.hidden = !(isPortrait && isMobileWidth && !rotateDismissed && !forced);
}

function setForceLandscape(enabled) {
  document.body.classList.toggle("force-landscape", enabled);
  els.btnRotateToggle.classList.toggle("active", enabled);
  els.btnRotateToggle.setAttribute("aria-pressed", String(enabled));
  if (enabled) {
    document.body.classList.add("pad-visible");
    els.btnTogglePad.classList.add("active");
    els.btnTogglePad.setAttribute("aria-pressed", "true");
    rotateDismissed = true;
    showToast("Forced landscape view ON");
  } else {
    showToast("Normal orientation");
  }
  updateRotateHint();
  setTimeout(() => window.EJS_emulator?.handleResize?.(), 150);
}

async function enterFullscreenLandscape() {
  const root = document.documentElement;
  try {
    if (!document.fullscreenElement && root.requestFullscreen) {
      await root.requestFullscreen();
    } else if (!document.webkitFullscreenElement && root.webkitRequestFullscreen) {
      await root.webkitRequestFullscreen();
    }
  } catch {
    // ignore
  }
  try {
    if (screen.orientation && screen.orientation.lock) {
      await screen.orientation.lock("landscape");
      showToast("Landscape locked");
    }
  } catch {
    // ignore
  }
  rotateDismissed = true;
  updateRotateHint();
  setTimeout(() => window.EJS_emulator?.handleResize?.(), 200);
}

// ---------- EmulatorJS Integration ----------
function setGameControlsEnabled(enabled) {
  els.btnSaveState.disabled = !enabled;
  els.btnLoadState.disabled = !enabled;
  els.btnFastForward.disabled = !enabled;
  els.btnMute.disabled = !enabled;
  els.btnReset.disabled = !enabled;
  els.btnEjsMenu.disabled = !enabled;
}

function showError(message) {
  els.bootOverlay.hidden = true;
  els.errorText.textContent = message;
  els.errorBanner.hidden = false;
}

async function launchRom(name, buffer, meta = null) {
  if (net.role === "guest") {
    showToast("Leave P2 room to load your own ROM", 2400);
    return;
  }

  if (emulatorBooted) {
    await idbSet(KEY_PENDING, { name, buffer, core: meta?.core || null, savedAt: Date.now() });
    if (els.chkRemember.checked) {
      const info = meta || parseRomInfo(name, buffer);
      await idbSet(KEY_SAVED, { ...info, buffer, savedAt: Date.now() });
    }
    window.location.reload();
    return;
  }

  const info = meta || parseRomInfo(name, buffer);
  currentCore = info.core;
  currentTitle = info.title;
  applyConsoleLayout(info.core);
  // Pick best simultaneous default mode for the loaded console
  if (net.role !== "host" || !net.conn?.open) {
    setOnlineMode(DUAL_CAPABLE_CORES.has(info.core) ? "dual" : "coop");
  } else {
    updateCorePortHint();
    sendHostMeta();
  }

  emulatorBooted = true;
  document.body.dataset.gameBooting = "1";
  const keepLobbyOpen = lobbyState.joined && lobbyState.isHost && !lobbyState.started && currentScreen === "screenLobby";
  if (!keepLobbyOpen) closeUiLayerForGameplay();
  recordGameLoaded();
  els.launcher.hidden = true;
  els.errorBanner.hidden = true;
  els.bootOverlay.hidden = false;
  els.bootStatus.textContent = `Loading ${info.title} (${info.core.toUpperCase()})…`;
  els.romBadge.textContent = info.title;
  els.romBadge.hidden = false;

  if (currentRomUrl) URL.revokeObjectURL(currentRomUrl);
  const blob = new Blob([buffer], { type: "application/octet-stream" });
  currentRomUrl = URL.createObjectURL(blob);

  window.EJS_player = "#game";
  window.EJS_core = info.core;
  window.EJS_gameName = info.title;
  window.EJS_gameID = info.gameId;
  window.EJS_gameUrl = currentRomUrl;
  window.EJS_pathtodata = EJS_DATA_PATH;
  window.EJS_language = "en-US";
  window.EJS_startOnLoaded = true;
  window.EJS_color = "#e2673f";
  window.EJS_backgroundColor = "#000000";
  window.EJS_threads = false;
  window.EJS_Buttons = {
    playPause: true,
    restart: true,
    mute: true,
    settings: true,
    fullscreen: false,
    saveState: true,
    loadState: true,
    screenRecord: false,
    gamepad: true,
    cheat: true,
    volume: true,
    saveSavFiles: true,
    loadSavFiles: true,
    quickSave: false,
    quickLoad: false,
    screenshot: true,
    cacheManager: true,
    exitEmulation: false,
  };

  window.EJS_ready = () => {
    els.bootStatus.textContent = "Starting emulator…";
  };

  window.EJS_onGameStart = () => {
    gameStarted = true;
    els.bootOverlay.hidden = true;
    setGameControlsEnabled(true);
    window.EJS_emulator?.handleResize?.();
    applyGraphicsSettings();
    applyGameVolume();
    const pauseTitle = document.getElementById("pauseTitle");
    if (pauseTitle) pauseTitle.textContent = info.title || "Game";
    updateLobbyFromRom(info);
    showToast(`${info.title} ready`);
    // If P2 already joined before ROM finished booting, push metadata & stream now
    if (net.role === "host" && net.conn?.open) {
      sendHostMeta();
      startHostMediaStream(net.conn.peer);
    }
  };

  window.EJS_onSaveState = () => showToast("State saved");
  window.EJS_onLoadState = () => showToast("State loaded");

  const script = document.createElement("script");
  script.src = `${EJS_DATA_PATH}loader.js`;
  script.async = true;
  script.onerror = () => {
    emulatorBooted = false;
    showError("Could not load EmulatorJS from cdn.emulatorjs.org. Check your internet connection and try again.");
  };
  document.body.appendChild(script);
}

async function handleSelectedFile(file) {
  if (!file) return;
  const okExt = /\.(gba|gb|gbc|nes|fds|sfc|smc|snes|md|gen|smd|bin|n64|z64|v64|zip)$/i.test(file.name);
  if (!okExt) {
    showToast("Unsupported file format", 2400);
    return;
  }

  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    showToast("Could not read file", 2400);
    return;
  }

  const info = parseRomInfo(file.name, buffer);
  if (els.chkRemember.checked) {
    await idbSet(KEY_SAVED, { ...info, buffer, savedAt: Date.now() });
    renderSavedMeta({ ...info });
  }
  await launchRom(file.name, buffer, info);
}

// ---------- Online P1 / P2 WebRTC (PeerJS) ----------
function loadPeerJS() {
  if (window.Peer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = PEERJS_CDN;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load PeerJS library from CDN."));
    document.head.appendChild(s);
  });
}

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  const arr = new Uint8Array(4);
  crypto.getRandomValues(arr);
  for (let i = 0; i < 4; i++) code += chars[arr[i] % chars.length];
  return code;
}

function updateCorePortHint() {
  const showHint = net.mode === "dual" && gameStarted && !DUAL_CAPABLE_CORES.has(currentCore);
  if (showHint) {
    els.corePortHint.textContent = `${currentCore.toUpperCase()} only has 1 hardware controller port (original multiplayer used a Link Cable). Switch to "Both P1" to play together on the same game, or load an NES / SNES / Genesis / N64 ROM for separate P1 & P2 controllers.`;
    els.corePortHint.hidden = false;
  } else {
    els.corePortHint.hidden = true;
  }
}

function updateOnlineUI() {
  const isHost = net.role === "host";
  const isGuest = net.role === "guest";
  const connected = !!net.conn?.open;

  els.btnOnline.classList.toggle("live", connected);
  els.btnOnline.classList.toggle("active", isHost || isGuest);

  if (connected) {
    if (net.mode === "dual") {
      const hostP = net.portsSwapped ? 2 : 1;
      const guestP = net.portsSwapped ? 1 : 2;
      els.netBadge.textContent = isHost ? `YOU: P${hostP}` : `YOU: P${guestP}`;
    } else if (net.mode === "coop") {
      els.netBadge.textContent = "BOTH → P1";
    } else {
      els.netBadge.textContent = `TURN: P${net.activeTurn}`;
    }
    els.netBadge.classList.remove("waiting");
    els.netBadge.hidden = false;
  } else if (isHost || isGuest) {
    els.netBadge.textContent = isHost ? `ROOM ${net.roomCode}` : "JOINING";
    els.netBadge.classList.add("waiting");
    els.netBadge.hidden = false;
  } else {
    els.netBadge.hidden = true;
  }

  const showSwapHost = isHost && connected && (net.mode === "dual" || net.mode === "turn");
  const showSwapGuest = isGuest && connected && (net.mode === "dual" || net.mode === "turn");
  els.turnBox.hidden = !showSwapHost;
  els.btnQuickSwap.hidden = !(showSwapHost || showSwapGuest);
  els.btnQuickSwap.classList.toggle("active", showSwapHost || showSwapGuest);

  if (net.mode === "dual") {
    const hostP = net.portsSwapped ? "P2" : "P1";
    const guestP = net.portsSwapped ? "P1" : "P2";
    els.roleStatusLabel.innerHTML = `Host: <strong>${hostP}</strong> • Guest: <strong>${guestP}</strong>`;
    els.quickSwapLabel.textContent = isHost ? `${hostP}⇄${guestP}` : `${guestP}⇄${hostP}`;
  } else if (net.mode === "turn") {
    els.roleStatusLabel.innerHTML = `Active turn: <strong>P${net.activeTurn}</strong>`;
    els.quickSwapLabel.textContent = `T:P${net.activeTurn}`;
  } else {
    els.roleStatusLabel.innerHTML = `Both active on <strong>P1</strong>`;
  }

  updateCorePortHint();
}

function setOnlineMode(mode) {
  net.mode = mode;
  els.modeChips.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.mode === mode);
  });
  els.modeDesc.textContent = MODE_INFO[mode] || "";
  syncMergedPorts();
  updateOnlineUI();
  if (net.role === "host" && net.conn?.open) {
    sendHostMeta();
    const label = mode === "dual" ? "P1 + P2 (Dual)" : mode === "coop" ? "Both P1" : "Turn Swap";
    showToast(`Mode: ${label}`);
  }
}

function syncMergedPorts() {
  const gm = window.EJS_emulator?.gameManager;
  if (!gameStarted || !gm?.simulateInput) return;

  const desired = { 0: new Set(), 1: new Set() };
  const connected = net.role === "host" && !!net.conn?.open;

  if (!connected) {
    for (const b of net.localHeld) desired[0].add(b);
  } else if (net.mode === "dual") {
    const hostPort = net.portsSwapped ? 1 : 0;
    const guestPort = net.portsSwapped ? 0 : 1;
    for (const b of net.localHeld) desired[hostPort].add(b);
    for (const b of net.remoteHeld) desired[guestPort].add(b);
  } else if (net.mode === "coop") {
    for (const b of net.localHeld) desired[0].add(b);
    for (const b of net.remoteHeld) desired[0].add(b);
  } else if (net.mode === "turn") {
    const src = net.activeTurn === 2 ? net.remoteHeld : net.localHeld;
    for (const b of src) desired[0].add(b);
  }

  for (const port of [0, 1]) {
    const prev = net.portState[port];
    const next = desired[port];
    for (const b of prev) {
      if (!next.has(b)) gm.simulateInput(port, b, 0);
    }
    for (const b of next) {
      if (!prev.has(b)) gm.simulateInput(port, b, 1);
    }
    net.portState[port] = next;
  }
}

function releaseAllRemoteInputs() {
  net.remoteHeld.clear();
  syncMergedPorts();
}

function sendHostMeta() {
  if (!net.conn?.open) return;
  net.conn.send({
    t: "meta",
    hostName: settingsStore.data.profile.name,
    title: currentTitle || "Waiting for ROM…",
    core: currentCore,
    gameStarted,
    mode: net.mode,
    activeTurn: net.activeTurn,
    portsSwapped: net.portsSwapped,
  });
}

function startHostMediaStream(remotePeerId) {
  if (!net.peer || !gameStarted) return;
  const canvas = fxOverlay.getStreamCanvas() || document.querySelector("#game canvas");
  if (!canvas || !canvas.captureStream) {
    showToast("Browser does not support canvas streaming", 2600);
    return;
  }

  try {
    net.mediaCall?.close();
  } catch {
    // ignore
  }
  stopCapturedVideoTracks();

  const videoStream = canvas.captureStream(30);
  net.mediaStream = videoStream;
  const tracks = [...videoStream.getVideoTracks()];
  for (const vt of tracks) {
    if ("contentHint" in vt) vt.contentHint = "motion";
  }
  if (audioTap.ctx?.state === "suspended") {
    audioTap.ctx.resume().catch(() => {});
  }
  if (audioTap.dest?.stream) {
    for (const t of audioTap.dest.stream.getAudioTracks()) {
      tracks.push(t);
    }
  }
  const combined = new MediaStream(tracks);
  const call = net.peer.call(remotePeerId, combined);
  net.mediaCall = call;
  call.on("error", () => {
    showToast("Video stream warning — check Wi-Fi/NAT", 2400);
  });
}

function stopCapturedVideoTracks() {
  if (net.mediaStream) {
    for (const t of net.mediaStream.getTracks()) {
      try { t.stop(); } catch { /* ignore */ }
    }
    net.mediaStream = null;
  }
}

function destroyOnlineSession() {
  clearInterval(net.pingTimer);
  net.pingTimer = null;
  releaseAllRemoteInputs();
  stopCapturedVideoTracks();

  try { net.mediaCall?.close(); } catch { /* ignore */ }
  try { net.conn?.close(); } catch { /* ignore */ }
  try { net.peer?.destroy(); } catch { /* ignore */ }

  net.mediaCall = null;
  net.conn = null;
  net.peer = null;
  net.roomCode = "";
  net.role = "solo";
  net.portsSwapped = false;
  net.activeTurn = 1;

  els.hostIdleBox.hidden = false;
  els.hostActiveBox.hidden = true;
  els.hostPing.hidden = true;
  els.joinIdleBox.hidden = false;
  els.joinActiveBox.hidden = true;
  els.joinPing.hidden = true;
  els.joinError.hidden = true;

  // Restore guest UI
  els.remoteVideo.srcObject = null;
  els.remoteVideo.hidden = true;
  els.btnTapAudio.hidden = true;
  els.guestWaitOverlay.hidden = true;
  if (!emulatorBooted) {
    els.launcher.hidden = false;
    els.romBadge.hidden = true;
    applyConsoleLayout("gba");
  }

  updateOnlineUI();
}

function applyRemoteInput(btnId, val) {
  if (val === 1) {
    net.remoteHeld.add(btnId);
  } else {
    net.remoteHeld.delete(btnId);
  }
  syncMergedPorts();
}

async function createHostRoom(preferredCode = null, hooks = {}) {
  if (typeof preferredCode !== "string") preferredCode = null;
  if (!hooks || typeof hooks !== "object") hooks = {};
  destroyOnlineSession();
  els.btnCreateRoom.disabled = true;
  els.btnCreateRoom.textContent = "Starting…";
  try {
    await loadPeerJS();
    const code = preferredCode || makeRoomCode();
    const peerId = `${PEER_PREFIX}${code}`;

    const peer = new window.Peer(peerId, {
      config: {
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" },
        ],
      },
    });

    net.role = "host";
    net.roomCode = code;
    net.peer = peer;

    peer.on("open", () => {
      els.hostRoomCode.textContent = code;
      els.hostIdleBox.hidden = true;
      els.hostActiveBox.hidden = false;
      els.hostDot.className = "dot";
      els.hostStatusText.textContent = "Waiting for Player 2…";
      updateOnlineUI();
      showToast(`Room ${code} ready`);
      hooks.onOpen?.(code);
    });

    peer.on("connection", (conn) => {
      if (net.conn?.open) {
        conn.close();
        return;
      }
      net.conn = conn;
      conn.on("open", () => {
        els.hostDot.className = "dot ok";
        els.hostStatusText.textContent = "Player 2 connected!";
        updateOnlineUI();
        sendHostMeta();
        if (gameStarted) {
          startHostMediaStream(conn.peer);
        }
        showToast("Player 2 joined!");
        hooks.onGuest?.(conn.peer);
        clearInterval(net.pingTimer);
        net.pingTimer = setInterval(() => {
          if (net.conn?.open) net.conn.send({ t: "ping", ts: Date.now() });
        }, 2500);
      });

      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "in") {
          applyRemoteInput(msg.b, msg.v ? 1 : 0);
        } else if (msg.t === "clear") {
          releaseAllRemoteInputs();
        } else if (msg.t === "reqSwap") {
          swapTurn();
        } else if (msg.t === "lobby") {
          handleHostPeerLobby(msg);
        } else if (msg.t === "ping") {
          conn.send({ t: "pong", ts: msg.ts });
        } else if (msg.t === "pong") {
          const rtt = Math.max(1, Date.now() - msg.ts);
          els.hostPing.textContent = `${rtt} ms`;
          els.hostPing.hidden = false;
        }
      });

      conn.on("close", () => {
        if (net.conn !== conn) return;
        clearInterval(net.pingTimer);
        net.pingTimer = null;
        releaseAllRemoteInputs();
        stopCapturedVideoTracks();
        net.conn = null;
        try { net.mediaCall?.close(); } catch { /* ignore */ }
        els.hostDot.className = "dot";
        els.hostStatusText.textContent = "Player 2 disconnected — waiting…";
        els.hostPing.hidden = true;
        updateOnlineUI();
        showToast("Player 2 left");
        hooks.onGuestLeft?.();
      });
    });

    peer.on("error", (err) => {
      els.hostDot.className = "dot err";
      els.hostStatusText.textContent = `Connection error: ${err.type || err.message}`;
      hooks.onError?.(err.type || err.message);
    });
  } catch (e) {
    showToast(e.message || "Could not start room", 2800);
    hooks.onError?.(e.message || "Could not start room");
    destroyOnlineSession();
  } finally {
    els.btnCreateRoom.disabled = false;
    els.btnCreateRoom.textContent = "Create P2P Room";
  }
}

async function joinHostRoom(rawCode, hooks = {}) {
  const code = (rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length < 4) {
    els.joinError.textContent = "Enter the 4-character room code from P1.";
    els.joinError.hidden = false;
    hooks.onError?.("Enter the 4-character room code from P1.");
    return;
  }

  destroyOnlineSession();
  els.joinError.hidden = true;
  els.joinIdleBox.hidden = true;
  els.joinActiveBox.hidden = false;
  els.joinDot.className = "dot";
  els.joinStatusText.textContent = `Connecting to ${code}…`;
  els.joinMetaText.textContent = "";

  try {
    await loadPeerJS();
    const peer = new window.Peer({
      config: {
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" },
        ],
      },
    });

    net.role = "guest";
    net.roomCode = code;
    net.peer = peer;

    peer.on("open", () => {
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      net.conn = conn;

      conn.on("open", () => {
        els.joinDot.className = "dot ok";
        els.joinStatusText.textContent = `Connected to Room ${code} (P2)`;
        els.launcher.hidden = true;
        els.guestWaitOverlay.hidden = false;
        els.guestWaitText.textContent = "Connected! Waiting for P1's game screen…";
        // Ensure touch controls are visible on mobile guest
        if (isTouchDevice) {
          document.body.classList.add("pad-visible");
          els.btnTogglePad.classList.add("active");
          els.btnTogglePad.setAttribute("aria-pressed", "true");
        }
        updateOnlineUI();
        showToast(`Joined Room ${code} as P2`);
        hooks.onOpen?.(code);
        // Direct P2P fallback: announce lobby presence over the peer data channel
        if (lobbyState.fallback && lobbyState.code === code) {
          conn.send({ t: "lobby", name: settingsStore.data.profile.name, ready: lobbyState.ready });
        }
        clearInterval(net.pingTimer);
        net.pingTimer = setInterval(() => {
          if (net.conn?.open) net.conn.send({ t: "ping", ts: Date.now() });
        }, 2500);
      });

      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "started") {
          startLobbyMatch();
        } else if (msg.t === "closed" || msg.t === "kicked") {
          showToast(msg.t === "closed" ? "Host closed the room" : "Removed from room");
          if (lobbyState.joined) leaveLobby();
        } else if (msg.t === "meta") {
          currentCore = msg.core || "gba";
          currentTitle = msg.title || currentTitle;
          applyConsoleLayout(currentCore);
          net.mode = msg.mode || "coop";
          net.activeTurn = msg.activeTurn || 1;
          net.portsSwapped = !!msg.portsSwapped;
          if (msg.hostName && lobbyState.room?.host) lobbyState.room.host.name = String(msg.hostName).slice(0, 20);
          hooks.onMeta?.(msg);
          const guestP = net.portsSwapped ? 1 : 2;
          els.romBadge.textContent = `${msg.title} (${net.mode === "dual" ? "P" + guestP : net.mode === "coop" ? "P1" : "T:P" + net.activeTurn})`;
          els.romBadge.hidden = false;
          const modeLabel =
            net.mode === "dual"
              ? `Dual P1+P2 — You are P${guestP}`
              : net.mode === "turn"
                ? `Turn: P${net.activeTurn}`
                : "Both active on P1";
          els.joinMetaText.textContent = `${msg.title} • ${currentCore.toUpperCase()} • ${modeLabel}`;
          updateOnlineUI();
          if (!msg.gameStarted) {
            els.guestWaitOverlay.hidden = false;
            els.guestWaitText.textContent = "Waiting for P1 to load a ROM…";
          }
          if (net.mode === "turn") {
            showToast(net.activeTurn === 2 ? "Your turn (P2)!" : "P1's turn", 1600);
          } else if (net.mode === "dual") {
            showToast(`You control P${guestP}`, 1600);
          }
        } else if (msg.t === "ping") {
          conn.send({ t: "pong", ts: msg.ts });
        } else if (msg.t === "pong") {
          const rtt = Math.max(1, Date.now() - msg.ts);
          els.joinPing.textContent = `${rtt} ms`;
          els.joinPing.hidden = false;
        }
      });

      conn.on("close", () => {
        if (net.conn !== conn) return;
        showToast("Disconnected from P1");
        if (lobbyState.joined && !lobbyState.isHost && lobbyState.code === code) {
          const wasStarted = lobbyState.started;
          resetLobbyState();
          backend.subscribeRoom("");
          if (!lobbyState.fallback) { backend.leaveRoom(code).catch(() => {}); }
          destroyOnlineSession();
          if (wasStarted || !emulatorBooted) showScreen("screenMultiplayer");
        } else {
          destroyOnlineSession();
        }
      });
    });

    peer.on("call", (call) => {
      call.answer();
      net.mediaCall = call;
      call.on("stream", (stream) => {
        els.guestWaitOverlay.hidden = true;
        els.launcher.hidden = true;
        els.remoteVideo.srcObject = stream;
        els.remoteVideo.hidden = false;
        const p = els.remoteVideo.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            els.remoteVideo.muted = true;
            els.remoteVideo.play().catch(() => {});
            els.btnTapAudio.hidden = false;
          });
        }
        els.onlineModal.hidden = true;
        showToast("Live screen connected!");
      });
      call.on("close", () => {
        if (net.mediaCall !== call) return;
        els.remoteVideo.srcObject = null;
        els.remoteVideo.hidden = true;
        els.btnTapAudio.hidden = true;
        if (net.role === "guest" && net.conn?.open) {
          els.guestWaitOverlay.hidden = false;
          els.guestWaitText.textContent = "Stream paused — waiting for P1…";
        }
      });
    });

    peer.on("error", (err) => {
      clearInterval(net.pingTimer);
      net.pingTimer = null;
      els.joinIdleBox.hidden = false;
      els.joinActiveBox.hidden = true;
      els.joinDot.className = "dot err";
      els.joinStatusText.textContent = `Could not connect: ${err.type || err.message}`;
      const msg =
        err.type === "peer-unavailable"
          ? `Room "${code}" not found. Check the code or ask P1 to reopen the room.`
          : `Connection failed (${err.type || "error"}). Verify the room code and Wi-Fi/network.`;
      els.joinError.textContent = msg;
      els.joinError.hidden = false;
      hooks.onError?.(msg);
    });
  } catch (e) {
    els.joinError.textContent = e.message || "Could not join room.";
    els.joinError.hidden = false;
    hooks.onError?.(e.message || "Could not join room.");
    destroyOnlineSession();
  }
}

function swapTurn() {
  if (net.role === "guest") {
    if (net.conn?.open) net.conn.send({ t: "reqSwap" });
    return;
  }
  if (net.role !== "host") return;
  if (net.mode === "dual") {
    net.portsSwapped = !net.portsSwapped;
    syncMergedPorts();
    updateOnlineUI();
    sendHostMeta();
    const hostP = net.portsSwapped ? 2 : 1;
    const guestP = net.portsSwapped ? 1 : 2;
    showToast(`Swapped: Host=P${hostP}, Guest=P${guestP}`);
    return;
  }
  if (net.mode === "turn") {
    net.activeTurn = net.activeTurn === 1 ? 2 : 1;
    syncMergedPorts();
    updateOnlineUI();
    sendHostMeta();
    showToast(`Turn switched → P${net.activeTurn}`);
  }
}

// ---------- Touch / Pointer Controller Mapping ----------
// EmulatorJS button IDs: B=0, Y=1, SELECT=2, START=3, UP=4, DOWN=5, LEFT=6, RIGHT=7, A=8, X=9, L=10, R=11
const buttonRefCounts = new Map();

function setInput(btnId, down) {
  const prev = buttonRefCounts.get(btnId) || 0;
  const next = down ? prev + 1 : Math.max(0, prev - 1);
  buttonRefCounts.set(btnId, next);

  if ((prev === 0 && next > 0) || (prev > 0 && next === 0)) {
    const val = next > 0 ? 1 : 0;
    if (net.role === "guest") {
      if (net.conn?.open) net.conn.send({ t: "in", b: btnId, v: val });
    } else {
      if (val === 1) net.localHeld.add(btnId);
      else net.localHeld.delete(btnId);
      syncMergedPorts();
    }
    if (val === 1) haptic(7);
  }
}

function bindButton(el) {
  const btnId = Number(el.dataset.btn);
  const activePointers = new Set();

  const press = (e) => {
    e.preventDefault();
    if (!activePointers.has(e.pointerId)) {
      activePointers.add(e.pointerId);
      el.classList.add("pressed");
      el.setPointerCapture?.(e.pointerId);
      setInput(btnId, true);
    }
  };

  const release = (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) el.classList.remove("pressed");
      setInput(btnId, false);
    }
  };

  el.addEventListener("pointerdown", press);
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);
  el.addEventListener("lostpointercapture", release);
  el.addEventListener("contextmenu", (e) => e.preventDefault());
}

document.querySelectorAll("[data-btn]").forEach(bindButton);

// Sliding 8-way D-Pad (with 90° coordinate remap in Forced Landscape mode)
(function setupDpad() {
  const dpad = els.dpad;
  const dirEls = {
    4: dpad.querySelector('[data-dir="4"]'),
    5: dpad.querySelector('[data-dir="5"]'),
    6: dpad.querySelector('[data-dir="6"]'),
    7: dpad.querySelector('[data-dir="7"]'),
  };
  const pointerDirs = new Map();

  function applyPointer(e) {
    const rect = dpad.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const rx = (e.clientX - cx) / (rect.width / 2);
    const ry = (e.clientY - cy) / (rect.height / 2);
    const forced = document.body.classList.contains("force-landscape");
    const dx = forced ? ry : rx;
    const dy = forced ? -rx : ry;
    const dist = Math.hypot(dx, dy);

    const nextDirs = new Set();
    if (dist > 0.22) {
      if (dy < -0.32) nextDirs.add(4);
      if (dy > 0.32) nextDirs.add(5);
      if (dx < -0.32) nextDirs.add(6);
      if (dx > 0.32) nextDirs.add(7);
    }

    const prevDirs = pointerDirs.get(e.pointerId) || new Set();
    for (const d of prevDirs) {
      if (!nextDirs.has(d)) setInput(d, false);
    }
    for (const d of nextDirs) {
      if (!prevDirs.has(d)) setInput(d, true);
    }
    pointerDirs.set(e.pointerId, nextDirs);
    syncVisuals();
  }

  function releasePointer(e) {
    const prevDirs = pointerDirs.get(e.pointerId);
    if (!prevDirs) return;
    for (const d of prevDirs) setInput(d, false);
    pointerDirs.delete(e.pointerId);
    syncVisuals();
  }

  function syncVisuals() {
    const active = new Set();
    for (const set of pointerDirs.values()) {
      for (const d of set) active.add(d);
    }
    for (const id of [4, 5, 6, 7]) {
      dirEls[id]?.classList.toggle("active", active.has(id));
    }
  }

  dpad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    dpad.setPointerCapture?.(e.pointerId);
    applyPointer(e);
  });
  dpad.addEventListener("pointermove", (e) => {
    if (!pointerDirs.has(e.pointerId)) return;
    e.preventDefault();
    applyPointer(e);
  });
  dpad.addEventListener("pointerup", releasePointer);
  dpad.addEventListener("pointercancel", releasePointer);
  dpad.addEventListener("lostpointercapture", releasePointer);
  dpad.addEventListener("contextmenu", (e) => e.preventDefault());
})();

// Keyboard forwarding for P2 guests on desktop/laptop (normalized keys prevent stuck buttons)
const KEY_MAP = {
  arrowup: 4,
  arrowdown: 5,
  arrowleft: 6,
  arrowright: 7,
  z: 0,
  x: 8,
  a: 1,
  s: 9,
  q: 10,
  e: 11,
  shift: 2,
  enter: 3,
};
const guestKeysDown = new Set();

function releaseAllLocalInputs() {
  buttonRefCounts.clear();
  guestKeysDown.clear();
  document.querySelectorAll(".pressed").forEach((el) => el.classList.remove("pressed"));
  document.querySelectorAll(".dpad-arm.active").forEach((el) => el.classList.remove("active"));
  if (net.role === "guest") {
    if (net.conn?.open) net.conn.send({ t: "clear" });
  } else {
    net.localHeld.clear();
    syncMergedPorts();
  }
}

window.addEventListener("blur", releaseAllLocalInputs);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) releaseAllLocalInputs();
});

window.addEventListener("keydown", (e) => {
  if (net.role !== "guest" || !net.conn?.open) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  const btn = KEY_MAP[k];
  if (btn === undefined || guestKeysDown.has(k)) return;
  e.preventDefault();
  guestKeysDown.add(k);
  net.conn.send({ t: "in", b: btn, v: 1 });
});
window.addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  if (!guestKeysDown.has(k)) return;
  guestKeysDown.delete(k);
  const btn = KEY_MAP[k];
  if (btn !== undefined && net.conn?.open) {
    net.conn.send({ t: "in", b: btn, v: 0 });
  }
});

// ---------- Modal & Toolbar Events ----------
function openOnlineModal(defaultTab = "host") {
  els.onlineModal.hidden = false;
  switchOnlineTab(defaultTab);
}

function switchOnlineTab(tab) {
  const isHost = tab === "host";
  els.tabHost.classList.toggle("active", isHost);
  els.tabJoin.classList.toggle("active", !isHost);
  els.tabHost.setAttribute("aria-selected", String(isHost));
  els.tabJoin.setAttribute("aria-selected", String(!isHost));
  els.panelHost.hidden = !isHost;
  els.panelJoin.hidden = isHost;
}

els.btnOnline.addEventListener("click", () => openOnlineModal(net.role === "guest" ? "join" : "host"));
els.btnOpenOnlineLauncher.addEventListener("click", () => { showScreen("screenJoinRoom"); });
els.btnCloseOnline.addEventListener("click", () => { els.onlineModal.hidden = true; });
els.onlineModal.addEventListener("click", (e) => {
  if (e.target === els.onlineModal) els.onlineModal.hidden = true;
});
els.tabHost.addEventListener("click", () => switchOnlineTab("host"));
els.tabJoin.addEventListener("click", () => switchOnlineTab("join"));
els.modeChips.querySelectorAll(".chip").forEach((c) => {
  c.addEventListener("click", () => setOnlineMode(c.dataset.mode));
});

els.btnCreateRoom.addEventListener("click", () => createHostRoom());
els.btnCloseRoom.addEventListener("click", destroyOnlineSession);
els.btnSwapTurn.addEventListener("click", swapTurn);
els.btnQuickSwap.addEventListener("click", swapTurn);
els.btnJoinRoom.addEventListener("click", () => joinHostRoom(els.joinCodeInput.value));
els.btnLeaveRoom.addEventListener("click", destroyOnlineSession);

els.btnCopyCode.addEventListener("click", async () => {
  if (!net.roomCode) return;
  try {
    await navigator.clipboard.writeText(net.roomCode);
    showToast(`Copied code ${net.roomCode}`);
  } catch {
    showToast(`Room code: ${net.roomCode}`, 3000);
  }
});

els.btnCopyLink.addEventListener("click", async () => {
  if (!net.roomCode) return;
  const link = `${location.origin}${location.pathname}#room=${net.roomCode}`;
  try {
    await navigator.clipboard.writeText(link);
    showToast("Invite link copied!");
  } catch {
    showToast(link, 3500);
  }
});

els.btnTapAudio.addEventListener("click", async () => {
  try {
    els.remoteVideo.muted = false;
    await els.remoteVideo.play();
    els.btnTapAudio.hidden = true;
    showToast("Sound enabled");
  } catch {
    showToast("Tap screen to enable audio");
  }
});

els.btnOpenRom.addEventListener("click", () => els.romInput.click());
els.btnChooseFile.addEventListener("click", () => els.romInput.click());
els.romInput.addEventListener("change", (e) => {
  handleSelectedFile(e.target.files?.[0]);
  e.target.value = "";
});

els.btnResumeSaved.addEventListener("click", async () => {
  const saved = await idbGet(KEY_SAVED);
  if (!saved?.buffer) {
    showToast("Saved ROM missing — pick file again");
    renderSavedMeta(null);
    return;
  }
  await launchRom(saved.name, saved.buffer, saved);
});

els.btnForgetRom.addEventListener("click", async () => {
  await idbDel(KEY_SAVED);
  renderSavedMeta(null);
  showToast("Removed ROM from browser storage");
});

els.btnSaveState.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (!gm?.quickSave) return;
  showToast(gm.quickSave(1) ? "Quick saved (slot 1)" : "Quick save failed");
});

els.btnLoadState.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (!gm?.quickLoad) return;
  gm.quickLoad(1);
  showToast("Loaded state (slot 1)");
});

els.btnFastForward.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (!gm?.toggleFastForward) return;
  fastForwardOn = !fastForwardOn;
  gm.toggleFastForward(fastForwardOn ? 1 : 0);
  els.btnFastForward.classList.toggle("active", fastForwardOn);
  els.btnFastForward.setAttribute("aria-pressed", String(fastForwardOn));
  showToast(fastForwardOn ? "Fast forward ON (2×)" : "Normal speed");
});

els.btnMute.addEventListener("click", () => {
  const muted = !settingsStore.data.audio.muted;
  settingsStore.setAudio({ muted });
  showToast(muted ? "Muted" : "Sound on");
});

els.btnReset.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (!gm?.restart) return;
  gm.restart();
  showToast("Game restarted");
});

els.btnEjsMenu.addEventListener("click", () => {
  const menu = window.EJS_emulator?.elements?.menu;
  if (!menu) return;
  menu.classList.toggle("ejs_menu_bar_hidden");
});

els.btnTogglePad.addEventListener("click", () => {
  const visible = document.body.classList.toggle("pad-visible");
  els.btnTogglePad.classList.toggle("active", visible);
  els.btnTogglePad.setAttribute("aria-pressed", String(visible));
  setTimeout(() => window.EJS_emulator?.handleResize?.(), 80);
});

els.btnRotateFullscreen.addEventListener("click", enterFullscreenLandscape);
els.btnForceLandscape.addEventListener("click", () => setForceLandscape(true));
els.btnRotateToggle.addEventListener("click", () => {
  setForceLandscape(!document.body.classList.contains("force-landscape"));
});
els.btnDismissRotate.addEventListener("click", () => {
  rotateDismissed = true;
  updateRotateHint();
});

els.btnFullscreen.addEventListener("click", () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    try { screen.orientation?.unlock?.(); } catch { /* ignore */ }
  } else {
    enterFullscreenLandscape();
  }
});

els.btnErrorClose.addEventListener("click", () => {
  els.errorBanner.hidden = true;
  els.launcher.hidden = false;
  els.romBadge.hidden = true;
});

// Drag & Drop support
["dragenter", "dragover"].forEach((evt) => {
  els.dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    els.dropZone.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((evt) => {
  els.dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    els.dropZone.classList.remove("dragover");
  });
});
els.dropZone.addEventListener("drop", (e) => {
  handleSelectedFile(e.dataTransfer?.files?.[0]);
});

let resizeRaf = 0;
window.addEventListener("resize", () => {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    updateRotateHint();
    window.EJS_emulator?.handleResize?.();
  });
});
window.addEventListener("orientationchange", () => {
  setTimeout(() => {
    updateRotateHint();
    window.EJS_emulator?.handleResize?.();
  }, 160);
});

// Boot initialization
(async function init() {
  setOnlineMode("coop");
  updateRotateHint();

  const saved = await idbGet(KEY_SAVED);
  renderSavedMeta(saved);

  // Invite link (#room=XXXX): prefill both join forms; v2 UI opens Join Room after splash.
  const roomMatch = location.hash.match(/room=([A-Za-z0-9]{4,8})/);
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    window.__paInviteCode = code;
    els.joinCodeInput.value = code;
    const v2Code = document.getElementById("joinRoomCode");
    if (v2Code) v2Code.value = code;
  }

  const pending = await idbGet(KEY_PENDING);
  if (pending?.buffer) {
    await idbDel(KEY_PENDING);
    const meta = pending.core ? parseRomInfo(pending.name, pending.buffer, pending.core) : null;
    await launchRom(pending.name, pending.buffer, meta);
  }
})();

// ============================================================
// PocketAdvance v2 — Unified menu UI, settings, FX, audio, lobby
// ============================================================

const $id = (id) => document.getElementById(id);
const fxOverlay = createFxOverlay();
const backend = new BackendClient(settingsStore);

const STATS_KEY = "pocketadvance.stats";
const HISTORY_KEY = "pocketadvance.history";
const FRIENDS_KEY = "pocketadvance.friends";

const SCREEN_IDS = [
  "screenSplash", "screenMain", "screenMultiplayer", "screenCreateRoom", "screenJoinRoom",
  "screenPublicRooms", "screenLobby", "screenFriends", "screenProfile", "screenHistory",
  "screenSettings", "screenPause", "screenLoading",
];

const UI_IDS = [
  "uiLayer", ...SCREEN_IDS, "loadingText",
  "btnMainMusic", "btnMainResume", "mainRomInfo", "btnMenuSingle", "btnMenuMultiplayer",
  "btnMenuSettings", "btnMenuProfile",
  "hubBackendStatus", "btnHubCreate", "btnHubJoin", "btnHubPublic", "btnHubFriends",
  "btnHubProfile", "btnHubHistory", "btnOpenDirectP2P",
  "createName", "createMode", "createVisibility", "createVisHint", "createPasswordWrap",
  "createPassword", "createError", "btnCreateRoomNow", "createBackendStatus",
  "joinName", "joinRoomCode", "joinRoomPassword", "joinRoomError", "btnJoinRoomNow",
  "btnJoinBrowsePublic", "joinBackendStatus",
  "publicRoomsList", "publicRoomsEmpty", "btnRefreshPublic",
  "lobbyRole", "lobbyRoomCode", "lobbyNetStatus", "lobbyPlayers", "lobbyMeta",
  "lobbySettings", "lobbyHint", "lobbyPing", "btnLobbyBack", "btnLobbyCopyCode",
  "btnLobbyCopyLink", "btnLobbyReady", "btnLobbyStart", "btnLobbyLeave", "btnLobbyLoadRom",
  "friendNameInput", "btnAddFriend", "friendsList", "friendsEmpty",
  "profileAvatar", "profName", "profColors", "btnSaveProfile", "statMatches",
  "statRoomsHosted", "statGames", "profileHistory", "profileHistoryEmpty", "profileBackendStatus",
  "fullHistoryList", "fullHistoryEmpty",
  "btnSettingsBack", "settingsBackendStatus", "gfxPresets", "gfxPresetHint", "gfxShader",
  "btnResetGraphics", "chkAudioMuted", "btnResetAudio", "chkHaptics",
  "apiBaseInput", "btnApplyApi", "btnResetApi", "apiStatusText",
  "btnMenu", "btnPauseResume", "btnPauseSave", "btnPauseLoad", "btnPauseSettings",
  "btnPauseRestart", "btnPauseExit", "pauseTitle", "btnLauncherBack",
];

const ui = {};
for (const id of UI_IDS) ui[id] = $id(id);

const lobbyState = {
  code: "",
  isHost: false,
  room: null,
  ready: false,
  joined: false,
  fallback: false,
  started: false,
  mode: "coop",
  peerGuest: null,
};

let currentScreen = "";
let settingsReturn = "screenMain";
let splashTimer = null;
let gestureStarted = false;
let profileColorDraft = settingsStore.data.profile.color;
let publicRoomsCache = [];
let probingBackend = false;

// ---------- Local persistence helpers ----------
function readLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLS(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage blocked */ }
}

function getStats() {
  return { matches: 0, hosted: 0, games: 0, ...(readLS(STATS_KEY, {}) || {}) };
}

function bumpStat(key, delta = 1) {
  const stats = getStats();
  stats[key] = (stats[key] || 0) + delta;
  writeLS(STATS_KEY, stats);
}

function recordGameLoaded() {
  bumpStat("games");
  const main = ui.mainRomInfo;
  if (main && currentTitle) main.textContent = `Now playing: ${currentTitle} · ${currentCore.toUpperCase()}`;
}

function recordLocalMatch(info) {
  const now = Date.now();
  let list = readLS(HISTORY_KEY, []);
  const title = info.title || "Online match";
  const players = info.players || [];
  const mode = info.mode || "coop";
  const core = info.core || "gba";
  const duplicate = list.some((m) => {
    const samePlayers = JSON.stringify(m.players || []) === JSON.stringify(players);
    return samePlayers && (m.title || "Online match") === title && (m.mode || "coop") === mode && Math.abs((m.at || 0) - now) < 6000;
  });
  if (duplicate) return;
  list.unshift({ id: `${now}-${Math.random().toString(36).slice(2, 8)}`, title, core, mode, players, at: now });
  writeLS(HISTORY_KEY, list.slice(0, 50));
  bumpStat("matches");
}

function lobbyModeLabel(mode) {
  if (mode === "dual") return "P1 + P2";
  if (mode === "turn") return "Turn Swap";
  return "Both P1";
}

// ---------- Settings apply ----------
function applyGraphicsSettings() {
  const wasActive = fxOverlay.isActive();
  if (gameStarted || document.querySelector("#game canvas")) {
    fxOverlay.update(settingsStore.data.graphics);
  } else {
    fxOverlay.hide();
  }
  const nowActive = fxOverlay.isActive();
  // If the host is streaming and FX turns on/off, restart the captured stream so
  // the guest switches between the FX canvas and the raw emulator canvas cleanly.
  if (wasActive !== nowActive && net.role === "host" && net.conn?.open && gameStarted && net.mediaCall) {
    startHostMediaStream(net.conn.peer);
  }
}

function applyGameVolume() {
  const emu = window.EJS_emulator;
  const a = settingsStore.data.audio;
  const vol = a.muted ? 0 : Math.max(0, Math.min(1, a.master * a.game));
  if (emu?.setVolume) {
    try { emu.setVolume(vol); } catch { /* ignore */ }
  }
  if (els.remoteVideo) {
    const guestVol = a.muted ? 0 : Math.max(0, Math.min(1, a.master * a.game));
    try { els.remoteVideo.volume = guestVol; } catch { /* ignore */ }
  }
  if (els.btnMute) {
    els.btnMute.classList.toggle("muted", a.muted);
    els.btnMute.setAttribute("aria-pressed", String(a.muted));
  }
}

function updateMusicButton() {
  if (!ui.btnMainMusic) return;
  const a = settingsStore.data.audio;
  ui.btnMainMusic.textContent = !a.muted && a.music > 0 ? "Music: On" : "Music: Off";
}

function applyAudioSettings() {
  const a = settingsStore.data.audio;
  uiAudio.setVolumes(a);
  applyGameVolume();
  if (a.muted || a.music <= 0 || ui.uiLayer?.hidden) {
    uiAudio.stopMusic();
  } else if (gestureStarted) {
    uiAudio.startMusic();
  }
  updateMusicButton();
}

function applyControlsSettings() {
  const c = settingsStore.data.controls;
  document.documentElement.style.setProperty("--pad-scale", String(c.padScale));
  document.documentElement.style.setProperty("--pad-opacity", String(c.padOpacity));
}

function onFirstGesture() {
  if (gestureStarted) return;
  gestureStarted = true;
  uiAudio.ensure();
  applyAudioSettings();
}

document.addEventListener("pointerdown", onFirstGesture, { once: true, passive: true });
document.addEventListener("keydown", onFirstGesture, { once: true });

settingsStore.subscribe(() => {
  applyGraphicsSettings();
  applyAudioSettings();
  applyControlsSettings();
  syncSettingsUI();
});

// ---------- Screen router ----------
function closeUiLayerForGameplay() {
  if (!ui.uiLayer) return;
  uiAudio.stopMusic();
  ui.uiLayer.hidden = true;
  for (const s of SCREEN_IDS) if (ui[s]) ui[s].hidden = true;
  currentScreen = "";
  clearTimeout(splashTimer);
}

function showScreen(name) {
  if (!ui.uiLayer) return;
  if (!name) {
    closeUiLayerForGameplay();
    return;
  }
  ui.uiLayer.hidden = false;
  for (const s of SCREEN_IDS) if (ui[s]) ui[s].hidden = s !== name;
  currentScreen = name;
  const a = settingsStore.data.audio;
  if (gestureStarted && !a.muted && a.music > 0) uiAudio.startMusic();
  else uiAudio.stopMusic();
  ui.uiLayer.scrollTop = 0;
  onScreenEnter(name);
}

function onScreenEnter(name) {
  if (name === "screenMain") refreshMainScreen();
  else if (name === "screenMultiplayer") { ensureBackendProbe(); updateBackendIndicators(); }
  else if (name === "screenCreateRoom" || name === "screenJoinRoom") {
    prefillNameInputs();
    ensureBackendProbe();
    updateBackendIndicators();
  } else if (name === "screenPublicRooms") loadPublicRooms();
  else if (name === "screenLobby") renderLobby();
  else if (name === "screenFriends") renderFriends();
  else if (name === "screenProfile") renderProfileScreen();
  else if (name === "screenHistory") renderFullHistory();
  else if (name === "screenSettings") {
    syncSettingsUI();
    ensureBackendProbe();
    updateBackendIndicators();
  } else if (name === "screenPause") {
    if (ui.pauseTitle) ui.pauseTitle.textContent = currentTitle || "Game";
  }
}

// ---------- Backend indicators ----------
async function ensureBackendProbe(force = false) {
  if (probingBackend) return;
  probingBackend = true;
  try {
    await backend.probe(force);
  } finally {
    probingBackend = false;
    updateBackendIndicators();
  }
}

function updateBackendIndicators() {
  const online = backend.online;
  const probed = backend.probed;
  const detail = backend.online ? "" : "Backend offline";
  const lobbyText = online
    ? `Lobby online${backend.rttMs ? ` · ${backend.rttMs} ms` : ""}`
    : probed ? "Direct P2P mode" : "Checking backend…";
  const targets = [ui.hubBackendStatus, ui.createBackendStatus, ui.joinBackendStatus, ui.settingsBackendStatus];
  for (const el of targets) {
    if (!el) continue;
    el.textContent = lobbyText;
    el.classList.toggle("online", online);
    el.classList.toggle("offline", probed && !online);
  }
  if (ui.profileBackendStatus) {
    if (online && backend.player) {
      ui.profileBackendStatus.textContent = `Signed in · ${backend.player.name}`;
      ui.profileBackendStatus.classList.add("online");
      ui.profileBackendStatus.classList.remove("offline");
    } else {
      ui.profileBackendStatus.textContent = online ? "Local profile" : "Local profile (offline)";
      ui.profileBackendStatus.classList.toggle("offline", probed && !online);
    }
  }
  if (ui.apiStatusText) {
    if (online) ui.apiStatusText.textContent = `Connected to ${backend.base}`;
    else if (probed) ui.apiStatusText.textContent = `Not reachable${backend.candidateBase() ? `: ${backend.candidateBase()}` : ""} — ${detail}`;
    else ui.apiStatusText.textContent = "Testing lobby server…";
  }
}

function setBackendStatusPill(el, text, state) {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("online", state === "online");
  el.classList.toggle("offline", state === "offline");
}

// ---------- Splash / boot ----------
function exitSplash() {
  clearTimeout(splashTimer);
  if (currentScreen !== "screenSplash") return;
  if (window.__paInviteCode) {
    showScreen("screenJoinRoom");
    showToast(`Invite code ${window.__paInviteCode} ready — enter your name and join`, 3200);
  } else {
    showScreen("screenMain");
  }
}

function bootUi() {
  applyControlsSettings();
  applyAudioSettings();
  syncSettingsUI();
  updateMusicButton();

  if (document.body.dataset.gameBooting === "1" || emulatorBooted) {
    closeUiLayerForGameplay();
    return;
  }

  showScreen("screenSplash");
  ensureBackendProbe();
  splashTimer = setTimeout(exitSplash, 1500);
}

if (ui.screenSplash) {
  ui.screenSplash.addEventListener("click", exitSplash);
}

// ---------- Main menu ----------
async function refreshMainScreen() {
  const saved = await idbGet(KEY_SAVED);
  if (ui.mainRomInfo) {
    ui.mainRomInfo.textContent = saved
      ? `Last loaded: ${saved.title || saved.name} · ${String(saved.core || "gba").toUpperCase()} · ${formatBytes(saved.size || saved.buffer?.byteLength || 0)}`
      : "No game loaded yet";
  }
  if (ui.btnMainResume) ui.btnMainResume.hidden = !saved?.buffer;
}

async function resumeSavedRom() {
  const saved = await idbGet(KEY_SAVED);
  if (!saved?.buffer) {
    showToast("Saved ROM missing — choose a file");
    refreshMainScreen();
    return;
  }
  await launchRom(saved.name, saved.buffer, saved);
}

ui.btnMenuSingle?.addEventListener("click", () => {
  uiAudio.play("confirm");
  showScreen(null);
  if (!emulatorBooted) {
    els.launcher.hidden = false;
    els.romBadge.hidden = true;
  }
});

ui.btnMainResume?.addEventListener("click", () => {
  uiAudio.play("confirm");
  resumeSavedRom();
});

ui.btnMainMusic?.addEventListener("click", () => {
  uiAudio.ensure();
  const a = settingsStore.data.audio;
  if (!a.muted && a.music > 0) {
    settingsStore.setAudio({ music: 0 });
  } else {
    settingsStore.setAudio({ music: 0.3, muted: false });
    uiAudio.startMusic();
  }
  uiAudio.play("toggle");
  updateMusicButton();
});

ui.btnMenuMultiplayer?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenMultiplayer"); });
ui.btnMenuSettings?.addEventListener("click", () => { uiAudio.play("nav"); settingsReturn = "screenMain"; showScreen("screenSettings"); });
ui.btnMenuProfile?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenProfile"); });

ui.btnLauncherBack?.addEventListener("click", () => {
  if (lobbyState.started) {
    showToast("Pick a ROM to start the online match");
    return;
  }
  uiAudio.play("back");
  showScreen("screenMain");
});

// ---------- Generic back buttons ----------
document.querySelectorAll("[data-back]").forEach((btn) => {
  btn.addEventListener("click", () => {
    uiAudio.play("back");
    showScreen(btn.dataset.back === "main" ? "screenMain" : "screenMultiplayer");
  });
});

// ---------- Multiplayer hub ----------
ui.btnHubCreate?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenCreateRoom"); });
ui.btnHubJoin?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenJoinRoom"); });
ui.btnHubPublic?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenPublicRooms"); });
ui.btnHubFriends?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenFriends"); });
ui.btnHubProfile?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenProfile"); });
ui.btnHubHistory?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenHistory"); });
ui.btnOpenDirectP2P?.addEventListener("click", () => {
  uiAudio.play("nav");
  showScreen(null);
  openOnlineModal("host");
});

function prefillNameInputs() {
  const name = settingsStore.data.profile.name || "Player";
  if (ui.createName && !ui.createName.value) ui.createName.value = name;
  if (ui.joinName && !ui.joinName.value) ui.joinName.value = name;
}

// ---------- Create room form ----------
let createVisibility = "public";

ui.createVisibility?.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    createVisibility = chip.dataset.vis === "private" ? "private" : "public";
    ui.createVisibility.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
    if (ui.createVisHint) {
      ui.createVisHint.textContent = createVisibility === "public"
        ? "Public rooms appear in the public room browser."
        : "Private rooms stay hidden — share the code and password directly.";
    }
    uiAudio.play("toggle");
  });
});

function showCreateError(msg) {
  if (!ui.createError) return;
  ui.createError.textContent = msg;
  ui.createError.hidden = !msg;
}

function showJoinError(msg) {
  if (!ui.joinRoomError) return;
  ui.joinRoomError.textContent = msg;
  ui.joinRoomError.hidden = !msg;
}

function showLoading(text) {
  if (ui.loadingText) ui.loadingText.textContent = text;
  showScreen("screenLoading");
}

function makeVirtualRoom({ title, core, mode, isPublic, hasPassword, isHost }) {
  const profile = settingsStore.data.profile;
  if (isHost) {
    return {
      code: lobbyState.code,
      host: { name: profile.name, color: profile.color, ready: true, connected: true },
      guest: null,
      isPublic,
      hasPassword,
      mode,
      core,
      title,
      status: "waiting",
    };
  }
  return {
    code: lobbyState.code,
    host: { name: "Host", color: "#e9c46a", ready: true, connected: true },
    guest: { name: profile.name, color: profile.color, ready: false, connected: true },
    isPublic: false,
    hasPassword: false,
    mode,
    core,
    title,
    status: "waiting",
  };
}

async function handleCreateRoomNow() {
  showCreateError("");
  const name = (ui.createName?.value || "").trim().slice(0, 20) || settingsStore.data.profile.name || "Player";
  const mode = ui.createMode?.value || "coop";
  const isPublic = createVisibility === "public";
  const password = (ui.createPassword?.value || "").trim().slice(0, 32);
  if (!isPublic && !password) {
    showCreateError("Set a password for a private room, or switch to Public.");
    uiAudio.play("error");
    return;
  }
  if (ui.btnCreateRoomNow) ui.btnCreateRoomNow.disabled = true;
  try {
    settingsStore.setProfile({ name });
    showLoading("Creating room…");
    const online = await backend.probe(true);
    updateBackendIndicators();
    let room = null;
    let fallback = false;
    if (online) {
      try {
        await backend.ensureSession(name);
        room = await backend.createRoom({
          isPublic,
          password,
          mode,
          core: currentCore || "gba",
          title: currentTitle || "Waiting for ROM…",
        });
      } catch (err) {
        console.warn("[lobby] backend create failed", err);
        fallback = true;
      }
    } else {
      fallback = true;
    }
    const code = room?.code || makeRoomCode();
    Object.assign(lobbyState, {
      code,
      isHost: true,
      ready: true,
      joined: true,
      fallback,
      started: false,
      mode,
      peerGuest: null,
      room: room || makeVirtualRoom({ title: currentTitle || "Waiting for ROM…", core: currentCore || "gba", mode, isPublic, hasPassword: !!password, isHost: true }),
    });
    bumpStat("hosted");
    setOnlineMode(mode);
    showScreen("screenLobby");
    renderLobby();

    if (!fallback) {
      try {
        await backend.connectSocket();
        backend.subscribeRoom(code);
      } catch (err) {
        console.warn("[lobby] socket unavailable", err);
      }
    } else {
      setLobbyStatus("Server offline — direct P2P room");
    }

    createHostRoom(code, {
      onOpen: () => { if (lobbyState.code === code) setLobbyStatus(lobbyState.fallback ? "Direct P2P room live" : "Room live — waiting for player…"); },
      onGuest: () => { if (lobbyState.code === code) { setLobbyStatus("Player connected"); renderLobby(); } },
      onGuestLeft: () => {
        if (lobbyState.code !== code) return;
        if (lobbyState.fallback) {
          lobbyState.peerGuest = null;
          if (lobbyState.room) lobbyState.room.guest = null;
        }
        setLobbyStatus("Player left — waiting…");
        renderLobby();
      },
      onError: (msg) => {
        if (lobbyState.code !== code) return;
        setLobbyStatus(`Peer error: ${msg}`, true);
      },
    }).catch(() => {});
  } catch (err) {
    showScreen("screenCreateRoom");
    showCreateError(err.message || "Could not create room");
    uiAudio.play("error");
  } finally {
    if (ui.btnCreateRoomNow) ui.btnCreateRoomNow.disabled = false;
  }
}

ui.btnCreateRoomNow?.addEventListener("click", handleCreateRoomNow);

// ---------- Join room ----------
async function attemptJoinRoom(codeInput, passwordInput, nameInput) {
  const code = String(codeInput || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  if (code.length !== 4) throw new Error("Enter the 4-character room code.");
  const password = String(passwordInput || "").trim().slice(0, 32);
  const name = String(nameInput || "").trim().slice(0, 20) || settingsStore.data.profile.name || "Player";
  settingsStore.setProfile({ name });
  showLoading("Joining room…");
  const online = await backend.probe(true);
  updateBackendIndicators();
  let room = null;
  let fallback = !online;
  if (online) {
    await backend.ensureSession(name);
    room = await backend.joinRoom(code, password);
  }
  Object.assign(lobbyState, {
    code,
    isHost: false,
    ready: false,
    joined: true,
    fallback,
    started: false,
    mode: room?.mode || "coop",
    peerGuest: null,
    room: room || makeVirtualRoom({ title: "Direct P2P Room", core: currentCore || "gba", mode: "coop", isPublic: false, hasPassword: false, isHost: false }),
  });
  setOnlineMode(lobbyState.mode);
  showScreen("screenLobby");
  renderLobby();
  if (!fallback) {
    try {
      await backend.connectSocket();
      backend.subscribeRoom(code);
    } catch (err) {
      console.warn("[lobby] socket unavailable", err);
    }
  } else {
    setLobbyStatus("Server offline — connecting directly…");
  }
  joinHostRoom(code, {
    onOpen: () => {
      if (lobbyState.code !== code) return;
      setLobbyStatus(lobbyState.fallback ? "Direct P2P connected" : "Connected — ready up!");
      renderLobby();
    },
    onMeta: (msg) => {
      if (lobbyState.code !== code || !lobbyState.room) return;
      lobbyState.room.title = msg.title || lobbyState.room.title;
      lobbyState.room.core = msg.core || lobbyState.room.core;
      lobbyState.room.mode = msg.mode || lobbyState.room.mode;
      if (currentScreen === "screenLobby") renderLobby();
    },
    onError: (msg) => {
      if (lobbyState.code !== code) return;
      setLobbyStatus(`Connection error: ${msg}`, true);
      if (currentScreen === "screenLobby") renderLobby();
    },
  }).catch(() => {});
}

async function handleJoinRoomNow() {
  showJoinError("");
  const source = "screenJoinRoom";
  try {
    await attemptJoinRoom(ui.joinRoomCode?.value, ui.joinRoomPassword?.value, ui.joinName?.value);
  } catch (err) {
    showScreen(source);
    showJoinError(err.message || "Could not join room.");
    uiAudio.play("error");
  }
}

ui.btnJoinRoomNow?.addEventListener("click", handleJoinRoomNow);
ui.joinRoomCode?.addEventListener("keydown", (e) => { if (e.key === "Enter") handleJoinRoomNow(); });
ui.joinRoomPassword?.addEventListener("keydown", (e) => { if (e.key === "Enter") handleJoinRoomNow(); });
ui.btnJoinBrowsePublic?.addEventListener("click", () => { uiAudio.play("nav"); showScreen("screenPublicRooms"); });

// ---------- Public rooms ----------
async function loadPublicRooms() {
  if (ui.btnRefreshPublic) ui.btnRefreshPublic.disabled = true;
  publicRoomsCache = [];
  if (ui.publicRoomsList) ui.publicRoomsList.innerHTML = "";
  if (ui.publicRoomsEmpty) ui.publicRoomsEmpty.hidden = true;
  try {
    const online = await backend.probe(true);
    updateBackendIndicators();
    if (!online) {
      if (ui.publicRoomsEmpty) {
        ui.publicRoomsEmpty.textContent = "Lobby server offline — use Join Room with a code for direct P2P.";
        ui.publicRoomsEmpty.hidden = false;
      }
      return;
    }
    publicRoomsCache = await backend.fetchPublicRooms();
    renderPublicRooms();
  } catch (err) {
    if (ui.publicRoomsEmpty) {
      ui.publicRoomsEmpty.textContent = `Could not load rooms: ${err.message}`;
      ui.publicRoomsEmpty.hidden = false;
    }
  } finally {
    if (ui.btnRefreshPublic) ui.btnRefreshPublic.disabled = false;
  }
}

function renderPublicRooms() {
  if (!ui.publicRoomsList) return;
  ui.publicRoomsList.innerHTML = "";
  ui.publicRoomsEmpty.hidden = publicRoomsCache.length > 0;
  if (publicRoomsCache.length === 0) {
    ui.publicRoomsEmpty.textContent = "No public rooms right now. Create one from the Multiplayer menu.";
    return;
  }
  for (const room of publicRoomsCache) {
    const card = document.createElement("div");
    card.className = "room-card";

    const main = document.createElement("div");
    main.className = "room-card-main";
    const title = document.createElement("strong");
    title.textContent = `${room.title || "Room"} · ${room.code}`;
    const meta = document.createElement("span");
    meta.className = "room-meta";
    meta.textContent = `${room.host?.name || "Host"} · ${lobbyModeLabel(room.mode)} · ${String(room.core || "gba").toUpperCase()}${room.hasPassword ? " · password" : ""}`;
    main.append(title, meta);
    card.appendChild(main);

    const controls = document.createElement("div");
    controls.className = "inline-form";
    let pwInput = null;
    if (room.hasPassword) {
      pwInput = document.createElement("input");
      pwInput.type = "password";
      pwInput.maxLength = 32;
      pwInput.placeholder = "Password";
      pwInput.className = "text-input room-password";
      controls.appendChild(pwInput);
    }
    const joinBtn = document.createElement("button");
    joinBtn.type = "button";
    joinBtn.className = "btn btn-primary btn-sm";
    joinBtn.textContent = "Join";
    joinBtn.addEventListener("click", async () => {
      joinBtn.disabled = true;
      try {
        await attemptJoinRoom(room.code, pwInput?.value || "", settingsStore.data.profile.name);
      } catch (err) {
        joinBtn.disabled = false;
        showToast(err.message || "Could not join room", 3000);
        uiAudio.play("error");
      }
    });
    controls.appendChild(joinBtn);
    card.appendChild(controls);
    ui.publicRoomsList.appendChild(card);
  }
}

ui.btnRefreshPublic?.addEventListener("click", () => { uiAudio.play("nav"); loadPublicRooms(); });

// ---------- Lobby ----------
function setLobbyStatus(text, isError = false) {
  if (!ui.lobbyNetStatus) return;
  ui.lobbyNetStatus.textContent = text;
  ui.lobbyNetStatus.classList.toggle("offline", !!isError);
}

function handleHostPeerLobby(msg) {
  if (!lobbyState.isHost || !lobbyState.fallback) return;
  const name = String(msg.name || "Guest").slice(0, 20);
  lobbyState.peerGuest = { name, ready: !!msg.ready };
  if (lobbyState.room) {
    lobbyState.room.guest = { name, color: "#81b29a", ready: !!msg.ready, connected: true };
  }
  renderLobby();
}

function renderLobby() {
  if (!ui.lobbyPlayers) return;
  const ls = lobbyState;
  const room = ls.room;
  if (!ls.joined) return;

  if (ui.lobbyRoomCode) ui.lobbyRoomCode.textContent = ls.code || "----";
  if (ui.lobbyRole) ui.lobbyRole.textContent = ls.isHost ? (ls.fallback ? "Hosting direct P2P lobby" : "Hosting lobby") : "Guest player";
  if (ui.lobbySettings) {
    const title = room?.title || currentTitle || "Game";
    const core = String(room?.core || currentCore || "gba").toUpperCase();
    const mode = room?.mode || ls.mode || "coop";
    const vis = room ? `${room.isPublic ? "Public" : "Private"}${room.hasPassword ? " · password" : ""}` : "";
    const game = gameStarted ? ` · ${currentTitle || title}` : "";
    ui.lobbySettings.textContent = `${title} · ${core} · ${lobbyModeLabel(mode)}${vis ? ` · ${vis}` : ""}${game && title === "Waiting for ROM…" ? game : ""}`;
  }
  if (ui.lobbyMeta) {
    ui.lobbyMeta.textContent = ls.fallback
      ? "Direct P2P mode — no lobby server needed"
      : "Share the code or invite link with a friend";
  }

  const players = [];
  if (ls.isHost) {
    players.push({
      role: "Host",
      name: room?.host?.name || settingsStore.data.profile.name,
      color: room?.host?.color || settingsStore.data.profile.color,
      ready: true,
      connected: true,
    });
    const guest = room?.guest || (ls.peerGuest ? { ...ls.peerGuest, color: "#81b29a", connected: true } : null);
    if (guest) {
      players.push({
        role: "Guest",
        name: guest.name,
        color: guest.color || "#81b29a",
        ready: !!guest.ready,
        connected: guest.connected !== false,
      });
    }
  } else {
    players.push({
      role: "Host",
      name: room?.host?.name || "Host",
      color: room?.host?.color || "#e9c46a",
      ready: true,
      connected: true,
    });
    players.push({
      role: "You · Guest",
      name: settingsStore.data.profile.name,
      color: settingsStore.data.profile.color,
      ready: ls.ready,
      connected: true,
    });
  }

  ui.lobbyPlayers.innerHTML = "";
  for (const p of players) {
    const row = document.createElement("div");
    row.className = "lobby-player";
    const dot = document.createElement("span");
    dot.className = "player-dot";
    dot.style.background = p.color;
    dot.textContent = (p.name || "?").trim().charAt(0).toUpperCase() || "?";
    const info = document.createElement("div");
    info.className = "lobby-player-info";
    const strong = document.createElement("strong");
    strong.textContent = p.name;
    const sub = document.createElement("span");
    sub.textContent = `${p.role}${p.connected ? "" : " · reconnecting…"}`;
    info.append(strong, sub);
    const badge = document.createElement("span");
    badge.className = `ready-badge${p.ready ? " ready" : ""}`;
    badge.textContent = p.ready ? "READY" : "NOT READY";
    row.append(dot, info, badge);
    ui.lobbyPlayers.appendChild(row);
  }
  if (ls.isHost && !players.some((p) => p.role === "Guest")) {
    const empty = document.createElement("div");
    empty.className = "lobby-player empty";
    const info = document.createElement("div");
    info.className = "lobby-player-info";
    const strong = document.createElement("strong");
    strong.textContent = "Waiting for Player 2…";
    const sub = document.createElement("span");
    sub.textContent = "They join with your room code";
    info.append(strong, sub);
    empty.appendChild(info);
    ui.lobbyPlayers.appendChild(empty);
  }

  const guest = players.find((p) => p.role === "Guest" || p.role.includes("Guest"));
  const peerOpen = !!net.conn?.open;
  const canStart = ls.isHost && !!guest && guest.ready && peerOpen;

  if (ui.btnLobbyReady) {
    ui.btnLobbyReady.hidden = ls.isHost;
    ui.btnLobbyReady.textContent = ls.ready ? "Cancel Ready" : "I'm Ready";
    ui.btnLobbyReady.classList.toggle("btn-primary", ls.ready);
    ui.btnLobbyReady.classList.toggle("btn-secondary", !ls.ready);
  }
  if (ui.btnLobbyStart) {
    ui.btnLobbyStart.hidden = !ls.isHost;
    ui.btnLobbyStart.disabled = !canStart;
  }
  if (ui.btnLobbyLoadRom) {
    ui.btnLobbyLoadRom.hidden = !ls.isHost || gameStarted;
  }
  if (ui.lobbyHint) {
    if (ls.isHost) {
      if (!guest) ui.lobbyHint.textContent = "Copy the invite link and send it to your rival. Once they join, they can ready up.";
      else if (!peerOpen) ui.lobbyHint.textContent = "Player joined — connecting the live stream…";
      else if (!guest.ready) ui.lobbyHint.textContent = `Waiting for ${guest.name} to ready up…`;
      else ui.lobbyHint.textContent = "All set — start the match!";
    } else {
      ui.lobbyHint.textContent = ls.ready
        ? "Ready — waiting for the host to start the match."
        : "Tap I'm Ready when you're set. The host starts the match.";
    }
  }
  if (ui.lobbyPing) {
    const hostPing = els.hostPing && !els.hostPing.hidden ? els.hostPing.textContent : "";
    const joinPing = els.joinPing && !els.joinPing.hidden ? els.joinPing.textContent : "";
    const backendPing = backend.rttMs ? `${backend.rttMs} ms` : "";
    const ping = [backendPing && `Lobby ${backendPing}`, hostPing || joinPing].filter(Boolean).join(" · ");
    ui.lobbyPing.textContent = ping ? `Latency: ${ping}` : "";
  }
}

function toggleGuestReady() {
  const next = !lobbyState.ready;
  lobbyState.ready = next;
  if (!lobbyState.fallback) {
    backend.sendReady(lobbyState.code, next);
    backend.setReady(lobbyState.code, next).catch(() => {});
  } else if (net.conn?.open) {
    net.conn.send({ t: "lobby", name: settingsStore.data.profile.name, ready: next });
  }
  if (next) recordLobbyReadyMarker();
  uiAudio.play(next ? "confirm" : "back");
  renderLobby();
}

function recordLobbyReadyMarker() {
  if (!lobbyState.room?.guest) return;
  lobbyState.room.guest.ready = true;
}

ui.btnLobbyLoadRom?.addEventListener("click", () => {
  uiAudio.play("nav");
  els.romInput.click();
});

ui.btnLobbyReady?.addEventListener("click", toggleGuestReady);

ui.btnLobbyStart?.addEventListener("click", async () => {
  if (!lobbyState.isHost) return;
  ui.btnLobbyStart.disabled = true;
  try {
    if (!lobbyState.fallback) {
      await backend.startMatch(lobbyState.code);
      // WS room.started normally calls startLobbyMatch; fall back if the socket lags.
      if (!lobbyState.started) startLobbyMatch();
    } else {
      startLobbyMatch();
    }
  } catch (err) {
    setLobbyStatus(err.message || "Could not start match", true);
    uiAudio.play("error");
    ui.btnLobbyStart.disabled = false;
  }
});

async function leaveLobby() {
  uiAudio.stopMusic();
  const ls = lobbyState;
  const code = ls.code;
  const wasHost = ls.isHost;
  if (code) {
    if (!ls.fallback) {
      try {
        if (wasHost) await backend.closeRoom(code);
        else await backend.leaveRoom(code);
      } catch { /* room may already be gone */ }
    } else if (wasHost && net.conn?.open) {
      try { net.conn.send({ t: "closed" }); } catch { /* ignore */ }
    }
  }
  resetLobbyState();
  backend.subscribeRoom("");
  destroyOnlineSession();
  uiAudio.play("back");
  showScreen("screenMultiplayer");
}

function resetLobbyState() {
  Object.assign(lobbyState, {
    code: "",
    isHost: false,
    room: null,
    ready: false,
    joined: false,
    fallback: false,
    started: false,
    mode: "coop",
    peerGuest: null,
  });
}

ui.btnLobbyBack?.addEventListener("click", leaveLobby);
ui.btnLobbyLeave?.addEventListener("click", leaveLobby);

ui.btnLobbyCopyCode?.addEventListener("click", async () => {
  if (!lobbyState.code) return;
  try {
    await navigator.clipboard.writeText(lobbyState.code);
    showToast(`Copied room code ${lobbyState.code}`);
  } catch {
    showToast(`Room code: ${lobbyState.code}`, 3000);
  }
});

ui.btnLobbyCopyLink?.addEventListener("click", async () => {
  if (!lobbyState.code) return;
  const link = `${location.origin}${location.pathname}#room=${lobbyState.code}`;
  try {
    await navigator.clipboard.writeText(link);
    showToast("Invite link copied!");
  } catch {
    showToast(link, 3500);
  }
});

function startLobbyMatch() {
  if (!lobbyState.joined || lobbyState.started) return;
  lobbyState.started = true;
  const room = lobbyState.room;
  const players = [
    room?.host?.name || (lobbyState.isHost ? settingsStore.data.profile.name : "Host"),
    room?.guest?.name || (!lobbyState.isHost ? settingsStore.data.profile.name : "Guest"),
  ];
  recordLocalMatch({
    title: room?.title || currentTitle || "Online match",
    core: room?.core || currentCore || "gba",
    mode: room?.mode || lobbyState.mode || "coop",
    players,
  });
  closeUiLayerForGameplay();
  uiAudio.play("start");
  showToast("Match started!", 1800);
  if (lobbyState.isHost && net.conn?.open) {
    if (lobbyState.fallback) {
      try { net.conn.send({ t: "started" }); } catch { /* ignore */ }
    }
    sendHostMeta();
    if (gameStarted) startHostMediaStream(net.conn.peer);
  }
}

function updateLobbyFromRom(info) {
  if (!lobbyState.joined || !lobbyState.isHost) return;
  if (lobbyState.room) {
    lobbyState.room.title = info.title || lobbyState.room.title;
    lobbyState.room.core = info.core || lobbyState.room.core;
  }
  if (currentScreen === "screenLobby") renderLobby();
  if (!lobbyState.fallback && lobbyState.code) {
    backend.updateRoomMeta(lobbyState.code, {
      title: info.title || "Game",
      core: info.core || "gba",
      mode: lobbyState.mode,
    }).catch(() => {});
  }
}

backend.on("status", () => updateBackendIndicators());
backend.on("room", (room) => {
  if (!lobbyState.code || room.code !== lobbyState.code) return;
  lobbyState.room = room;
  if (!lobbyState.isHost && lobbyState.room.guest && lobbyState.room.guest.ready && lobbyState.ready === false) {
    // keep local ready in sync with server state if changed elsewhere
  }
  if (currentScreen === "screenLobby") renderLobby();
});
backend.on("started", (msg) => {
  if (msg.code === lobbyState.code) startLobbyMatch();
});
backend.on("closed", (msg) => {
  if (msg.code !== lobbyState.code || !lobbyState.joined) return;
  if (currentScreen === "screenLobby") {
    showToast("Room closed by host");
    resetLobbyState();
    backend.subscribeRoom("");
    destroyOnlineSession();
    showScreen("screenMultiplayer");
  }
});
backend.on("error", (err) => {
  if (currentScreen === "screenLobby" && lobbyState.joined) setLobbyStatus(err, true);
});

// Poll latency readout while lobby is visible.
setInterval(() => {
  if (currentScreen === "screenLobby") renderLobby();
}, 1200);

// ---------- Friends (local) ----------
function getFriends() {
  return readLS(FRIENDS_KEY, []);
}

function renderFriends() {
  if (!ui.friendsList) return;
  const friends = getFriends();
  ui.friendsList.innerHTML = "";
  ui.friendsEmpty.hidden = friends.length > 0;
  for (const name of friends) {
    const card = document.createElement("div");
    card.className = "friend-card";
    const info = document.createElement("div");
    info.className = "room-card-main";
    const strong = document.createElement("strong");
    strong.textContent = name;
    const meta = document.createElement("span");
    meta.className = "room-meta";
    meta.textContent = "Saved rival / co-op partner";
    info.append(strong, meta);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn-danger-outline btn-sm";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      const next = getFriends().filter((f) => f !== name);
      writeLS(FRIENDS_KEY, next);
      uiAudio.play("back");
      renderFriends();
    });
    card.append(info, remove);
    ui.friendsList.appendChild(card);
  }
}

ui.btnAddFriend?.addEventListener("click", () => {
  const name = String(ui.friendNameInput?.value || "").trim().slice(0, 20);
  if (!name) return;
  const friends = getFriends();
  if (!friends.includes(name)) friends.push(name);
  writeLS(FRIENDS_KEY, friends);
  ui.friendNameInput.value = "";
  uiAudio.play("confirm");
  showToast(`Saved ${name} to friends`);
  renderFriends();
});

// ---------- Profile & history ----------
function mergeHistories(local, remote) {
  const seen = new Set();
  const out = [];
  for (const m of remote) {
    const key = `${m.title}|${(m.players || []).join("|")}|${Math.round((m.startedAt || 0) / 120000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: m.title || "Online match",
      core: m.core || "gba",
      mode: m.mode || "coop",
      players: m.players || [],
      at: m.startedAt || Date.now(),
    });
  }
  for (const m of local) {
    const key = `${m.title}|${(m.players || []).join("|")}|${Math.round((m.at || 0) / 120000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out.sort((a, b) => (b.at || 0) - (a.at || 0));
}

function historyCard(item) {
  const card = document.createElement("div");
  card.className = "history-card";
  const main = document.createElement("div");
  main.className = "history-card-main";
  const strong = document.createElement("strong");
  strong.textContent = item.title || "Match";
  const meta = document.createElement("span");
  meta.className = "room-meta";
  const when = item.at ? new Date(item.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  const who = (item.players || []).filter(Boolean).join(" vs ");
  meta.textContent = [who, lobbyModeLabel(item.mode), String(item.core || "gba").toUpperCase(), when].filter(Boolean).join(" · ");
  main.append(strong, meta);
  card.appendChild(main);
  return card;
}

function paintHistoryList(listEl, emptyEl, items) {
  if (!listEl) return;
  listEl.innerHTML = "";
  if (emptyEl) emptyEl.hidden = items.length > 0;
  for (const item of items.slice(0, 30)) listEl.appendChild(historyCard(item));
}

async function fetchAllHistory() {
  const local = readLS(HISTORY_KEY, []);
  let remote = [];
  if (backend.online) {
    try {
      await backend.ensureSession(settingsStore.data.profile.name);
      remote = await backend.getHistory();
    } catch { /* offline fallback already covered */ }
  }
  return mergeHistories(local, remote);
}

async function renderProfileScreen() {
  const p = settingsStore.data.profile;
  if (ui.profName) ui.profName.value = p.name;
  profileColorDraft = p.color;
  if (ui.profileAvatar) {
    ui.profileAvatar.textContent = (p.name || "P").trim().charAt(0).toUpperCase() || "P";
    ui.profileAvatar.style.background = p.color;
  }
  if (ui.profColors) {
    ui.profColors.innerHTML = "";
    for (const color of COLOR_CHOICES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `color-swatch${color === profileColorDraft ? " active" : ""}`;
      btn.style.background = color;
      btn.setAttribute("aria-label", `Accent color ${color}`);
      btn.addEventListener("click", () => {
        profileColorDraft = color;
        ui.profColors.querySelectorAll(".color-swatch").forEach((s) => s.classList.remove("active"));
        btn.classList.add("active");
        if (ui.profileAvatar) ui.profileAvatar.style.background = color;
      });
      ui.profColors.appendChild(btn);
    }
  }
  const stats = getStats();
  if (ui.statMatches) ui.statMatches.textContent = String(stats.matches || 0);
  if (ui.statRoomsHosted) ui.statRoomsHosted.textContent = String(stats.hosted || 0);
  if (ui.statGames) ui.statGames.textContent = String(stats.games || 0);
  paintHistoryList(ui.profileHistory, ui.profileHistoryEmpty, readLS(HISTORY_KEY, []));
  updateBackendIndicators();
  const items = await fetchAllHistory();
  if (currentScreen === "screenProfile") paintHistoryList(ui.profileHistory, ui.profileHistoryEmpty, items);
}

async function renderFullHistory() {
  paintHistoryList(ui.fullHistoryList, ui.fullHistoryEmpty, readLS(HISTORY_KEY, []));
  const items = await fetchAllHistory();
  if (currentScreen === "screenHistory") paintHistoryList(ui.fullHistoryList, ui.fullHistoryEmpty, items);
}

ui.btnSaveProfile?.addEventListener("click", async () => {
  const name = String(ui.profName?.value || "").trim().slice(0, 20) || settingsStore.data.profile.name || "Player";
  settingsStore.setProfile({ name, color: profileColorDraft });
  uiAudio.play("confirm");
  showToast("Profile saved");
  if (backend.online) {
    try {
      await backend.ensureSession(name);
    } catch { /* keep local profile */ }
  }
  renderProfileScreen();
  updateBackendIndicators();
});

// ---------- Settings UI ----------
function formatSliderValue(key, val) {
  if (["master", "game", "ui", "music", "scanlines", "grid", "bloom", "vignette", "saturation", "sharpen", "padOpacity"].includes(key)) {
    return `${Math.round(val * 100)}%`;
  }
  if (["curvature", "warmth", "padScale"].includes(key)) return Number(val).toFixed(2);
  return Number(val).toFixed(2);
}

function syncSettingsUI() {
  if (!ui.gfxPresets) return;
  const g = settingsStore.data.graphics;
  const a = settingsStore.data.audio;
  const c = settingsStore.data.controls;

  ui.gfxPresets.querySelectorAll(".chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.gfxPreset === g.preset);
  });
  if (ui.gfxShader) ui.gfxShader.value = g.shader;

  document.querySelectorAll("[data-gfx]").forEach((input) => {
    const key = input.dataset.gfx;
    const val = g[key];
    if (val === undefined) return;
    if (document.activeElement !== input || Number(input.value) !== Number(val)) input.value = val;
    const out = input.parentElement?.querySelector("output");
    if (out) out.textContent = formatSliderValue(key, val);
  });

  document.querySelectorAll("[data-aud]").forEach((input) => {
    const key = input.dataset.aud;
    const val = a[key];
    if (val === undefined) return;
    if (document.activeElement !== input) input.value = val;
    const out = input.parentElement?.querySelector("output");
    if (out) out.textContent = formatSliderValue(key, val);
  });
  if (ui.chkAudioMuted) ui.chkAudioMuted.checked = a.muted;

  document.querySelectorAll("[data-ctl]").forEach((input) => {
    const key = input.dataset.ctl;
    const val = c[key];
    if (val === undefined) return;
    if (document.activeElement !== input) input.value = val;
    const out = input.parentElement?.querySelector("output");
    if (out) out.textContent = formatSliderValue(key, val);
  });
  if (ui.chkHaptics) ui.chkHaptics.checked = c.haptics;
  if (ui.apiBaseInput) ui.apiBaseInput.value = settingsStore.data.network.apiBase;
  updateMusicButton();
}

ui.gfxPresets?.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const preset = chip.dataset.gfxPreset;
    settingsStore.setGraphicsPreset(preset);
    uiAudio.play("toggle");
    if (ui.gfxPresetHint) {
      if (preset === "custom") ui.gfxPresetHint.textContent = "Custom profile — drag any slider or pick a shader to tune it live.";
      else if (preset === "off") ui.gfxPresetHint.textContent = "Raw emulator output — zero post-processing.";
      else ui.gfxPresetHint.textContent = "GPU post-FX overlay for the 2D emulator canvas — sharp scaling, LCD/CRT shading and color grading.";
    }
  });
});

ui.gfxShader?.addEventListener("change", () => {
  settingsStore.setGraphicsCustom({ shader: ui.gfxShader.value });
  uiAudio.play("toggle");
});

document.querySelectorAll("[data-gfx]").forEach((input) => {
  input.addEventListener("input", () => {
    const key = input.dataset.gfx;
    const val = parseFloat(input.value);
    const out = input.parentElement?.querySelector("output");
    if (out) out.textContent = formatSliderValue(key, val);
    settingsStore.setGraphicsCustom({ [key]: val });
  });
});

document.querySelectorAll("[data-aud]").forEach((input) => {
  input.addEventListener("input", () => {
    const key = input.dataset.aud;
    const val = parseFloat(input.value);
    const out = input.parentElement?.querySelector("output");
    if (out) out.textContent = formatSliderValue(key, val);
    if (key === "ui") uiAudio.play("toggle");
    settingsStore.setAudio({ [key]: val });
  });
});

document.querySelectorAll("[data-ctl]").forEach((input) => {
  input.addEventListener("input", () => {
    const key = input.dataset.ctl;
    const val = parseFloat(input.value);
    const out = input.parentElement?.querySelector("output");
    if (out) out.textContent = formatSliderValue(key, val);
    settingsStore.setControls({ [key]: val });
  });
});

ui.chkAudioMuted?.addEventListener("change", () => {
  settingsStore.setAudio({ muted: !!ui.chkAudioMuted.checked });
  uiAudio.play("toggle");
});

ui.chkHaptics?.addEventListener("change", () => {
  settingsStore.setControls({ haptics: !!ui.chkHaptics.checked });
  if (ui.chkHaptics.checked) haptic(10);
});

ui.btnResetGraphics?.addEventListener("click", () => {
  settingsStore.reset("graphics");
  uiAudio.play("confirm");
  syncSettingsUI();
});

ui.btnResetAudio?.addEventListener("click", () => {
  settingsStore.reset("audio");
  uiAudio.play("confirm");
  syncSettingsUI();
});

document.querySelectorAll("[data-settings-tab]").forEach((tab) => {
  tab.addEventListener("click", () => {
    const name = tab.dataset.settingsTab;
    document.querySelectorAll("[data-settings-tab]").forEach((t) => t.classList.toggle("active", t === tab));
    const map = { graphics: "tabGraphics", audio: "tabAudio", controls: "tabControls", network: "tabNetwork" };
    for (const [key, id] of Object.entries(map)) {
      const panel = $id(id);
      if (panel) panel.hidden = key !== name;
    }
    uiAudio.play("nav");
  });
});

ui.btnApplyApi?.addEventListener("click", async () => {
  const value = String(ui.apiBaseInput?.value || "").trim().replace(/\/+$/, "");
  settingsStore.setNetwork({ apiBase: value });
  backend.probed = false;
  backend.disconnect();
  uiAudio.play("confirm");
  await ensureBackendProbe(true);
  showToast(backend.online ? "Backend connected" : "Backend not reachable", 2400);
});

ui.btnResetApi?.addEventListener("click", async () => {
  settingsStore.setNetwork({ apiBase: "" });
  if (ui.apiBaseInput) ui.apiBaseInput.value = "";
  backend.probed = false;
  backend.disconnect();
  uiAudio.play("back");
  await ensureBackendProbe(true);
  showToast(backend.online ? "Using same-origin backend" : "No same-origin backend", 2400);
});

ui.btnSettingsBack?.addEventListener("click", () => {
  uiAudio.play("back");
  showScreen(settingsReturn || "screenMain");
});

// ---------- Pause menu ----------
function openPauseMenu() {
  const guestInSession = net.role === "guest" && !!net.conn?.open;
  if (!gameStarted && !guestInSession) {
    showToast("Load a game first");
    return;
  }
  if (gameStarted) {
    try { window.EJS_emulator?.pause?.(true); } catch { /* ignore */ }
  }
  const guest = guestInSession;
  if (ui.btnPauseSave) ui.btnPauseSave.hidden = guest;
  if (ui.btnPauseLoad) ui.btnPauseLoad.hidden = guest;
  if (ui.btnPauseRestart) ui.btnPauseRestart.hidden = guest;
  if (guest && ui.pauseTitle) ui.pauseTitle.textContent = "Online Session";
  showScreen("screenPause");
}

function closePauseMenu(resume = true) {
  if (resume) {
    try { window.EJS_emulator?.play?.(true); } catch { /* ignore */ }
  }
  showScreen(null);
}

ui.btnMenu?.addEventListener("click", () => {
  uiAudio.play("nav");
  openPauseMenu();
});

ui.btnPauseResume?.addEventListener("click", () => {
  uiAudio.play("confirm");
  closePauseMenu(true);
});

ui.btnPauseSave?.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (gm?.quickSave) showToast(gm.quickSave(1) ? "Quick saved (slot 1)" : "Quick save failed");
});

ui.btnPauseLoad?.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (gm?.quickLoad) {
    gm.quickLoad(1);
    showToast("Loaded state (slot 1)");
  }
});

ui.btnPauseSettings?.addEventListener("click", () => {
  uiAudio.play("nav");
  settingsReturn = "screenPause";
  showScreen("screenSettings");
});

ui.btnPauseRestart?.addEventListener("click", () => {
  const gm = window.EJS_emulator?.gameManager;
  if (!gm?.restart) return;
  gm.restart();
  showToast("Game restarted");
  closePauseMenu(true);
});

ui.btnPauseExit?.addEventListener("click", async () => {
  if (net.role === "guest" && lobbyState.joined) {
    await leaveLobby();
    return;
  }
  if (!gameStarted) return;
  try { window.EJS_emulator?.play?.(true); } catch { /* ignore */ }
  location.hash = "";
  location.reload();
});

// Escape key opens/closes the pause menu when playing locally.
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (net.role === "guest") {
    if (currentScreen === "screenPause") {
      e.preventDefault();
      closePauseMenu(false);
    } else if (!currentScreen && net.conn?.open) {
      e.preventDefault();
      openPauseMenu();
    }
    return;
  }
  if (!gameStarted) return;
  if (currentScreen === "screenPause") {
    e.preventDefault();
    closePauseMenu(true);
  } else if (!currentScreen && !els.onlineModal?.hidden === false) {
    // handled below
  }
});

// ---------- Invite hash changes while the app is open ----------
window.addEventListener("hashchange", () => {
  const m = location.hash.match(/room=([A-Za-z0-9]{4,8})/);
  if (!m) return;
  const code = m[1].toUpperCase().slice(0, 4);
  window.__paInviteCode = code;
  if (ui.joinRoomCode) ui.joinRoomCode.value = code;
  if (gameStarted) return;
  showScreen("screenJoinRoom");
  showToast(`Invite code ${code} ready`, 2400);
});

// ---------- Service worker (offline app shell; never caches ROMs/API) ----------
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => undefined);
  });
}

// ---------- Boot UI ----------
setTimeout(() => {
  bootUi();
  refreshMainScreen();
}, 0);
