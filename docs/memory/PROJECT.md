# Project: HandControl
**Created:** 2026-05-04
**Last updated:** 2026-05-04

## What it is
HandControl is a Windows 11 Electron desktop application that turns a single USB 1080p webcam into a full-control surface for the operating system. The user controls cursor, clicks, drags, copy/paste, and window switching entirely with hand gestures, and dictates text in Italian or English via a push-to-talk hand gesture that triggers offline Whisper transcription. Aesthetic borrows from the open-source HandConnect project (neon skeleton overlay, particle effects, Web Audio click sounds) but the input layer is real (`@nut-tree-fork/nut-js` driving Win32 `SendInput`), not simulated.

## Tech Stack
| Layer | Technology | Version | Notes |
|-------|-----------|---------|-------|
| App shell | Electron | >= 30.x stable | asar/asarUnpack, Chromium WebRTC mic stack |
| Language | TypeScript | ^5.x | strict mode, zod-validated IPC |
| Hand tracking | `@mediapipe/tasks-vision` HandLandmarker | ^0.10.35 | NEW Tasks Vision API; legacy `@mediapipe/hands` REJECTED |
| Smoothing filter | inline OneEuroFilter | ~30 LOC | mincutoff=1.0, beta=0.007, dcutoff=1.0 |
| STT engine wrapper | `smart-whisper` | ^0.8.x | Native N-API, persistent model in memory |
| STT fallback | `nodejs-whisper` | latest | CLI shell-out if smart-whisper build fails |
| STT model | ggml multilingual `base` (~140 MB) default | n/a | `small` (~466 MB) optional post-install |
| OS input synthesis | `@nut-tree-fork/nut-js` | latest | libnut Win32 SendInput |
| IPC validation | `zod` | ^3.x | Every IPC handler validates renderer input |
| Settings persistence | `electron-store` | latest | JSON, unencrypted |
| Packager | `electron-builder` | latest | portable Win-x64 .exe with asarUnpack |
| Overlay | Canvas 2D + Web Audio | n/a | HandConnect aesthetic, renderer-only |
| Build tooling | Vite (renderer) + tsc/esbuild (main) | latest | |
| Win32 FFI | `koffi` | latest | Password-field guard via Win32 API |

## Core Goals (from PRD §2.1)
- Cursor control end-to-end latency <= 80 ms p95
- Click success rate >= 95 % on 64x64 px target at 30 cm
- Italian/English STT round-trip <= 1.5 s p95 for <= 10 s utterance
- All five MVP shortcuts (Ctrl+C/V, Alt+Tab, Alt+Shift+Tab, Ctrl+Tab) >= 98 % reliability
- Zero stuck-modifier incidents in 4 h dogfood session
- Zero outbound network requests (fully offline)
- Zero transcripts ever persisted to disk
- Tracking >= 30 fps sustained on user's i7 box
- Cold start <= 4 s; RSS <= 400 MB steady state
- False-positive clicks <= 1 per 10 minutes

## Out of Scope (v1 + Phase 2)
- Virtual on-screen keyboard (voice replaces it)
- Multi-monitor support (single primary monitor only)
- macOS or Linux
- Gesture trainer / calibration wizard
- Per-application gesture profiles
- Two-handed compound gestures (beyond pause toggle)
- Telemetry, analytics, crash reporting
- Code signing of the .exe
- WCAG / Section 508 certification
- App-UI internationalization (only dictation input is multilingual)
- Cloud STT
- Admin-elevated input injection
- Click-and-hold / hover-to-click dwell mode

## Key Constraints
- 2-day MVP sprint scope ("Option B"). Phase 2 hardens.
- Right-handed user assumption: Right=cursor/click, Left=PTT/safety.
- Single right-handed Italian/English-speaking developer is the only user.
- Single primary monitor; cursor clamped to display bounds.
- App runs unelevated (UIPI block on elevated foreground windows is accepted).
- No code signing in MVP — SmartScreen warning accepted for personal use.
- Transcripts NEVER persisted, NEVER logged, NEVER echoed in IPC events beyond success/error.
- OSController is the SINGLE allowed importer of `nut-js` (lint rule planned).
