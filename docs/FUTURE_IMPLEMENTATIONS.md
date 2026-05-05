# HandControl — FUTURE IMPLEMENTATIONS (Fase 2 backlog and beyond)

**Status of this document**: living backlog
**Owner**: project-manager
**Last updated**: 2026-05-04
**Predecessor**: `docs/TASK_PLAN.md` (v0.1.0 — shipped), `docs/TASK_PLAN_v2.md` (Fase 1 — in planning)

---

## How to use this document

Each item below is a **ready-to-pick-up backlog ticket**, not a wishlist entry. When Fase 1 ships and you (future-self / future agent) come back here looking for "what's next", do this:

1. Re-read `docs/memory/DECISIONS.md` to remember why each item was deferred — the constraints that made it Fase 2 may still hold.
2. Run Fase 1 in dogfood for **at least one full week** before picking the next item; real usage is the only honest signal for prioritization.
3. Pick **one** ticket from Tier A, fully scope it into a `TASK_PLAN_v3.md` using the same area/component/test-gate structure as `TASK_PLAN_v2.md`, then start.
4. Do not pull from Tier B/C/D out of order without an explicit reason (cost, security incident, platform request, etc.) — Tier A items have the highest expected value per hour invested.

Ticket fields are uniform: **Why Deferred**, **Scope**, **Acceptance Sketch** (3–5 bullets), **Effort Estimate**, **Dependencies on Fase 1**, **Risks**.

---

## Priority tiers — at a glance

| Tier | Theme | Ticket count | When to pick |
|------|-------|--------------|--------------|
| **A** | Likely-next-after-Fase 1 — high value, moderate effort | 4 | First sprint after Fase 1 ships and dogfood week passes |
| **B** | Strategic — high effort or high risk, but transformative | 4 | Only after Tier A is exhausted, or in response to a strong signal (user demand, opportunity) |
| **C** | Distribution / production-readiness | 4 | Triggered by external need: signing required for distribution, OS expansion, opt-in telemetry needs |
| **D** | Nice-to-have polish | 3 | Filler items for short sprints, or when a specific UX pain point is reported |

Total: **15 tickets**.

---

## Tier A — Likely-next-after-Fase 1

