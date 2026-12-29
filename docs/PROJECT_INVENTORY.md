# Project Inventory

Audit date: 2026-12-29. Source workspace: `/data/user/0/ai.antigem/files/home/projects/gba-landscape-player`
(original repo `https://github.com/shadow12145s/gba-landscape-player.git`, commit `7286e58`).

## 1. Supplied external folder (read-only inventory)

`/storage/emulated/0/Download/SuperMarioBros_GBA/` was inspected **before any changes** and backed up
to `~/backups/2026-12-29/source-dir/` with checksums in `~/backups/2026-12-29/SHA256SUMS.txt`.

| File | Size | SHA-256 (prefix) | Type | Usable as source? |
|---|---|---|---|---|
| `Bros. (USA, Europe).gba` | 4.0 MB | `23e247be…` | Commercial GBA ROM | **No** — copyrighted game data. Never copied into repo, APK, archive, Colab or Drive. Used only for local manual load testing. |
| `MY BOY.apk` | 6.7 MB | `cdda9674…` | Compiled third-party proprietary emulator APK | **No** — binary only; no source code, license or integration hooks. Not bundled, decompiled or redistributed. |

Conclusion: there was no reusable source code in that folder. The existing PocketAdvance repository was the
only legitimate source foundation, and its EmulatorJS/mGBA wrapper + PeerJS online P1/P2 logic was preserved.

Backups created before editing:
- `~/backups/2026-12-29/gba-landscape-player-src.tar.gz` — original repo working tree
- `~/backups/2026-12-29/source-dir/` — copy of the supplied folder (ROM + APK, kept outside repo)
- `~/backups/2026-12-29/SHA256SUMS.txt`

## 2. Original repo inventory (before v2 work)

| File / dir | Purpose |
|---|---|
| `index.html` | Launcher, handheld landscape shell, toolbar, touch controls, settings/pause modal, direct P2P modal |
| `app.js` | ROM loading, IndexedDB ROM memory, EmulatorJS boot, save-state/quick-save, fast-forward, PeerJS host/guest streaming and input relay |
| `styles.css` | Landscape handheld shell, rotated view, pad controls, modal |
| `manifest.webmanifest`, `icon.svg` | PWA metadata/icon |
| `android/` | Android WebView wrapper (landscape lock, file picker, haptics, deep links) |
| `.github/workflows/build-apk.yml` | CI that builds and publishes debug APK |
| `README.md` | Feature/usage documentation |

## 3. Added / changed files (v2)

| Path | Role | Status |
|---|---|---|
| `index.html` | Premium ink/ember/sand UI: splash, main menu, multiplayer hub, create/join/public rooms, lobby, friends, profile, history, settings tabs, pause, loading, rotate hint, direct P2P modal, handheld shell. All original IDs preserved. | Implemented, browser-verified in Android WebView |
| `styles.css` | Original shell styles + v2 warm palette layers, responsive/premium screens, disabled states | Implemented, browser-verified |
| `app.js` | Emulator lifecycle + v2 UI router, settings/FX/audio/backend integration, lobby/rooms/ready/start/leave, host/guest stream with FX canvas, pause menu, invite hash, stats/history, service-worker registration, `preserveDrawingBuffer` shim for readable emulator frames | Implemented, host+guest flow browser-verified |
| `settings.js` | Typed settings store (`pocketadvance.settings.v2`), graphics presets, sanitisation, profile/audio/controls/network | Implemented, exercised in browser + static tests |
| `audio.js` | WebAudio UI SFX + optional ambient chiptune loop; respects mute/volume | Implemented, exercised in browser (no audible check possible) |
| `fx.js` | WebGL post-processing overlay (`fxCanvas`): sharp, smooth, LCD, CRT, cinema shaders; scanlines/grid/curvature/bloom/vignette/grade; presets off/low/medium/high/ultra/custom; exposes stream canvas | Implemented, pixel output verified in browser (raw vs FX canvas differ) |
| `backend.js` | REST + WebSocket client, per-tab guest token, room CRUD/join/ready/start/leave/meta, friends/history helpers, configurable `apiBase` | Implemented, backend + browser verified |
| `server/server.js` | Zero-framework Node HTTP + `ws`: guest auth, rooms (public/private, scrypt passwords), join rate limit, host-only controls, ready validation, match history, static hosting with blocked private dirs | Implemented, 7/7 automated tests pass |
| `server/data/` | Local JSON persistence (`db.json`) — gitignored | Runtime only |
| `sw.js` | Offline app-shell service worker; explicitly skips API/WS/Range/ROM/CDN requests | Implemented, registered and active in browser |
| `manifest.webmanifest`, `icon.svg` | Updated naming/theme/colors to match v2 | Implemented, validated by test |
| `tests/server.test.mjs` | API + WebSocket lobby integration tests | 7 tests |
| `tests/static.test.mjs` | Syntax, HTML ID coverage, screen presence, manifest, SW hygiene, no ROM/APK/secrets, configurable API host | 11 tests |
| `colab/PocketAdvance_Cloud_Pipeline.ipynb` | Automated Colab notebook: import archive, probe GPU, generate LUTs/benchmark, run tests, archive, Drive checkpoint | Created, uploaded to Colab and executed end-to-end (exit 0, `ok: true`) |
| `colab/cloud_pipeline.py` | Pipeline implementation, stdlib fallback (pure Python / NumPy / torch CUDA) | Implemented, run locally (pure-Python backend) and on Colab (torch-cpu backend) |
| `colab/requirements.txt` | Optional accelerator wheel (`numpy`); torch uses Colab's preinstalled CUDA build | Added |
| `scripts/build_archive.sh` | Clean source archive builder (excludes ROMs/APKs/keys/node_modules/data/logs/output) | Implemented, run via pipeline |
| `docs/*.md` | Inventory, architecture, integration plan, testing, deployment, Colab guide | Added |
| `package.json`, `package-lock.json` | Scripts and `ws` dependency | Added |

## 4. Known limitations (not claimed as complete)

- **Android APK rebuild was not run locally** (no Java/Gradle/Android SDK/adb in the workspace environment). The existing GitHub Actions workflow can build it on push/dispatch; that workflow is unmodified and has not been re-executed in this session.
- **Desktop Chromium/Firefox/Safari were not available** for E2E testing; browser verification used the in-app Android WebView (360×618 mobile viewport, desktop mode for Colab).
- **Audible audio** and real-Wi-Fi remote peers across NATs could not be verified in this environment (two tabs on the same device were used for host/guest).
- **Colab GPU/CUDA path** was not exercised: the real Colab run used a CPU runtime (`torch 2.14.1+cpu`, CUDA false), where torch-cpu LUT generation and benchmark passed; local run used pure-Python fallback. CUDA tensor ops are implemented and gated on `torch.cuda.is_available()`.
- Generated `.cube` LUTs are produced/validated as cloud assets in `colab/output/luts/` and Drive checkpoints (gitignored); the runtime WebGL shader uses equivalent analytic grading, not the `.cube` files directly yet.
