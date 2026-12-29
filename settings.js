const STORAGE_KEY = "pocketadvance.settings.v2";

export const GRAPHICS_PRESETS = {
  off: {
    label: "Raw",
    shader: "off",
    scanlines: 0,
    grid: 0,
    curvature: 0,
    bloom: 0,
    vignette: 0,
    brightness: 1,
    contrast: 1,
    saturation: 1,
    warmth: 0,
    sharpen: 0,
  },
  low: {
    label: "Low",
    shader: "sharp",
    scanlines: 0,
    grid: 0,
    curvature: 0,
    bloom: 0,
    vignette: 0,
    brightness: 1.02,
    contrast: 1.02,
    saturation: 1.04,
    warmth: 0.01,
    sharpen: 0.22,
  },
  medium: {
    label: "Medium",
    shader: "lcd",
    scanlines: 0.28,
    grid: 0.42,
    curvature: 0,
    bloom: 0.18,
    vignette: 0.1,
    brightness: 1.03,
    contrast: 1.04,
    saturation: 1.07,
    warmth: 0.02,
    sharpen: 0.25,
  },
  high: {
    label: "High",
    shader: "crt",
    scanlines: 0.48,
    grid: 0.18,
    curvature: 0.1,
    bloom: 0.4,
    vignette: 0.22,
    brightness: 1.04,
    contrast: 1.06,
    saturation: 1.1,
    warmth: 0.04,
    sharpen: 0.3,
  },
  ultra: {
    label: "Ultra HD",
    shader: "crt",
    scanlines: 0.5,
    grid: 0.2,
    curvature: 0.12,
    bloom: 0.58,
    vignette: 0.26,
    brightness: 1.05,
    contrast: 1.08,
    saturation: 1.12,
    warmth: 0.05,
    sharpen: 0.36,
  },
};

export const SHADER_LABELS = {
  off: "Off (raw emulator output)",
  sharp: "Sharp-bilinear + unsharp mask",
  smooth: "Smooth studio / cinematic upscale",
  lcd: "LCD pixel grid + soft glow",
  crt: "CRT scanlines, curvature & bloom",
  cinema: "Cinema bloom + warm color grade",
};

export const COLOR_CHOICES = ["#e07a5f", "#e9c46a", "#81b29a", "#7c9cff", "#c77dff", "#f28482"];

export const DEFAULT_SETTINGS = {
  graphics: {
    preset: "high",
    ...GRAPHICS_PRESETS.high,
    integerScale: false,
  },
  audio: {
    master: 0.8,
    game: 0.85,
    ui: 0.5,
    music: 0.3,
    muted: false,
  },
  controls: {
    haptics: true,
    padScale: 1,
    padOpacity: 0.94,
  },
  profile: {
    name: "Player",
    color: COLOR_CHOICES[0],
  },
  network: {
    apiBase: "",
  },
};

const clamp = (n, min, max) => Math.min(max, Math.max(min, Number.isFinite(Number(n)) ? Number(n) : 0));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function sanitizeGraphics(input = {}) {
  const base = deepClone(DEFAULT_SETTINGS.graphics);
  const g = { ...base };
  if (typeof input.preset === "string" && (input.preset === "custom" || GRAPHICS_PRESETS[input.preset])) {
    g.preset = input.preset;
  }
  if (GRAPHICS_PRESETS[g.preset]) Object.assign(g, GRAPHICS_PRESETS[g.preset]);
  if (g.preset === "custom") {
    if (typeof input.shader === "string" && SHADER_LABELS[input.shader]) g.shader = input.shader;
    g.scanlines = clamp(input.scanlines ?? g.scanlines, 0, 1);
    g.grid = clamp(input.grid ?? g.grid, 0, 1);
    g.curvature = clamp(input.curvature ?? g.curvature, 0, 0.4);
    g.bloom = clamp(input.bloom ?? g.bloom, 0, 1);
    g.vignette = clamp(input.vignette ?? g.vignette, 0, 0.6);
    g.brightness = clamp(input.brightness ?? g.brightness, 0.6, 1.6);
    g.contrast = clamp(input.contrast ?? g.contrast, 0.6, 1.6);
    g.saturation = clamp(input.saturation ?? g.saturation, 0, 2);
    g.warmth = clamp(input.warmth ?? g.warmth, -0.3, 0.3);
    g.sharpen = clamp(input.sharpen ?? g.sharpen, 0, 1);
  }
  g.integerScale = !!input.integerScale;
  return g;
}

function sanitize(input = {}) {
  const a = { ...DEFAULT_SETTINGS.audio, ...(input.audio || {}) };
  a.master = clamp(a.master, 0, 1);
  a.game = clamp(a.game, 0, 1);
  a.ui = clamp(a.ui, 0, 1);
  a.music = clamp(a.music, 0, 1);
  a.muted = !!a.muted;

  const c = { ...DEFAULT_SETTINGS.controls, ...(input.controls || {}) };
  c.haptics = !!c.haptics;
  c.padScale = clamp(c.padScale, 0.75, 1.4);
  c.padOpacity = clamp(c.padOpacity, 0.35, 1);

  const p = { ...DEFAULT_SETTINGS.profile, ...(input.profile || {}) };
  p.name = String(p.name || "Player").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 20) || "Player";
  p.color = COLOR_CHOICES.includes(p.color) ? p.color : COLOR_CHOICES[0];

  const n = { ...DEFAULT_SETTINGS.network, ...(input.network || {}) };
  n.apiBase = String(n.apiBase || "").trim().replace(/\/+$/, "").slice(0, 200);

  return { graphics: sanitizeGraphics(input.graphics || {}), audio: a, controls: c, profile: p, network: n };
}

export class SettingsStore {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.listeners = new Set();
    this.data = this.load();
  }

  load() {
    try {
      const raw = this.storage?.getItem(STORAGE_KEY);
      if (raw) return sanitize(JSON.parse(raw));
    } catch {
      // ignore corrupt storage
    }
    return sanitize({});
  }

  save() {
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // storage full or blocked
    }
    for (const fn of this.listeners) {
      try { fn(this.data); } catch { /* ignore */ }
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  update(mutator) {
    mutator(this.data);
    this.data = sanitize(this.data);
    this.save();
    return this.data;
  }

  setGraphicsPreset(preset) {
    if (!GRAPHICS_PRESETS[preset] && preset !== "custom") return this.data;
    return this.update((d) => {
      d.graphics.preset = preset;
      if (GRAPHICS_PRESETS[preset]) {
        d.graphics = { ...deepClone(d.graphics), ...GRAPHICS_PRESETS[preset], preset };
        d.graphics.integerScale = false;
      }
    });
  }

  setGraphicsCustom(patch) {
    return this.update((d) => {
      d.graphics = { ...d.graphics, ...patch, preset: "custom" };
    });
  }

  setAudio(patch) {
    return this.update((d) => { d.audio = { ...d.audio, ...patch }; });
  }

  setControls(patch) {
    return this.update((d) => { d.controls = { ...d.controls, ...patch }; });
  }

  setProfile(patch) {
    return this.update((d) => { d.profile = { ...d.profile, ...patch }; });
  }

  setNetwork(patch) {
    return this.update((d) => { d.network = { ...d.network, ...patch }; });
  }

  reset(section) {
    return this.update((d) => {
      if (section && DEFAULT_SETTINGS[section]) {
        d[section] = deepClone(DEFAULT_SETTINGS[section]);
      } else {
        const fresh = deepClone(DEFAULT_SETTINGS);
        Object.assign(d, fresh);
      }
    });
  }
}

export const settingsStore = new SettingsStore();
