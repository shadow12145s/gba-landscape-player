const EJS_DATA_PATH = "https://cdn.emulatorjs.org/stable/data/";
const DB_NAME = "PocketAdvanceDB";
const DB_VERSION = 1;
const STORE_NAME = "roms";
const KEY_SAVED = "savedRom";
const KEY_PENDING = "pendingRom";

const els = {
  rotateHint: document.getElementById("rotateHint"),
  btnRotateFullscreen: document.getElementById("btnRotateFullscreen"),
  btnForceLandscape: document.getElementById("btnForceLandscape"),
  btnDismissRotate: document.getElementById("btnDismissRotate"),
  romBadge: document.getElementById("romBadge"),
  romInput: document.getElementById("romInput"),
  btnOpenRom: document.getElementById("btnOpenRom"),
  btnChooseFile: document.getElementById("btnChooseFile"),
  btnResumeSaved: document.getElementById("btnResumeSaved"),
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
};

let emulatorBooted = false;
let gameStarted = false;
let fastForwardOn = false;
let isMuted = false;
let currentRomUrl = null;
let rotateDismissed = false;
let toastTimer = null;
let activeVolume = 1;

// Auto-hide touch controls on desktop pointers without touch capability
const isTouchDevice =
  window.matchMedia("(pointer: coarse)").matches ||
  "ontouchstart" in window ||
  navigator.maxTouchPoints > 0;

if (!isTouchDevice) {
  document.body.classList.remove("pad-visible");
  els.btnTogglePad.classList.remove("active");
  els.btnTogglePad.setAttribute("aria-pressed", "false");
}

function showToast(msg, ms = 1800) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, ms);
}

function haptic(ms = 8) {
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
  // Deterministic positive 31-bit integer for EJS_gameID so saves stay separated per ROM
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2147483000 + 1;
}

function detectCore(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".gb")) return "gb";
  if (lower.endsWith(".gbc")) return "gbc";
  return "gba"; // EmulatorJS maps 'gba' directly to mGBA
}

function parseRomInfo(name, buffer) {
  const bytes = new Uint8Array(buffer);
  const ext = name.split(".").pop()?.toLowerCase() || "gba";
  const core = detectCore(name);
  let title = name.replace(/\.[^.]+$/, "");
  let code = ext.toUpperCase();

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
  let fp = `${name}:${bytes.length}:${code}:`;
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
  els.metaDetails.textContent = `${record.code} • ${formatBytes(record.size)} • stored locally`;
  els.romMeta.hidden = false;
  els.btnResumeSaved.hidden = false;
}

// ---------- Landscape / Fullscreen ----------
function updateRotateHint() {
  const isPortrait = window.matchMedia("(orientation: portrait)").matches;
  const isMobileWidth = Math.min(window.innerWidth, window.innerHeight) < 700 || isTouchDevice;
  const forced = document.body.classList.contains("force-landscape");
  if (!isPortrait && forced) {
    // User physically rotated their phone; remove CSS rotation so native landscape takes over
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
    // Fullscreen might be blocked in some WebViews
  }

  try {
    if (screen.orientation && screen.orientation.lock) {
      await screen.orientation.lock("landscape");
      showToast("Landscape locked");
    }
  } catch {
    // Orientation lock is only supported in fullscreen / compatible browsers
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
  // If an emulator instance is already running, reload cleanly using pending slot
  if (emulatorBooted) {
    await idbSet(KEY_PENDING, { name, buffer, savedAt: Date.now() });
    if (els.chkRemember.checked) {
      const info = meta || parseRomInfo(name, buffer);
      await idbSet(KEY_SAVED, { ...info, buffer, savedAt: Date.now() });
    }
    window.location.reload();
    return;
  }

  const info = meta || parseRomInfo(name, buffer);
  emulatorBooted = true;

  els.launcher.hidden = true;
  els.errorBanner.hidden = true;
  els.bootOverlay.hidden = false;
  els.bootStatus.textContent = `Loading ${info.title} (${info.core.toUpperCase()} / mGBA)…`;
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
  const okExt = /\.(gba|gb|gbc|zip)$/i.test(file.name);
  if (!okExt) {
    showToast("Pick a .gba, .gb, .gbc, or .zip file", 2600);
    return;
  }

  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    showToast("Could not read file", 2600);
    return;
  }

  const info = parseRomInfo(file.name, buffer);

  if (els.chkRemember.checked) {
    await idbSet(KEY_SAVED, { ...info, buffer, savedAt: Date.now() });
    renderSavedMeta({ ...info });
  }

  await launchRom(file.name, buffer, info);
}

// ---------- Touch / Pointer Controller Mapping ----------
// EmulatorJS mGBA input indices (verified from EmulatorJS 4.2.3):
// B=0, SELECT=2, START=3, UP=4, DOWN=5, LEFT=6, RIGHT=7, A=8, L=10, R=11
const buttonRefCounts = new Map();

function setInput(btnId, down) {
  const prev = buttonRefCounts.get(btnId) || 0;
  const next = down ? prev + 1 : Math.max(0, prev - 1);
  buttonRefCounts.set(btnId, next);

  if ((prev === 0 && next > 0) || (prev > 0 && next === 0)) {
    const val = next > 0 ? 1 : 0;
    if (gameStarted && window.EJS_emulator?.gameManager?.simulateInput) {
      window.EJS_emulator.gameManager.simulateInput(0, btnId, val);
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

// Sliding 8-way D-Pad (supports diagonals and thumb rolling)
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
    // Remap coordinates when shell is CSS-rotated 90deg clockwise
    const forced = document.body.classList.contains("force-landscape");
    const dx = forced ? ry : rx;
    const dy = forced ? -rx : ry;
    const dist = Math.hypot(dx, dy);

    const nextDirs = new Set();
    if (dist > 0.22) {
      if (dy < -0.32) nextDirs.add(4); // UP
      if (dy > 0.32) nextDirs.add(5); // DOWN
      if (dx < -0.32) nextDirs.add(6); // LEFT
      if (dx > 0.32) nextDirs.add(7); // RIGHT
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

// ---------- Toolbar Events ----------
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
  const ok = gm.quickSave(1);
  showToast(ok ? "Quick saved (slot 1)" : "Quick save failed");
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

els.btnFullscreen.addEventListener("click", () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    try {
      screen.orientation?.unlock?.();
    } catch {
      // ignore
    }
  } else {
    enterFullscreenLandscape();
  }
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
  const file = e.dataTransfer?.files?.[0];
  handleSelectedFile(file);
});

// Orientation listeners
window.addEventListener("resize", () => {
  updateRotateHint();
  window.EJS_emulator?.handleResize?.();
});
window.addEventListener("orientationchange", () => {
  setTimeout(() => {
    updateRotateHint();
    window.EJS_emulator?.handleResize?.();
  }, 160);
});

// Boot initialization
(async function init() {
  updateRotateHint();

  const saved = await idbGet(KEY_SAVED);
  renderSavedMeta(saved);

  const pending = await idbGet(KEY_PENDING);
  if (pending?.buffer) {
    await idbDel(KEY_PENDING);
    await launchRom(pending.name, pending.buffer);
  }
})();
