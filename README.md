# PocketAdvance — Landscape GBA Player

A lightweight, **landscape-first** Game Boy Advance / Game Boy web player powered by [EmulatorJS](https://emulatorjs.org/) (`mGBA` core).

> **No ROMs included:** This repository contains zero copyrighted game files. Select your own `.gba`, `.gb`, `.gbc`, or `.zip` ROM from your device — it loads entirely inside your browser and is never uploaded to any server.

## Features
- **Landscape handheld shell:** Full-viewport (`100dvh`) horizontal layout with side thumb controls (`L`/`R`, sliding 8-way D-Pad, multi-touch `B`/`A`, `SELECT`/`START`).
- **mGBA core (`EJS_core = 'gba'`):** Runs client-side WebAssembly with no `SharedArrayBuffer` requirement, so it works natively on GitHub Pages.
- **Fullscreen + Orientation Lock:** One-tap fullscreen landscape button plus PWA manifest (`"orientation": "landscape"`).
- **Local ROM memory (optional):** Optionally remember your last ROM in browser `IndexedDB` (with a one-tap **Forget** button).
- **Per-ROM save isolation:** Generates a deterministic `EJS_gameID` from each ROM header/fingerprint so saves and states don't collide.
- **Quick controls:** Quick Save/Load (slot 1), 2× Fast-Forward, Mute, Restart, EmulatorJS Menu (for downloading/uploading `.sav`/`.state`, shaders, and remapping), and Pad toggle for desktop/hardware controllers.

## Keyboard Controls
- **Arrows:** D-Pad
- **Z / X:** B / A
- **Q / E:** L / R
- **Shift / Enter:** Select / Start
