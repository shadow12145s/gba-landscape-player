# PocketAdvance — Premium Landscape Retro Player (Online Rooms + P1/P2)

A landscape-first, installable retro web player powered by [EmulatorJS](https://emulatorjs.org/) (`mGBA`, `FCEUmm`, `Snes9x`, `Genesis Plus GX`, `Gambatte`, `Mupen64Plus`) with a premium ink/ember UI, real WebGL 2D post-processing, an optional Node lobby/backend (public/private rooms, ready-up, profile, match history), and zero-backend direct P1/P2 WebRTC multiplayer.

> **No ROMs or APKs included:** This repository contains zero copyrighted game files. Select your own ROM file from your device — it loads entirely inside your browser and is never uploaded to any server.

## Quick start

```bash
npm ci
npm start            # http://127.0.0.1:8787  (PORT/HOST/DATA_DIR/CORS_ORIGIN configurable)
npm test             # 19 automated tests: backend API/WS + static/UI/Colab-hygiene structure
npm run archive      # builds clean dist/pocketadvance-src-*.tar.gz
```

**Live web app (GitHub Pages):** https://shadow12145s.github.io/gba-landscape-player/ — static hosting, so it runs in **Direct P2P mode** (no lobby server needed): Host → Create Room → share code/link, Guest → Join Room → Ready, Host loads ROM → Start Match. The Android APK wrapper points at this same URL, so it picks up v2 automatically.

Frontend-only hosting works too: the app auto-detects same-origin `/api`, or set **Settings → Network → API base**. If no backend is reachable it falls back to direct PeerJS P2P.

## What's new in v2

- **Premium UI flow:** splash → main menu → single-player launcher / multiplayer hub → create, join and browse public rooms → lobby with live player list, ready state and invite link → friends, profile & stats, match history → settings (Graphics / Audio / Controls / Network) → pause menu → loading. Works on phones and landscape handhelds.
- **Real graphics enhancement for 2D pixel art (`fx.js`):** WebGL overlay on the emulator canvas with **Raw / Low / Medium / High / Ultra / Custom** presets; shader modes **Sharp, Smooth, LCD, CRT, Cinema** plus scanline, LCD grid, curvature, bloom, vignette, brightness, contrast, saturation, warmth and sharpen controls. When hosting, the enhanced frame is what guests receive.
- **Lobby backend (`server/server.js`, zero framework, `ws` only):** guest auth with per-tab sessions, public/private rooms with scrypt-hashed passwords, join rate limiting, host-only start/controls/meta, ready-up validation, match history, WebSocket room broadcasts, JSON persistence, static hosting with private-dir blocking.
- **Multiplayer:** backend lobby + WebRTC screen/audio stream from host to guest and low-latency input relay back; modes **Both P1 (co-op for GBA/GB/GBC)**, **P1 + P2 (dual controller for NES/SNES/Genesis/N64)**, **Turn Swap**. Direct P2P code modal retained for no-backend play.
- **Audio:** WebAudio UI sounds + ambient chiptune toggle; auto-pauses during gameplay and resumes in menus; guest tap-to-unmute.
- **PWA / offline shell:** service worker caches only app-shell assets (never API, WebSocket, Range requests, ROM/state paths or CDN cores); updated manifest and icon.
- **Cloud pipeline (Google Colab):** `colab/PocketAdvance_Cloud_Pipeline.ipynb` imports a clean archive, probes GPU/CPU, generates 33³ colour-grading `.cube` LUTs on torch CUDA/NumPy/pure-Python, runs tests, builds archive and checkpoints to Drive. See [`docs/COLAB.md`](docs/COLAB.md).
- **Tests & docs:** `tests/server.test.mjs`, `tests/static.test.mjs`, plus [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/TESTING.md`](docs/TESTING.md), [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md), [`docs/INTEGRATION_PLAN.md`](docs/INTEGRATION_PLAN.md), [`docs/PROJECT_INVENTORY.md`](docs/PROJECT_INVENTORY.md).

## Multiplayer

### Online lobby (recommended)
- **Host (P1):** Multiplayer → **Create Room** (name, mode, public/private, optional password) → share the 4-character code or invite link (`#room=CODE`) → **Choose ROM** in the lobby → **Start Match** once P2 is ready.
- **Guest (P2):** Multiplayer → **Join Room** (code + password if private) or **Public Rooms** → **I'm Ready** — **P2 does not need the ROM file!**
- **Turn Swap** lets two players share a single-controller handheld game with one-tap `P1 ↔ P2` switching; **Both P1** is co-op; **P1 + P2** is for dual-controller systems.

### Direct P2P (no backend)
- Toolbar **P1/P2** or Multiplayer hub → **Direct P2P code (no backend)**. P1 streams the live canvas (+ audio if FX/stream canvas) via WebRTC (PeerJS signaling + STUN); P2 sends ordered inputs back.
- *Network note:* Works best on Wi-Fi / standard NAT. Strict carrier symmetric NATs may block direct peer-to-peer WebRTC without a TURN relay.

## Features
- **Landscape handheld shell:** Full-viewport (`100dvh`) layout with side thumb controls (`L`/`R`, sliding 8-way D-Pad, multi-touch `B`/`A`, automatic `X`/`Y` on SNES/N64, `SELECT`/`START`).
- **Fullscreen Landscape + Force Landscape View:** Works horizontally even if phone Auto-Rotate is off (CSS rotation with remapped D-Pad math).
- **Local ROM memory (optional):** Remember last ROM in browser `IndexedDB` (one-tap **Forget**); per-ROM deterministic `EJS_gameID` for save isolation.
- **Quick controls:** Quick Save/Load (slot 1), 2× Fast-Forward, Mute, Restart, EmulatorJS Menu (`.sav`/`.state` import/export, shaders, remapping), Pad toggle, Rotate toggle, Fullscreen.
- **Android wrapper:** `android/` WebView shell with locked landscape, file picker, haptics; CI workflow `.github/workflows/build-apk.yml` builds/scans an APK (not rebuilt in this workspace — see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)).

## Keyboard Controls
- **Arrows:** D-Pad · **Z / X:** B / A · **A / S:** Y / X · **Q / E:** L / R · **Shift / Enter:** Select / Start · **Esc:** Pause menu
