// Lightweight WebAudio UI sound + ambient chiptune engine (no external assets).
export class UiAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.uiGain = null;
    this.musicGain = null;
    this.volumes = { master: 0.8, ui: 0.5, music: 0.3, muted: false };
    this.musicTimer = null;
    this.musicStep = 0;
    this.initialized = false;
  }

  ensure() {
    if (this.initialized) {
      if (this.ctx?.state === "suspended") this.ctx.resume().catch(() => {});
      return true;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.connect(this.ctx.destination);
      this.uiGain = this.ctx.createGain();
      this.uiGain.connect(this.masterGain);
      this.musicGain = this.ctx.createGain();
      this.musicGain.connect(this.masterGain);
      this.initialized = true;
      this.applyVolumes();
      return true;
    } catch {
      return false;
    }
  }

  setVolumes(audio) {
    this.volumes = { ...this.volumes, ...audio };
    this.applyVolumes();
  }

  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const master = this.volumes.muted ? 0 : this.volumes.master;
    this.masterGain.gain.setTargetAtTime(master, t, 0.02);
    this.uiGain.gain.setTargetAtTime(this.volumes.ui, t, 0.02);
    this.musicGain.gain.setTargetAtTime(this.volumes.music, t, 0.05);
  }

  tone({ freq = 660, endFreq = freq, duration = 0.07, type = "triangle", gain = 0.18, delay = 0 }) {
    if (!this.ensure()) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(env);
    env.connect(this.uiGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  play(name) {
    switch (name) {
      case "nav":
        this.tone({ freq: 740, duration: 0.045, type: "triangle", gain: 0.12 });
        break;
      case "confirm":
        this.tone({ freq: 660, endFreq: 990, duration: 0.09, type: "square", gain: 0.08 });
        this.tone({ freq: 990, endFreq: 1320, duration: 0.1, type: "triangle", gain: 0.12, delay: 0.06 });
        break;
      case "back":
        this.tone({ freq: 520, endFreq: 330, duration: 0.09, type: "triangle", gain: 0.12 });
        break;
      case "toggle":
        this.tone({ freq: 880, endFreq: 880, duration: 0.05, type: "square", gain: 0.07 });
        break;
      case "error":
        this.tone({ freq: 190, endFreq: 140, duration: 0.18, type: "sawtooth", gain: 0.09 });
        break;
      case "start":
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
          this.tone({ freq: f, duration: 0.12, type: "triangle", gain: 0.11, delay: i * 0.07 }),
        );
        break;
      case "coin":
        this.tone({ freq: 987.77, duration: 0.08, type: "square", gain: 0.07 });
        this.tone({ freq: 1318.51, duration: 0.22, type: "square", gain: 0.07, delay: 0.08 });
        break;
      default:
        break;
    }
  }

  // Original loop: sparse warm arpeggio, deliberately quiet under gameplay/menus.
  startMusic() {
    if (this.musicTimer) return;
    if (!this.ensure()) return;
    const pattern = [
      220.0, 329.63, 440.0, 329.63,
      261.63, 392.0, 523.25, 392.0,
      196.0, 293.66, 392.0, 293.66,
      174.61, 261.63, 349.23, 440.0,
    ];
    const tick = () => {
      if (!this.ctx || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const freq = pattern[this.musicStep % pattern.length];
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = this.musicStep % 4 === 0 ? "triangle" : "sine";
      osc.frequency.setValueAtTime(freq, now);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.exponentialRampToValueAtTime(this.musicStep % 4 === 0 ? 0.12 : 0.06, now + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      osc.connect(env);
      env.connect(this.musicGain);
      osc.start(now);
      osc.stop(now + 0.46);
      // soft bass every 4 steps
      if (this.musicStep % 4 === 0) {
        const bass = this.ctx.createOscillator();
        const bGain = this.ctx.createGain();
        bass.type = "triangle";
        bass.frequency.setValueAtTime(freq / 2, now);
        bGain.gain.setValueAtTime(0.11, now);
        bGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
        bass.connect(bGain);
        bGain.connect(this.musicGain);
        bass.start(now);
        bass.stop(now + 0.95);
      }
      this.musicStep++;
    };
    this.musicTimer = setInterval(() => {
      if (!document.hidden) tick();
    }, 520);
    tick();
  }

  stopMusic() {
    clearInterval(this.musicTimer);
    this.musicTimer = null;
  }

  toggleMusic(on) {
    if (on) this.startMusic();
    else this.stopMusic();
  }
}

export const uiAudio = new UiAudio();
