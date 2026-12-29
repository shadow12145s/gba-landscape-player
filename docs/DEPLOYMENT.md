# Deployment

## 1. Run locally / LAN

```bash
npm ci
npm start                      # default 0.0.0.0:8787
PORT=9000 npm start
DATA_DIR=/var/lib/pocketadvance npm start
```

Open `http://<host-ip>:8787` on phone/desktop. For two-device play, both devices need to reach the backend
(or leave API base empty and use same-origin; direct P2P fallback works without backend if configured/offline).

Environment variables:

| Var | Default | Notes |
|---|---|---|
| `PORT` | `8787` | HTTP + WebSocket port |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `server/data` | JSON DB location; keep out of git and backups of repo |
| `CORS_ORIGIN` | `*` | Restrict to your site origin in production |

## 2. Static web hosting (GitHub Pages / Netlify / any static host)

The frontend (`index.html`, `styles.css`, `app.js`, `settings.js`, `audio.js`, `fx.js`, `backend.js`, `sw.js`,
`manifest.webmanifest`, `icon.svg`) is fully static. For online rooms + lobby, deploy `server/server.js` to a
Node host (Render, Railway, Fly.io, VPS) behind HTTPS, then set **Settings → Network → API base** (or pre-seed
`localStorage` key `pocketadvance.settings.v2.network.apiBase`) to the backend URL.

**Current live deployment:** GitHub Pages serves `main` at
https://shadow12145s.github.io/gba-landscape-player/ (Pages build `built`, v2.4). Because Pages is static-only,
the Node lobby server is not running there and the app automatically runs in **Direct P2P mode** (PeerJS cloud
signaling + STUN). Verified end-to-end on the live HTTPS URL on 2026-12-29: host created room, guest joined with
code, guest readied, host loaded a ROM, match started, guest received live 680×450 video/audio stream.

HTTPS is required for service workers and preferred for WebRTC/media capture. TURN relay (e.g. coturn) is
recommended for symmetric NATs; PeerJS currently uses public STUN defaults.

## 3. Android APK (GitHub Actions)

No Java/Gradle/Android SDK/adb exists in this workspace, so the APK was not rebuilt locally. The existing
workflow `.github/workflows/build-apk.yml` builds and scans the WebView wrapper on `workflow_dispatch` or push
to `main` touching `android/**` or the workflow, then attaches a debug APK to release `v1.0.0`. The wrapper's
`MainActivity` loads `https://shadow12145s.github.io/gba-landscape-player/`, so the existing release APK
v1.0.0 automatically runs the v2 web app from GitHub Pages — no APK rebuild is required for web/UI updates.

```bash
git remote -v                  # https://github.com/shadow12145s/gba-landscape-player.git
git add -A
git commit -m "v2: premium UI, FX, lobby backend, tests, Colab pipeline, docs"
git push origin main
gh workflow run build-apk.yml
gh run watch
```

The workflow checks APK signature (`apksigner`), badging/orientation, and fails if any ROM extension is found
inside the APK. No ROMs or secrets are bundled.

## 4. Security checklist for production

- Serve over HTTPS; set `CORS_ORIGIN` to your exact origin.
- Put the Node backend behind a reverse proxy with request limits; `server/data/db.json` contains non-public
  guest names/hashes — restrict filesystem access and back it up privately.
- Restrict/rotate any configured API base; tokens are stored per-tab (`sessionStorage`) and can be cleared from
  Settings → Network or browser storage.
- Keep ROMs/save states on-device; do not enable any upload integrations.
- Review `server.js` room TTL (`3h`), join rate limit (`8` failures/window), body limit (`16KB`) for your scale.

## 5. Source archive / release artifact

```bash
npm run archive     # -> dist/pocketadvance-src-YYYYMMDD-HHMMSS.tar.gz
```

Archive excludes `.git`, `node_modules`, `server/data`, `dist`, `colab/output`, `colab/work`, build dirs,
logs, `__pycache__`, `.gba/.apk/.aab/.keystore/.jks` and ROM binaries. Attach this archive or the Colab-built
archive to your release; never include the external ROM/APK from `SuperMarioBros_GBA/`.
