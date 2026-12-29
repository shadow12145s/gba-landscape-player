# PocketAdvance — Landscape Retro Player (Online P1/P2)

A lightweight, **landscape-first** retro web player powered by [EmulatorJS](https://emulatorjs.org/) (`mGBA`, `FCEUmm`, `Snes9x`, `Genesis Plus GX`, `Gambatte`, `Mupen64Plus`) with **zero-server online P1/P2 multiplayer** over WebRTC (PeerJS).

> **No ROMs included:** This repository contains zero copyrighted game files. Select your own ROM file from your device — it loads entirely inside your browser and is never uploaded to any server.

## Online P1 / P2 Multiplayer (No Server Required)
- **Host (P1):** Tap **P1/P2 → Create Online Room** to get a 4-character Room Code and shareable `#room=XXXX` invite link.
- **Guest (P2):** Open the invite link (or tap **Join P2** and enter the code) — **P2 does not need the ROM file!**
- **How it works:** P1 streams the live canvas video + WebAudio directly to P2 via WebRTC (`PeerJS` signaling + Google STUN), while P2 sends ordered low-latency inputs back to P1.
- **3 Multiplayer Modes:**
  - **`P1 + P2` (Dual Controller):** True separate Player 1 & Player 2 controllers on **NES, SNES, Genesis/MD, and N64**.
  - **`Turn Swap` (Pass Controller):** One-tap `P1 ↔ P2` turn switching so two players can take turns on **single-player handhelds (GBA, GB, GBC)** such as *Super Mario Bros.*, since GBA physically only has 1 controller (hardware multiplayer used a Link Cable).
  - **`Co-op P1`:** Both players control Player 1 simultaneously.
- *Network note:* Works best on Wi-Fi / standard NAT. Strict carrier symmetric NATs may block direct peer-to-peer WebRTC without a TURN relay.

## Features
- **Landscape handheld shell:** Full-viewport (`100dvh`) horizontal layout with side thumb controls (`L`/`R`, sliding 8-way D-Pad, multi-touch `B`/`A`, automatic `X`/`Y` on SNES/N64, `SELECT`/`START`).
- **Fullscreen Landscape + Force Landscape View:** Works horizontally even if phone Auto-Rotate is turned off (90° CSS rotation with remapped D-Pad math).
- **Local ROM memory (optional):** Remember your last ROM in browser `IndexedDB` (with a one-tap **Forget** button).
- **Per-ROM save isolation:** Deterministic `EJS_gameID` per ROM header/fingerprint.
- **Quick controls:** Quick Save/Load (slot 1), 2× Fast-Forward, Mute, Restart, EmulatorJS Menu (`.sav`/`.state` import/export, shaders, remapping), Pad toggle, Rotate toggle, Fullscreen.

## Keyboard Controls
- **Arrows:** D-Pad · **Z / X:** B / A · **A / S:** Y / X · **Q / E:** L / R · **Shift / Enter:** Select / Start