These are the items the project-manager expects to pull first. They build directly on Fase 1 components, have moderate effort (≤8h each except #6), and high expected user-value.

---

### A1. Auto-switch binding profile by foreground app

**Why Deferred from Fase 1**
Fase 1 explicitly chose manual profile switching only (decision **4d=b** in DECISIONS.md). Win32 foreground-window detection has many edge cases — UWP apps, modal dialogs, browser tabs that look like apps — and the project did not want to ship that risk in v0.2.0.

**Scope**
- Add a Windows-side foreground-window watcher that polls or hooks `GetForegroundWindow` + `GetWindowThreadProcessId` + `QueryFullProcessImageName` on a 250ms tick.
- Match the executable basename (and optionally window class name) against a per-profile "applies to" list.
- When a match is found, switch the active `BindingProfile` in the renderer via a debounced IPC event.
- Add a "applies to" multi-input field in the BindingProfileEditor UI.
- Show a tray notification "Switched to profile: Photoshop" when switch happens.

**Acceptance Sketch**
- [ ] User opens Photoshop → tray shows "Switched to profile: Photoshop" within 500ms
- [ ] User Alt-Tabs back to Chrome → tray shows "Switched to profile: Default"
- [ ] Rapid app switching (Alt-Tab spam) does not produce a switch storm — debounced to ≥800ms minimum dwell
- [ ] BindingProfileEditor shows "Applies to:" field with tag-input for executable names
- [ ] Manual profile switch from tray takes precedence and disables auto-switch for 30s

**Effort Estimate**: 4–5 hours

**Dependencies on Fase 1**: `BindingProfile` storage, `BindingProfileEditor` UI, IPC channel for active-profile changes

**Risks**
- Profile churn when user has many windows open
- UWP apps don't expose a stable executable path; may need heuristic
- Foreground polling at 250ms = ~14k IPC calls/hour; needs to throttle when app does not change

---

### A2. Voice dictation reliability work

**Why Deferred from Fase 1**
Fase 1 inherits the smart-whisper module from v0.1.0 with the explicit Option-B sprint decision: "may ship fragile, document the limitation". Real reliability work is its own mini-project.

**Scope**
- Implement a `nodejs-whisper` fallback path: try `smart-whisper` first; on init failure, fall back to `nodejs-whisper`.
- Add a startup probe that detects GPU acceleration availability (CUDA / DirectML) and selects the best backend.
- Bench Italian-language accuracy on a 50-utterance test set across `tiny`, `base`, `small` models; document trade-offs.
- Add an in-app "small model auto-upgrade" flow: if the user transcribes >20 utterances and accuracy estimate is poor, prompt to download the `small` model.
- Surface backend health in Settings → Voce ("Backend attivo: smart-whisper, GPU: no, modello: base").

**Acceptance Sketch**
- [ ] If smart-whisper init fails, app boots successfully on nodejs-whisper fallback (verified by force-corrupting smart-whisper artifacts)
- [ ] GPU probe reports correctly on a CUDA machine and on a CPU-only machine
- [ ] Italian benchmark suite produces a CSV: `model,wer,latency_ms` with at least 50 samples
- [ ] Auto-upgrade prompt appears once after threshold reached, not on every utterance
- [ ] Settings → Voce shows live backend health indicators

**Effort Estimate**: 6–8 hours (excluding benchmark dataset capture, which is another 2–4h)

**Dependencies on Fase 1**: `VoiceDictationService` from v0.1.0 (still present), Settings → Voce panel

**Risks**
- Native module variance across Windows versions
- nodejs-whisper licensing review needed before bundling
- Auto-upgrade download UX must respect zero-network policy or be opt-in per session

---

### A3. Multi-user calibration profiles

**Why Deferred from Fase 1**
Fase 1 = single-user MVP per explicit decision **2e=a**. Adding multi-user before single-user is solid would have ballooned the calibration UX scope.

**Scope**
- Introduce a `UserProfile` entity: `{ id, displayName, calibration, bindingProfileId }`.
- Per-user pinch threshold, per-user `referenceHandSize`, per-user default binding profile.
- Tray menu gets a "Active user: [name] ▾" submenu; switching is one click.
- Settings page: list users, add/remove/rename, mark default.
- First-launch flow: ask "Quanti useranno questo PC?" — if >1, walk through calibration for each.

**Acceptance Sketch**
- [ ] User adds "Anna" + "Marco"; each completes calibration; switching from tray applies the matching pinch threshold within 100ms
- [ ] Each profile remembers its own active BindingProfile selection
- [ ] Removing the active user reverts to default; never leaves system without a profile
- [ ] Migration: existing v0.2.0 users boot into a single auto-created "Default user" with their existing calibration
- [ ] Disk: profiles stored in `userData/profiles/<id>.json`, atomic write

**Effort Estimate**: 4–6 hours

**Dependencies on Fase 1**: `BindingProfile` system (referenced by id), Calibration storage (becomes per-user), Settings UI shell

**Risks**
- Profile-switch ergonomics — users may forget to switch and complain about miscalibration
- Per-user pinch threshold can confuse households where users share the PC casually
- Per-user model files (if combined with A2 small-model upgrade) could balloon disk usage

---

### A4. Hand size / camera distance auto-recalibration

**Why Deferred from Fase 1**
Fase 1 calibration is a one-shot wizard — the user holds their hand at a representative distance, app captures `referenceHandSize`, done. If the user gradually moves closer/farther over hours of use, the gain drifts.

**Scope**
- Maintain a rolling-median estimator of detected hand bounding-box diagonal across the last `N=600` frames (~20s at 30fps).
- When the rolling median deviates from `referenceHandSize` by more than 25% for ≥10 consecutive seconds, gently nudge the effective `referenceHandSize` toward the new median (low-pass filter, time constant ~30s).
- Expose a Settings toggle "Auto-ricalibrazione distanza camera" (default: ON).
- Show a subtle tray-icon hint when recalibration is actively happening ("ricalibrando…").

**Acceptance Sketch**
- [ ] User moves from 60cm to 90cm from camera; cursor sensitivity stabilizes within 30s without manual recalibration
- [ ] Toggling auto-recal OFF freezes `referenceHandSize` to the wizard value
- [ ] Recalibration never produces a sudden jump — always smooth interpolation
- [ ] When hand is absent for >5s, recalibration pauses (no drift toward zero)
- [ ] Diagnostic log captures every nudge: timestamp, old size, new size, delta

**Effort Estimate**: 3 hours

**Dependencies on Fase 1**: `referenceHandSize` field already in calibration store; `HandTracker` already produces bounding box

**Risks**
- "The cursor moved more sluggishly today" UX confusion; needs the tray hint to make it visible
- Bad actors: user holds a printed picture of a hand at a different distance — auto-recal would wrongly adapt. Mitigate with: only adapt while pinch and palm-open transitions look natural.

---

## Tier B — Strategic

High effort or high risk, but each one would substantially change what HandControl is. Pick one only when there is a clear reason (user demand pattern, partnership, security incident).

---

### B1. Custom gesture training (ML)

**Why Deferred from Fase 1**
Fase 1 explicitly excluded ML training (decision: "Fase 1 = rebind existing gestures + simple composites only"). Adding training is a multi-week mini-project.

**Scope**
- Dataset capture UX: user records 30–50 samples of a new named gesture from multiple angles/distances. App stores landmark vectors (not video).
- Lightweight classifier on top of MediaPipe landmarks: KNN baseline, optional fine-tuned MLP for accuracy.
- Inference path runs in parallel to the existing rule-based `GestureClassifier`, with the user-trained gesture as an additional output class.
- Evaluation: train/test split shown to user; accuracy ≥85% required before the gesture becomes bindable.
- UI for managing custom gestures: list, retrain, delete, export.

**Acceptance Sketch**
- [ ] User records a "rock" gesture (closed fist with thumb-pinky out), trains, gets ≥85% reported accuracy
- [ ] After training, "Rock" appears as a bindable gesture in `BindingProfileEditor`
- [ ] Inference adds <2ms to per-frame latency
- [ ] Dataset persists in `userData/gestures/<gesture-id>/landmarks.bin` (binary, no video)
- [ ] Retraining flow: add 20 more samples, accuracy goes up or warning shown

**Effort Estimate**: 2–3 weeks (full mini-project)

**Dependencies on Fase 1**: existing `GestureClassifier` as fallback chain; binding system that accepts arbitrary gesture-id strings

**Risks**
- ML accuracy varies wildly per user; floor of 85% may be unreachable for some
- Dataset bias if user records all samples in same lighting
- Retraining UX must not become a chore
- Model bundling — if MLP, do we ship weights? Per-user weights in userData?

---

### B2. Marketplace for binding profiles

**Why Deferred from Fase 1**
Import/export JSON in Fase 1 enables this manually. The marketplace is the social layer on top — a separate product with separate infra.

**Scope**
- Simple registry: a small website/API where users can publish profile JSONs (anonymously or under a handle).
- Curated categories: "Photoshop pro set", "Twitch streamer set", "Premiere Pro editor", "Italian writer (dictation tweaks)".
- In-app "Browse marketplace" panel that lists, previews, and one-click installs profiles.
- Profile signing: each marketplace entry must be signed (lightweight, GPG-style or app-managed key).
- Rating/reporting layer.

**Acceptance Sketch**
- [ ] User browses marketplace from in-app panel, sees ≥10 profiles at launch
- [ ] One-click install puts the profile into the user's BindingProfile list, marked "from marketplace"
- [ ] Profile signature is verified before activation; unsigned/tampered profiles are rejected
- [ ] User can publish their own profile from BindingProfileEditor → "Publish to marketplace"
- [ ] Marketplace is read-only without account, write requires anonymous-but-stable identity

**Effort Estimate**: 2–3 weeks (mini SaaS: web frontend + API + signing key management + moderation tooling)

**Dependencies on Fase 1**: import/export JSON in `BindingProfile`, profile schema versioning

**Risks**
- Moderation burden — even a small registry attracts spam
- Profile signing infra is not trivial
- Conflicts with **execute_script** ticket (#B3) if marketplace profiles ever contain executables — must remain pure declarative for safety

---

### B3. Arbitrary script/exe execution as ActionDescriptor

**Why Deferred from Fase 1**
Major security risk. Fase 1 has the explicit "NOT IN MVP" decision (4b option x): a malicious binding profile could execute anything. Adding this without a real sandbox is a footgun.

**Scope**
- New `ActionDescriptor` variant: `{ kind: 'execute_script', path: string, args: string[], cwd?: string }`.
- Execution requires: explicit user confirmation per binding the first time it fires, signature check on the binary, optional sandboxed execution (low-rights account or AppContainer on Windows).
- "Trusted binaries" allowlist in Settings, viewable and revocable.
- Logging: every execution is recorded in a security log visible to the user.
- Default: signed-only. A toggle to allow unsigned exists, with a strong warning dialog the first time.

**Acceptance Sketch**
- [ ] User binds "fist" to launch `notepad.exe`; first trigger shows confirm dialog; subsequent triggers execute silently
- [ ] Binding to an unsigned script triggers a "are you sure?" with a clear warning
- [ ] Security log shows: timestamp, gesture, binary path, exit code
- [ ] Revoking trust from a binary causes the next trigger to re-prompt
- [ ] Binding profile JSON containing `execute_script` and imported from elsewhere shows a "this profile contains code execution" banner

**Effort Estimate**: 8–12 hours including security review pass

**Dependencies on Fase 1**: `ActionDescriptor` type system, BindingProfile import flow (must show warnings)

**Risks**
- Arbitrary code execution = highest-impact attack surface in the whole app
- Supply-chain via shared profiles (couples with #B2)
- Sandbox escape on Windows is nontrivial; AppContainer adoption needs research

---

### B4. Scenario 3 from original PRD: presentations / DJ scrub / kitchen mode

**Why Deferred from Fase 1**
Original v0.1.0 PRD explicit non-goal. Fase 1 stayed focused on general-purpose desktop control.

**Scope**
- Each scenario is a small UI mode + a preset BindingProfile + scenario-specific affordances.
- Presentation mode: full-screen slide-preview overlay, swipe-left/right gestures snap to next/prev.
- DJ mode: scrub timeline with hand-horizontal-velocity, two-hand pinch zoom on waveform.
- Kitchen mode: large-button overlay with timer + recipe step navigation, aggressive false-positive rejection (greasy hands, partial occlusion).
- Mode switcher in tray; each mode disables irrelevant gestures to reduce false fires.

**Acceptance Sketch (per scenario)**
- [ ] Scenario activated from tray; UI overlay appears within 500ms
- [ ] Scenario-specific BindingProfile becomes active; previous profile restored on exit
- [ ] At least 3 scenario-specific gestures wired and verified
- [ ] Exit with: gesture, keyboard ESC, or tray menu

**Effort Estimate**: 1–3 days per scenario, so 3–9 days for all three

**Dependencies on Fase 1**: BindingProfile system, gesture binding, overlay rendering

**Risks**
- Each scenario has its own ergonomics that need real-world testing in that scenario (live presentation, real DJ booth, actual kitchen)
- Overlay rendering may conflict with full-screen apps

---

## Tier C — Distribution / production-readiness

External-need-driven. Pick when distribution channel, OS expansion, or compliance becomes a requirement.

---

### C1. macOS / Linux support

**Why Deferred**
v0.1.0 + v0.2.0 are Windows-11 only. Stack is mostly cross-platform but key components are Windows-bound: `@nut-tree-fork` (input synthesis), `koffi`-based `user32` password-field guard, login-item registration, native window enumeration.

**Scope**
- Per-platform `OSController` backend: macOS uses CGEvent + Accessibility API; Linux uses uinput + AT-SPI / X11.
- Per-platform `PasswordFieldGuard`: macOS Accessibility API role detection; Linux AT-SPI role detection.
- Per-platform autostart: macOS `LaunchAgents`, Linux `~/.config/autostart`.
- Per-platform installer: dmg for macOS, AppImage + deb for Linux.

**Acceptance Sketch**
- [ ] macOS build runs cursor-control + click + scroll + dictation on macOS 14+
- [ ] Linux build runs the same on Ubuntu 22.04+ (Wayland and X11 sessions both)
- [ ] Password-field guard verified to suppress capture in Safari/Firefox login on each OS
- [ ] Autostart toggle works in Settings on each OS
- [ ] CI builds all three OS targets

**Effort Estimate**: 2–3 weeks per OS

**Dependencies on Fase 1**: most components must first be refactored to platform-agnostic interfaces with Windows as the only adapter

**Risks**
- macOS Accessibility API requires user-grant flow with clear UX
- Wayland on Linux has fundamentally different input-injection model than X11; may not be possible without compositor cooperation
- Per-OS notarization/signing infra needed

---

### C2. Code-signing + auto-update

**Why Deferred**
MVP accepts SmartScreen warning. There is no distribution channel yet. Signing requires a paid certificate.

**Scope**
- Acquire Authenticode certificate (DigiCert or similar; ~$300/yr).
- Configure `electron-builder` to sign installer + auto-update artifacts.
- Set up a signed auto-update channel (S3-backed or GitHub Releases).
- Implement integrity verification on update (fail closed if signature invalid).
- Settings → "Check for updates" button + auto-check toggle.

**Acceptance Sketch**
- [ ] Installer is signed; SmartScreen no longer warns (after enough installs build reputation)
- [ ] App auto-checks for updates daily, prompts user before applying
- [ ] Tampered update artifact is rejected; app continues on current version
- [ ] User can opt out of auto-update entirely
- [ ] Update-channel config visible in Settings (stable / beta selectable later)

**Effort Estimate**: 6–8 hours of work + cost of certificate + ~1 week of corporate paperwork to acquire it

**Dependencies on Fase 1**: stable installer artifact

**Risks**
- Certificate compromise (store private key in a hardware token or signing service)
- Update server availability — must fail gracefully if offline (zero-network policy still respected at runtime)

---

### C3. Telemetry (opt-in only)

**Why Deferred**
Zero-network policy in v0.1.0 was explicit. No telemetry of any kind shipped.

**Scope**
- Opt-in flag at first launch, default OFF, toggle in Settings.
- Aggregated metrics only: gesture frequency counts (per gesture, per day, no transcripts/landmarks), calibration completion rate, dictation success rate (utterance length only, no content), crash counts.
- Endpoint: minimal HTTPS POST to a self-hosted aggregator. No third-party analytics SDK.
- User-visible "what we send" dialog with example payload before opt-in.
- One-click "delete all my data" that fires a deletion request.

**Acceptance Sketch**
- [ ] App boots with telemetry OFF by default; no network call made
- [ ] Opt-in dialog explains exactly which fields are sent, with an example payload
- [ ] Each opt-in user generates ≤1 POST/day with ≤2KB payload
- [ ] No transcripts, landmarks, frame data, or PII ever leave the machine
- [ ] Delete-my-data button works and shows confirmation

**Effort Estimate**: 6–10 hours including basic aggregator infra

**Dependencies on Fase 1**: none (orthogonal)

**Risks**
- Privacy concerns — even opt-in telemetry can damage trust if rolled out clumsily
- GDPR / DSA compliance for EU users (the project is Italian-language; this is a real concern)

---

### C4. Accessibility / large-text mode

**Why Deferred**
v1 PRD explicit non-goal. The irony of a hand-control app being inaccessible to motor-impaired users is acknowledged but did not fit MVP scope.

**Scope**
- High-contrast theme, large-text scaling (1.25x / 1.5x / 2x).
- Screen-reader-friendly Settings (proper ARIA roles, keyboard focus order).
- Keyboard-only navigation through entire Settings + BindingProfileEditor.
- Voice prompts during calibration wizard for users who cannot read the screen comfortably.
- Color-blind safe gesture indicator palette.

**Acceptance Sketch**
- [ ] NVDA / Narrator can navigate the entire Settings page and read every control
- [ ] Tab/Shift-Tab traversal hits every interactive element in logical order
- [ ] Calibration wizard plays Italian audio prompts when "voice prompts" toggle is ON
- [ ] High-contrast theme passes WCAG AA contrast ratio for all text
- [ ] All gesture-state indicators are distinguishable in monochrome

**Effort Estimate**: 1–2 weeks

**Dependencies on Fase 1**: Settings shell, theming system, calibration wizard

**Risks**
- Audio prompts during calibration could pick up the user's own voice and confuse the (eventually) live dictation backend; must mute mic during prompt playback

---

## Tier D — Nice-to-have

Filler items. Pull when sprint capacity is short or when a specific pain point is reported.

---

### D1. Stuck-modifier diagnostics dashboard

**Why Deferred**
v0.1.0 already has `panicReleaseAll` + watchdog. The diagnostic overlay is an extra observability layer, not a fix.

**Scope**
- Top-right corner overlay (always-on-top, click-through), only visible while at least one modifier is held by HandControl.
- Shows: "Held: Ctrl Shift" (icons + names).
- Click on overlay → opens panic-release dialog.
- Settings toggle: "Show held-modifier overlay" (default ON).

**Acceptance Sketch**
- [ ] User triggers a Ctrl-hold gesture; overlay appears within 100ms showing "Ctrl"
- [ ] Releasing the gesture removes the overlay within 100ms
- [ ] Overlay is click-through except for its own area
- [ ] Overlay never blocks user input on the underlying app

**Effort Estimate**: 2 hours

**Dependencies on Fase 1**: ModifierState manager (already in v0.1.0)

**Risks**
- Always-on-top overlay can fight with full-screen apps (games, presentations) — needs a per-app suppression list eventually

---

### D2. Per-application gesture profiles (manual scoping labels)

**Why Deferred**
Mostly redundant with **A1** if auto-switch ships. Useful even without auto-switch as a manual labeling/discovery aid. Could move into Fase 1 if time permits.

**Scope**
- Each `BindingProfile` gets an optional `appliesTo: string[]` field (window class names or executable basenames).
- BindingProfileEditor surfaces this as a tag-input.
- Profile list view shows the labels as chips next to the profile name.
- No automatic switching (that's #A1) — purely descriptive metadata for the user.

**Acceptance Sketch**
- [ ] User adds "photoshop.exe" to a profile's appliesTo; chip appears in profile list
- [ ] Field validates against duplicates and empty strings
- [ ] Field is optional and defaults to empty
- [ ] Schema version bumped; older profiles auto-migrate with empty `appliesTo`

**Effort Estimate**: 2–3 hours

**Dependencies on Fase 1**: `BindingProfile` schema, `BindingProfileEditor` UI

**Risks**
- Users may expect auto-switching when they see this field, then be disappointed it's only metadata. Tooltip must be explicit: "etichetta — non cambia profilo automaticamente"

---

### D3. Auto-detect webcam change → re-prompt calibration

**Why Deferred**
User explicitly chose "wizard only at first launch, no auto re-trigger". Plus `deviceId` is unstable across reboots/driver updates on Windows — false positives would be annoying.

**Scope**
- Stable webcam fingerprint = combination of `deviceId` + `label` + `groupId` with tolerance for one-of-three changes.
- On boot, compare fingerprint against last-known. If meaningful change detected, show a confirmation dialog "Hai cambiato webcam? Vuoi ricalibrare?" — never auto-launch the wizard.
- Settings option to permanently dismiss "do not ask again for this fingerprint".

**Acceptance Sketch**
- [ ] User unplugs Logitech, plugs in different model → next launch shows the dialog
- [ ] User unplugs and replugs same Logitech (deviceId may change) → no false-positive dialog due to fingerprint tolerance
- [ ] User clicks "no" → app continues with existing calibration; dialog does not reappear for same fingerprint
- [ ] User clicks "yes" → calibration wizard launches

**Effort Estimate**: 3–4 hours

**Dependencies on Fase 1**: calibration storage, webcam enumeration

**Risks**
- False positives are very annoying — fingerprint tolerance must be conservative
- Driver updates on Windows can shift `groupId` without the user changing physical hardware

---

## Cross-references — which Fase 1 components each item builds on

| Ticket | Fase 1 components it depends on |
|--------|---------------------------------|
| A1 Auto-switch profiles | BindingProfile storage, BindingProfileEditor, IPC active-profile channel |
| A2 Voice reliability | VoiceDictationService, Settings → Voce panel |
| A3 Multi-user profiles | BindingProfile (referenced by id), Calibration storage, Settings shell |
| A4 Hand size auto-recal | referenceHandSize, HandTracker bbox output |
| B1 Custom gesture training | GestureClassifier (fallback chain), binding system w/ arbitrary gesture-ids |
| B2 Marketplace | BindingProfile import/export, profile schema versioning |
| B3 Execute_script action | ActionDescriptor type system, BindingProfile import warnings |
| B4 Scenario modes | BindingProfile system, gesture binding, overlay rendering |
| C1 macOS/Linux | All Windows-specific adapters need refactor to interface-first |
| C2 Code-signing | Stable installer artifact |
| C3 Telemetry | None (orthogonal) |
| C4 Accessibility | Settings shell, theming, calibration wizard |
| D1 Modifier diagnostics | ModifierState manager (v0.1.0) |
| D2 Per-app labels | BindingProfile schema, BindingProfileEditor |
| D3 Webcam-change re-prompt | Calibration storage, webcam enumeration |

---

## Closing notes for the future

When picking up Fase 2:

1. **Revisit `docs/memory/DECISIONS.md` first.** Every "Why Deferred" line above traces back to a decision that may or may not still hold. Re-validate before building.
2. **Run dogfood on Fase 1 for at least one full week** before committing to a Fase 2 ticket. Real usage produces real signal — bug reports, feature pull, ergonomics complaints — that beats any speculation in this document.
3. **Then prioritize.** Default order is A1 → A2 → A3 → A4. Re-order only if dogfood signal demands it.
4. **Scope formally.** Whichever ticket you pick, write a `TASK_PLAN_v3.md` with the same area / component / TEST GATE / area-checkpoint structure as `TASK_PLAN_v2.md`. No shortcuts.
5. **Update this file when you finish a ticket** — move it to a "DONE" section at the bottom with the version it shipped in, so the backlog stays honest.

---

*End of FUTURE_IMPLEMENTATIONS.md — 15 backlog tickets across 4 tiers.*
