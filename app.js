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
  window.EJS_color = "#7c5cff";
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
  const canvas = document.querySelector("#game canvas");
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

async function createHostRoom() {
  destroyOnlineSession();
  els.btnCreateRoom.disabled = true;
  els.btnCreateRoom.textContent = "Starting…";
  try {
    await loadPeerJS();
    const code = makeRoomCode();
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
      });
    });

    peer.on("error", (err) => {
      els.hostDot.className = "dot err";
      els.hostStatusText.textContent = `Connection error: ${err.type || err.message}`;
    });
  } catch (e) {
    showToast(e.message || "Could not start room", 2800);
    destroyOnlineSession();
  } finally {
    els.btnCreateRoom.disabled = false;
    els.btnCreateRoom.textContent = "Create Online Room";
  }
}

async function joinHostRoom(rawCode) {
  const code = (rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length < 4) {
    els.joinError.textContent = "Enter the 4-character room code from P1.";
    els.joinError.hidden = false;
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
        clearInterval(net.pingTimer);
        net.pingTimer = setInterval(() => {
          if (net.conn?.open) net.conn.send({ t: "ping", ts: Date.now() });
        }, 2500);
      });

      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "meta") {
          currentCore = msg.core || "gba";
          applyConsoleLayout(currentCore);
          net.mode = msg.mode || "coop";
          net.activeTurn = msg.activeTurn || 1;
          net.portsSwapped = !!msg.portsSwapped;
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
        destroyOnlineSession();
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
      els.joinError.textContent =
        err.type === "peer-unavailable"
          ? `Room "${code}" not found. Check the code or ask P1 to reopen the room.`
          : `Connection failed (${err.type || "error"}). Verify the room code and Wi-Fi/network.`;
      els.joinError.hidden = false;
    });
  } catch (e) {
    els.joinError.textContent = e.message || "Could not join room.";
    els.joinError.hidden = false;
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
els.btnOpenOnlineLauncher.addEventListener("click", () => openOnlineModal("join"));
els.btnCloseOnline.addEventListener("click", () => { els.onlineModal.hidden = true; });
els.onlineModal.addEventListener("click", (e) => {
  if (e.target === els.onlineModal) els.onlineModal.hidden = true;
});
els.tabHost.addEventListener("click", () => switchOnlineTab("host"));
els.tabJoin.addEventListener("click", () => switchOnlineTab("join"));
els.modeChips.querySelectorAll(".chip").forEach((c) => {
  c.addEventListener("click", () => setOnlineMode(c.dataset.mode));
});

els.btnCreateRoom.addEventListener("click", createHostRoom);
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
  const emu = window.EJS_emulator;
  if (!emu?.setVolume) return;
  isMuted = !isMuted;
  if (isMuted) {
    activeVolume = typeof emu.volume === "number" && emu.volume > 0 ? emu.volume : 1;
    emu.muted = true;
    emu.setVolume(0);
  } else {
    emu.muted = false;
    emu.setVolume(activeVolume);
  }
  els.btnMute.classList.toggle("muted", isMuted);
  els.btnMute.setAttribute("aria-pressed", String(isMuted));
  showToast(isMuted ? "Muted" : "Sound on");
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

  // Auto-open Join dialog if opened via invite link (#room=XXXX)
  const roomMatch = location.hash.match(/room=([A-Za-z0-9]{4,8})/);
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    els.joinCodeInput.value = code;
    openOnlineModal("join");
  }

  const pending = await idbGet(KEY_PENDING);
  if (pending?.buffer) {
    await idbDel(KEY_PENDING);
    const meta = pending.core ? parseRomInfo(pending.name, pending.buffer, pending.core) : null;
    await launchRom(pending.name, pending.buffer, meta);
  }
})();
