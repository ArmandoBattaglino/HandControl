# HandControl — Gesture Cheatsheet

> Single source of truth for the gesture map. The in-app HUD cheatsheet (toggled with **F1**) renders the same content — keep both in sync if you change one.

**Hand assignment (DEC-013 — default profile is right-handed; the calibration wizard records the user's actual dominant hand):**
- **Right hand** — cursor, click, drag, copy/paste, scissors close.
- **Left hand** — push-to-talk dictation, pause toggle (with right hand), window-switch swipes.
- **Both hands** — pause toggle (open palms held).

All hold thresholds and cooldowns are time-based, in milliseconds (DEC-008). Cooldowns are enforced by the authoritative FSM in `src/main/fsm/FSMReducer.ts`; hold thresholds live in `src/shared/fsm.ts` as `HOLD_THRESHOLDS_MS` and `COOLDOWNS_MS`.

> **v0.2.0 update — cursor mirroring.** The camera image and the skeleton overlay are now mirrored horizontally (Zoom-style) so the cursor follows your hand the way you expect: hand right → cursor right. This is implemented as a single coordinate flip in `IntentEmitter.ts` and the corresponding canvas transform in `OverlayRenderer.ts` — the underlying landmark math is unchanged.

---

## Calibrazione

The **calibration wizard** runs automatically the first time you launch HandControl, and any time the stored calibration is invalid or missing. It is a 5-step flow implemented in `src/renderer/calibration/CalibrationWizard.ts`:

1. **Active rectangle.** Outline the part of the camera frame you want mapped to the screen. Smaller rectangles give finer control but a smaller workspace.
2. **Pinch threshold.** Pinch thumb-to-index a few times so the wizard learns the normalized landmark distance that means "closed" for your hand.
3. **Open-palm radius.** Hold an open palm so the wizard learns your reference fingertip-to-palm radius (used for swipe + pause detection).
4. **Dominant hand.** Choose Left or Right — this becomes the cursor hand for the default profile.
5. **Reference distance.** Hold your hand at a comfortable working distance (~30 cm). The wizard records the bounding-box diagonal so it can detect when you sit closer or farther in subsequent sessions.

Calibration is persisted under `Settings.calibration` (see `src/shared/settings-v2.ts`). Until step 5 finishes, the HUD shows a yellow **calibration banner** and gesture actuation is suppressed.

**Re-running calibration.** Press **F2** to open Settings, switch to the **Calibrazione** tab, and click **Ricalibra**. The wizard restarts in the main window with your existing values pre-filled. Any time the active profile, lighting, or webcam position changes meaningfully, re-run.

---

## Personalizzazione

Press **F2** to open the Settings panel. The four tabs are:

| Tab | What lives there |
|---|---|
| **Gesti** | The binding editor — list of gestures × actions for the active profile, plus profile management. |
| **Calibrazione** | Calibration status + the **Ricalibra** button + numeric overrides for advanced users. |
| **Effetti** | Toggles + per-action colors for the global cursor / click feedback overlay. |
| **Avanzate** | One-Euro filter parameters, click-volume slider, ghost overlay toggle, background-mode + auto-launch toggles, model selection. |

**Editing a binding (Gesti tab).**
- **Add** — press **Aggiungi binding**, pick a gesture and a hand (or "Either"), then choose an action kind. The `ActionEditor` (`src/renderer/settings/ActionEditor.ts`) renders a per-kind form: a button picker for `click`, a key-chord recorder for `shortcut`, a file picker for `launch_app`, a URL field for `open_url`, a textarea for `type_text`, a step-list builder for `macro`, a system-key dropdown for `system`, or no-args for `pause_toggle` / `ptt`.
- **Edit** — click the pencil on a row. Same form opens with the existing values.
- **Delete** — click the trash icon. A confirm dialog protects against accidents.
- **Disable** — toggle the row's switch off. The binding stays in the profile but stops firing.
- **High-risk warning.** Bindings whose action is `shortcut` (raw chord), `launch_app`, `macro`, or `type_text` show a red warning icon. The first time you save such a binding the editor demands an explicit acknowledgement (`highRiskAcknowledged: true` in the schema).
- **Test mode.** A **Prova gesto** button fires the dispatcher in dry-run mode so you can confirm the gesture is detected before it actually clicks/types/launches.

**Profiles.**
- **Switch profile** — open the **system tray menu** (right-click the HandControl icon in the Windows taskbar) and pick from the list. The change is instant; no restart required.
- **Create / rename / delete profile** — F2 → Gesti → profile dropdown → **Gestisci profili**.
- **Import / export** — F2 → Gesti → **Esporta profilo** / **Importa profilo**. Profiles serialize to JSON; the importer runs zod validation and re-checks every high-risk binding (the import always defaults `highRiskAcknowledged` to `false` so you must re-confirm).

The schema for `GestureBinding`, `ActionDescriptor`, and `BindingProfile` lives at `src/shared/bindings.ts`. The runtime dispatcher is `src/renderer/bindings/BindingDispatcher.ts` and the executor is `src/main/actions/ActionExecutor.ts`.

---

## Sicurezza / Pausa

HandControl ships with three independent escape hatches so you can always recover control of your machine.

- **Physical ESC key — panic exit.** ESC is registered as a `globalShortcut` in `src/main/safety/ShortcutGuard.ts`. Pressing it calls `panicReleaseAll()` (releases all 8 modifier keys + any held mouse button) and quits the app cleanly. ESC works regardless of which window has focus and regardless of which profile is active.
- **Both-hands open palms — pause toggle.** Hold both open palms in frame for 1.5 s. The HUD dims, the tray icon changes to the paused variant, and every Intent except `PAUSE_TOGGLE` and `PANIC_EXIT` is dropped at the authoritative FSM with `reason: 'paused'`. Repeat the gesture to resume. The gesture is **not** rebindable in the Gesti tab — pause is anchored at a fixed gesture so it cannot be misconfigured into unreachability.
- **Calibration banner.** While calibration is incomplete or invalid, the HUD shows a persistent yellow banner and actuation stays suppressed. The banner cannot be dismissed without finishing the wizard — this protects new users from accidentally driving the cursor with bad calibration data.

The 200 ms held-modifier watchdog (`src/main/safety/Watchdog.ts`) and the 5-callsite panic-release rule (DEC-007) are unchanged from v0.1.0.

---

## Full gesture map

| Gesture | Hand | Action | Hold | Cooldown | OS effect |
|---|---|---|---|---|---|
| Pinch thumb-index (brief) | Right | Click | 150 ms then release < 400 ms | 300 ms | Left mouse click |
| Pinch thumb-middle (brief) | Right | Right-click | 150 ms then release < 400 ms | 300 ms | Right mouse click |
| Pinch thumb-index (held ≥ 400 ms) | Right | Drag | 400 ms to engage | — | Left mouse button held; cursor drag |
| Pinch released (after drag) | Right | Drag end | — | — | Left mouse button released |
| Closed fist | Left | Push-to-talk dictation | 250 ms to start | 800 ms after stop | Whisper transcription → typed at focus |
| Scissors close (index+middle snap) | Right | Copy | edge | 500 ms | Ctrl+C |
| Palm flick down (open palm → fast Y velocity) | Right | Paste | edge | 500 ms | Ctrl+V (clipboard preserved) |
| Swipe right | Left | Next window | 300 ms velocity window | 500 ms | Alt+Tab |
| Swipe left | Left | Previous window | 300 ms velocity window | 500 ms | Alt+Shift+Tab |
| Swipe up | Left | Next tab (browser) | 300 ms velocity window | 500 ms | Ctrl+Tab |
| Open palms (both hands) | Both | Pause toggle | 1500 ms | 1500 ms | Suspends/resumes input actuation |
| Physical **ESC** key | — | Panic exit | — | — | `panicReleaseAll()` then `app.quit()` |

Cursor movement is implicit: while the right-hand label is `idle` (no pinch, no fist, no scissors), the filtered index fingertip drives the cursor at ~30 Hz, smoothed by the One-Euro filter (`mincutoff=1.0, beta=0.007, dcutoff=1.0`).

---

## Gesture reference (ASCII)

```
   PINCH THUMB-INDEX (CLICK / DRAG)         PINCH THUMB-MIDDLE (RIGHT-CLICK)
        _                                          _
       (.)                                        (.)
       ╱│╲   thumb tip touches                    ╱│╲   thumb tip touches
      ╱ │ ╲      index tip                       ╱ │ ╲      middle tip
     ╱  │  ╲                                    ╱  │  ╲
   index thumb                                index middle thumb
```

```
   CLOSED FIST (PTT — left hand)            OPEN PALM (PAUSE — both hands)
        _                                          _
       ( )    all 4 fingertips                    ( )    all fingers extended
       ╱ ╲       below the                       ╱│╲       above the
      ╱   ╲      palm center                    ╱ │ ╲      palm center
     ───────                                  ╱──┼──╲
                                              ╲  │  ╱
                                               ╲ │ ╱
```

```
   SCISSORS CLOSE (COPY)                    PALM FLICK DOWN (PASTE)
        _                                          _
       (.)    index + middle                      (.)
       ╱│╲       extended,                        ╱│╲   open palm with
      ╱ │ ╲      then pinched                    ╱ │ ╲      fast downward
     ╱  │  ╲      together                      ╱  │  ╲     wrist velocity
   ───────                                    ───────
```

```
   SWIPE LEFT/RIGHT/UP (left hand)
       ←  ─ ─ ─ ─ ─ ─ ─→            wrist crosses 0.6 normalized-units/sec
       ↑                              along its dominant axis within a 300 ms
       │                              moving window. Y-up is "next tab".
       │
```

These ASCII sketches are mnemonic only — see `src/renderer/tracking/GestureClassifier.ts` for the actual landmark math. The classifier is pure (no `Date.now()`, no DOM, no Node imports), driven entirely by the 21-landmark MediaPipe output.

---

## States and transitions

The FSM has six modes, mutually exclusive. PAUSED is reachable from anywhere.

| State | When | What actuates |
|---|---|---|
| `IDLE` | App start, or no hand visible for ≥ 500 ms | Cursor frozen at last position |
| `CURSOR` | Right hand visible, no gesture engaged | Filtered fingertip → cursor move |
| `CLICKING` | Brief pinch released within 400 ms after a 150 ms hold | One discrete click event |
| `DRAGGING` | Pinch held ≥ 400 ms | Left mouse button held; cursor follows |
| `DICTATING` | Left fist held ≥ 250 ms | PCM streamed to main; transcribe on release |
| `PAUSED` | Both palms held ≥ 1500 ms, or panic | No actuation; tracking continues for HUD |

While `DICTATING`, cursor/click/shortcut Intents are suppressed at the renderer's advisory FSM and rejected by the main reducer. While `PAUSED`, every Intent except `PAUSE_TOGGLE` and `PANIC_EXIT` is dropped with `reason: 'paused'`.

---

## Tips

**Hand position.** Sit ~30 cm from the camera with your hand inside the frame. A plain background and even lighting dramatically improve landmark stability. Glare on the lens or a backlit window will cause the One-Euro filter to chase noise — your cursor will visibly jitter.

**Lighting.** Daylight or a desk lamp pointed at your hand (not at the camera) is fine. Avoid pure overhead light that throws hand shadows over the palm.

**Recovering from a stuck state.** If the cursor freezes, the wrong button is held, or a modifier feels stuck — press the physical **ESC** key. ESC is wired through `globalShortcut` in `src/main/safety/ShortcutGuard.ts` to call `panicReleaseAll()` (releases all 8 modifier keys + any held mouse button), then quits the app cleanly. There is also a 200 ms watchdog (`src/main/safety/Watchdog.ts`) that will auto-release modifiers and toast a warning if anything is held for more than 2 s with no Intent activity.

**Drag vs click disambiguation.** A pinch held between 150 ms and 400 ms fires a click on release. A pinch held ≥ 400 ms enters `DRAGGING` — release ends the drag. If you mean to click but trigger a drag, just release without moving.

**PTT and clipboard.** Dictation pastes the transcript via `pasteWithClipboardRestore` — your existing clipboard is saved, the transcript is written + Ctrl+V'd, and the clipboard is restored 150 ms later (FR-V-06).

**Password fields.** The PasswordFieldGuard checks the focused window before pasting transcripts. Native Win32 password `Edit` controls (with the `ES_PASSWORD` style) and several common browser/Electron password-field title hints (en + it: "password", "sign in", "log in", "login", "accedi", "autenticazione") are detected and dictation is refused with a toast. Unusual page chrome may slip past the heuristic — if you need to dictate into a sensitive field, don't.

**Tuning sensitivity.** Press **F2** to open the Settings panel. The advanced section exposes the One-Euro filter parameters (`mincutoff`, `beta`, `dcutoff`) and the click-volume slider. The defaults `(1.0, 0.007, 1.0)` are the locked Casiez-2012 values that ship with the app. If your cursor over-shoots small targets, increase `mincutoff`. If it lags fast motion, increase `beta`. Settings persist via `electron-store`; live-reload propagates through the `settings:updated` reverse event without restarting the app.

**Pause when stepping away.** Hold both open palms in frame for 1.5 s to toggle PAUSE. The HUD dims and the tray icon changes. Repeat the gesture to resume. Closing the main window also pauses unless `backgroundMode` is enabled in Settings.

---

_Cross-references: PRD §3 (user stories), PRD §4 (functional requirements), PRD §7 (FSM), PRD §11 (component spec). Decision log: `docs/memory/DECISIONS.md`._
