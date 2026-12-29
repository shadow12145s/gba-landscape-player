# Architecture

## High level

```
Browser / Android WebView
├── index.html + styles.css        premium UI screens (splash → menu → lobby → settings → pause)
├── app.js                         orchestrator: UI router, emulator lifecycle, netplay, FX/audio/settings glue
├── settings.js                    SettingsStore (localStorage: pocketadvance.settings.v2) + presets
├── audio.js                       WebAudio SFX + ambient chiptune loop
├── fx.js                          WebGL post-processing overlay on the emulator canvas
├── backend.js                     BackendClient (REST + WebSocket, per-tab session token)
├── sw.js                          offline app-shell cache (never API/ROM/CDN)
├── EmulatorJS CDN (loader + cores) mGBA, FCEUmm, Snes9x, Genesis Plus GX, Gambatte, Mupen64Plus
└── PeerJS WebRTC (video/audio stream + ordered input DataConnection)   [direct P2P, works without backend]

Node backend (server/server.js, zero framework: node:http + ws)
├── /api/auth/guest, /api/profile
├── /api/rooms, /api/rooms/public, /api/rooms/:code[/join|ready|start|leave|meta]
├── /api/history, /api/health
├── /ws?token=…                    live room state broadcasts
├── static hosting of repo web files (blocks server/data, dotfiles, .git, etc.)
└── server/data/db.json            JSON persistence (players, rooms, history), gitignored
```

## Emulator pipeline

1. User picks a ROM (launcher, toolbar, or lobby choose-ROM). File stays in the browser; stored optionally in IndexedDB (`Remember ROM`), never uploaded.
2. `app.js` computes a deterministic `EJS_gameID` from ROM header/fingerprint, sets `window.EJS_*` options, injects EmulatorJS loader and starts the chosen core.
3. EmulatorJS renders to `<canvas class="ejs_canvas">`. A small `getContext` shim forces `preserveDrawingBuffer: true` on emulator WebGL/2D canvases so frames can be read between animation frames for post-FX and streaming.
4. `fx.js` creates `#fxCanvas` positioned exactly over the emulator canvas and renders the current frame through a fragment shader (sharp / smooth / LCD / CRT / cinema) plus scanlines, grid, curvature, bloom, vignette and colour grade. Presets: off/low/medium/high/ultra/custom. When off, the overlay hides and the raw canvas shows.
5. Toolbar/pause exposes quick save/load (slot 1), restart, 2× fast-forward, sound toggle, EmulatorJS menu, pad toggle, forced rotation, fullscreen.

## UI flow

- `screenSplash` → auto/tap → `screenMain`.
- Main menu tiles: Single Player (launcher), Multiplayer hub, Settings, Profile.
- Multiplayer hub: Create Room, Join Room, Public Rooms, Friends, Profile, Match History, Direct P2P (legacy PeerJS without backend).
- Lobby: room code, copy code/invite link (`?v=…/#room=CODE`), player list, ready state, host `Choose ROM` / `Start Match`, guest `I'm Ready`, leave.
- Settings tabs: Graphics (presets, shader mode, sliders), Audio (master/music/SFX sliders, mute, motion), Controls (pad scale/opacity/haptics, key hints), Network (configurable API base, reset).
- Pause screen: Resume, Quick Save/Load (host/local), Settings, Restart (host/local), Exit to Main Menu / Leave room (guest).
- `screenLoading` overlay used during boot; `rotateHint` offers landscape guidance with dismiss.

## Multiplayer modes

| Path | Transport | When used |
|---|---|---|
| Backend lobby (`backend.js` + `server/server.js`) | REST room ops + WS state + PeerJS WebRTC media/input | Default when same-origin `/api/health` or configured `apiBase` is reachable |
| Direct P2P modal (legacy) | PeerJS only | Toolbar P1/P2 / hub "Direct P2P code (no backend)" / offline fallback |

Host room lifecycle:
1. `POST /api/auth/guest` (per-tab token; identity survives reload in `sessionStorage`, falls back to `localStorage`).
2. `POST /api/rooms` with title/core/mode/visibility/password (scrypt hash). Server returns 4-char code and invites host as P1.
3. Guest `POST /api/rooms/:code/join` with password + name; server adds P2, broadcasts WS state; duplicate joins/rate limits enforced.
4. Guest `ready` toggles; host `start` requires both players ready. Server records match history and broadcasts `room.started`.
5. Host loads ROM (lobby stays open until Start; once started UI closes for gameplay). Host captures `getStreamCanvas()` (FX canvas when FX active, raw canvas otherwise) + WebAudio into a WebRTC call to guest; guest sends inputs over PeerJS DataConnection; host maps them to emulator inputs (Both P1 / P1+P2 / Turn Swap).
6. Guest receives `remoteVideo`, shows tap-to-unmute audio overlay, and gets lobby/room status. Leaving/disconnect cleans up room state and returns guest to menu.

## Graphics enhancement approach (2D-appropriate)

- No fake 3D/AI hallucination: pixel-art needs crisp scaling, scanline/grid masks, CRT curvature/bloom and colour grading.
- WebGL fragment shader samples the emulator canvas with sharp-bilinear / smooth modes, optional barrel distortion, scanlines, LCD grid, bloom, vignette, saturation/contrast/brightness/warmth/sharpen.
- Presets map to tuned parameter sets in `settings.js`.
- Optional cloud pipeline (`colab/cloud_pipeline.py`) generates 33³ `.cube` grading LUTs on GPU/CPU for `warm_cinema`, `lcd_glow`, `vivid_arcade`, `cool_night` and benchmarks frame grading; outputs are checkpointed with hashes.

## Security / privacy

- No ROMs, saves, states, APKs or secrets in git/archive; `.gitignore` and archive script exclude them, and tests enforce absence.
- Server: JSON body limit 16 KB, join failure rate limit (8 per window), scrypt password hashing (`crypto.scryptSync` + salt, timing-safe compare), hashed bearer tokens (SHA-256) stored, host-only control endpoints, static server blocks `server/data`, dotfiles and traversal, room TTL cleanup (3 h).
- CORS configurable via `CORS_ORIGIN` (default `*` for LAN/dev convenience; set to your origin in production).
- Service worker never caches `/api/`, `/ws`, Range requests, ROM/save paths or cross-origin CDN resources; it only caches same-origin app-shell assets.

## Configuration

| Variable / setting | Where | Default |
|---|---|---|
| `PORT` | server env | `8787` |
| `HOST` | server env | `0.0.0.0` |
| `DATA_DIR` | server env | `server/data` |
| `CORS_ORIGIN` | server env | `*` |
| `network.apiBase` | Settings → Network / localStorage | empty = same-origin auto-detect |
| `window.EJS_DATA_PATH` | `app.js` | `https://cdn.emulatorjs.org/stable/data/` |

## Persistence keys (browser)

- `pocketadvance.settings.v2` — settings/profile/network
- `pocketadvance.token` (localStorage fallback) / per-tab `sessionStorage`
- `pocketadvance.history`, `pocketadvance.stats`, `pocketadvance.friends`
- IndexedDB for optional remembered ROM
