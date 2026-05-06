# BUG-04 — Tracking Zero-Gap Task Plan

> Task plan derivato da `docs/debug/BUG-04-tracking-zerogap-plan.md`.
>
> Date: 2026-05-06 · Tests baseline: 724/724 verdi · Owner: implementation session.
>
> **Ogni task ha:** ID univoco, file:line target, criterio "DONE", test associato, log pattern (se applicabile per E2E utente).

---

## Convenzioni di logging per E2E

Tutti i log diagnostici nuovi userano il prefisso `[track-XXX]` per essere forwardati allo stdout main automaticamente (vedi `AppShell.ts` console-message filter). I prefissi specifici:

| Prefisso | Significato |
|---|---|
| `[track-init]` | Init / recreate del HandLandmarker |
| `[track-loss]` | Right hand absent ≥ 5 frame (già esistente) |
| `[track-recovery]` | Right hand return dopo loss (già esistente) |
| `[track-ts-clamp]` | Timestamp non-monotonic clamped (Fase 1) |
| `[track-reentry]` | Tick droppato per re-entry gate (Fase 1) |
| `[track-recreate]` | Detector recreate triggered (Fase 1+2) |
| `[track-empty]` | Empty-frame watchdog tripped (Fase 1) |
| `[track-throw]` | detectForVideo threw (Fase 1) |
| `[track-gpu]` | WebGL context lost / restored (Fase 2) |
| `[track-pump]` | rVFC vs setInterval kind (Fase 2) |
| `[track-diag]` | Diagnostics dump (Fase 3) |

In dogfood l'utente può grep-pare il log per `[track-` e vedere tutto in un colpo.

---

## FASE 1 — Smoking gun fix (CRITICA)

### TASK-04-01 — Monotonic timestamp clamp + re-entrancy gate
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Esiste `private lastTs: number = -1`
  - Esiste `private inFlight: boolean = false`
  - Esiste helper `private nextTs(): number` con clamp `lastTs + 0.001` se `tMs <= lastTs`
  - In `tick()`: early-return se `this.inFlight === true`; set `inFlight=true` prima di `detectForVideo`, reset in `finally`
  - Sostituito `const t = performance.now()` → `const t = this.nextTs()` nel tick
  - Log `[track-ts-clamp] ts=N lastTs=M` quando clamp scatta (rate-limited a 1/sec per non spammare)
  - Log `[track-reentry] dropping tick` quando `inFlight` blocca un tick (rate-limited 1/sec)
- **Test:** unit test che 5 chiamate `tick()` con timestamp `[100, 100, 100, 99, 101]` → `detectForVideo` chiamato con `[100, 100.001, 100.002, 100.003, 101.001]` e `lastTs` finale = 101.001

### TASK-04-02 — Try/catch + scheduleRecreate on throw
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Estratto `private async createLandmarker(): Promise<HandLandmarker>` da `init()`
  - Esiste `private lastRecreateAt: number = 0`
  - Esiste `private async scheduleRecreate(reason: string): Promise<void>` con rate-limit 5000ms
  - Il body di `tick()` wrappato in try/catch: on catch chiama `void this.scheduleRecreate('throw')` + log `[track-throw] error=${e.message}`
  - `scheduleRecreate`: locks `inFlight=true`, close vecchio landmarker (try/catch), crea nuovo, reset `lastTs=-1`, reset `consecutiveEmptyFrames=0`, log `[track-recreate] reason=${reason} latencyMs=${X}`
- **Test:** unit test mocka `detectForVideo` per throw "wasm error"; verifica che `createLandmarker` viene chiamato 1 volta

### TASK-04-03 — Empty-frame watchdog
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Costante `EMPTY_WATCHDOG_THRESHOLD = 30` (≈ 1s a 30fps)
  - Campo `private consecutiveEmptyFrames: number = 0`
  - In `tick()` dopo `detectForVideo`: se `result.landmarks.length === 0` → `consecutiveEmptyFrames++`; altrimenti reset a 0
  - Quando `consecutiveEmptyFrames === threshold` E `v.videoWidth > 0`: trigger `void this.scheduleRecreate('empty-watchdog')` + log `[track-empty] consecutiveFrames=${threshold} → recreate`
- **Test:** mocka `detectForVideo` per ritornare 30 risultati `{landmarks:[]}` consecutivi → `createLandmarker` viene richiamato

### TASK-04-04 — Canvas 0×0 fix
- **File:** `src/renderer/tracking/HandTracker.ts:158-163`
- **DONE quando:**
  - Skip frame (return) se `videoWidth <= 0 || videoHeight <= 0`
  - Resize canvas SOLO quando `vw > 0 && vh > 0 && (c.width !== vw || c.height !== vh)`
- **Test:** mocka `videoWidth=0 videoHeight=0`; tick non chiama `detectForVideo`

### TASK-04-05 — Confidence revert + commento aggiornato
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - `minHandDetectionConfidence: 0.5` (revert)
  - `minTrackingConfidence: 0.5` (revert)
  - `minHandPresenceConfidence` rimosso (default MediaPipe 0.5)
  - Commento aggiornato citando Issue #5293 (score non-monotonic)

### TASK-04-06 — Update test HandTracker.test.ts per nuovi default
- **File:** `src/renderer/__tests__/HandTracker.test.ts`
- **DONE quando:**
  - Le assert `minHandDetectionConfidence` e `minTrackingConfidence` aspettano 0.5 (revert)

### TASK-04-07 — Test diagnostici Fase 1
- **File:** `src/renderer/__tests__/HandTracker.test.ts`
- **DONE quando:**
  - Test "monotonic timestamp clamp"
  - Test "re-entrancy gate drops overlapping tick"
  - Test "empty-frame watchdog triggers recreate after 30 empty frames"
  - Test "detectForVideo throw triggers recreate"
  - Test "videoWidth=0 skips frame without calling detectForVideo"

---

## FASE 2 — Pump moderno + GPU recovery (ALTA)

### TASK-04-08 — Switch a requestVideoFrameCallback
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Campo `private rvfcHandle: number | null = null`
  - Campo `private lastRvfcAt: number = 0`
  - In `bindVideo`: se `'requestVideoFrameCallback' in video`, schedule `video.requestVideoFrameCallback(rvfcTick)` invece di `setInterval(33)`
  - Nuovo `private rvfcTick(now, metadata): void` con stesso body di `tick()` ma timestamp da `metadata.expectedDisplayTime` o fallback `nextTs()`
  - Re-schedule alla fine di ogni rvfcTick
  - Log `[track-pump] kind=rvfc` (1 volta) o `kind=setInterval` se rvfc non disponibile
  - Visibility fallback: se nessun rvfc tick per > 200ms (tracked via `lastRvfcAt`), avvia `setInterval(33)` come backup; quando rvfc riprende, ferma il setInterval
- **Test:** mock di `requestVideoFrameCallback` come `(cb) => setTimeout(() => cb(now, {mediaTime: now}), 16)`; verifica `detectForVideo` chiamato per ogni frame

### TASK-04-09 — WebGL context loss/restored handlers
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Listener `webglcontextlost` su `canvas`: `e.preventDefault()` + log `[track-gpu] context-lost` + `void this.scheduleRecreate('webgl-context-lost')`
  - Listener `webglcontextrestored`: log `[track-gpu] context-restored`
- **Test:** dispatch synthetic `WebGLContextEvent` di tipo `webglcontextlost`; verifica che `scheduleRecreate` viene chiamato

### TASK-04-10 — Pin @mediapipe/tasks-vision >= 0.10.31
- **File:** `package.json`
- **DONE quando:**
  - `@mediapipe/tasks-vision` aggiornato a `^0.10.31` (closes #5626/#5652)
  - `npm install` completato senza errori
  - `npm run typecheck` clean (le definizioni di tipo potrebbero cambiare)

### TASK-04-11 — result.close() dopo onFrameCb
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Dopo `this.onFrameCb?.(result, t)`:
    ```ts
    const r = result as { close?: () => void };
    if (typeof r.close === 'function') r.close();
    ```
- **Test:** mock `result.close` viene chiamato 1 volta per ogni frame processato

### TASK-04-12 — Test Fase 2
- **File:** `src/renderer/__tests__/HandTracker.test.ts`
- **DONE quando:**
  - Test "rvfc pump fires detectForVideo per frame"
  - Test "webglcontextlost triggers recreate"
  - Test "result.close called after onFrameCb"

---

## FASE 3 — Diagnostica strutturata (MEDIA)

### TASK-04-13 — TrackerDiagnostics interface + counter
- **File:** `src/renderer/tracking/HandTracker.ts`
- **DONE quando:**
  - Esportata interfaccia `TrackerDiagnostics`:
    ```ts
    export interface TrackerDiagnostics {
      framesProcessed: number;
      framesEmpty: number;
      framesDropped: number;       // re-entrancy skips
      recreates: { throw: number; emptyWatchdog: number; webglContextLost: number };
      tsClamps: number;            // quante volte nextTs ha clampato
      inferenceMs: { avg: number; p50: number; p95: number; p99: number };
      delegate: 'GPU' | 'CPU' | null;
      pumpKind: 'rvfc' | 'setInterval' | 'unknown';
      sessionStartMs: number;
      lastRecreateAt: number;
    }
    ```
  - Counter privati incrementati nei punti giusti
  - Ring buffer di 200 sample `inferenceMs` per i percentili
  - Public `getDiagnostics(): TrackerDiagnostics`
  - Public `resetDiagnostics(): void`
  - Log `[track-diag] dispose framesProcessed=N framesEmpty=M framesDropped=K recreates=...` al dispose

### TASK-04-14 — Display diagnostics in Settings → Avanzate
- **File:** `src/renderer/settings/SettingsPanel.ts`
- **File:** `src/renderer/AppRoot.ts` (wiring)
- **DONE quando:**
  - `PanelDeps.getDiagnostics?: () => TrackerDiagnostics | null`
  - In Advanced section: 6 righe read-only auto-refresh 1×/s ("Frame processed", "Frame vuoti", "Re-entry drops", "Recreates", "Latenza p99", "Pump kind")
  - Bottone "Reset diagnostics" che chiama `tracker.resetDiagnostics()`
  - AppRoot wirano `getDiagnostics: () => tracker.getDiagnostics()`

### TASK-04-15 — Test Fase 3 + final verification
- **File:** `src/renderer/__tests__/HandTracker.test.ts`
- **DONE quando:**
  - Test counter incrementati correttamente
  - Test `resetDiagnostics()` azzera tutti i contatori
  - `npm run typecheck && npm run lint && npm test` tutti verdi

---

## DONE-DONE final checklist

- [ ] All Fase 1 tasks (TASK-04-01..07)
- [ ] All Fase 2 tasks (TASK-04-08..12)
- [ ] All Fase 3 tasks (TASK-04-13..15)
- [ ] `npm run typecheck` clean
- [ ] `npm run lint` clean (warning preesistenti accettati)
- [ ] `npm test` ≥ 724 prior tests verdi + nuovi test
- [ ] Log E2E: `[track-` prefix consistent, sufficiente per diagnosticare future regressions

---

## Note per l'utente (E2E test manuale)

Dopo l'implementazione, in `npm run dev` cerca questi log nella console main per validare:

1. **Boot:**
   ```
   [HandTracker] delegate active: GPU
   [track-pump] kind=rvfc
   ```

2. **Uso normale (5 min):**
   - `[track-loss]` ≤ 1 ogni minuto (vs > 5/min attuale)
   - `[track-ts-clamp]` raramente (qualcuno ok)
   - `[track-reentry]` raramente (qualcuno ok)
   - `[track-recreate]` 0-1 totali (rate-limited 5s)

3. **Stress GPU (DevTools → Lose context):**
   ```
   [track-gpu] context-lost
   [track-recreate] reason=webgl-context-lost latencyMs=...
   [track-init] OK
   [track-gpu] context-restored
   ```

4. **Settings → Avanzate** mostra diagnostics live (FPS + 6 righe nuove).

5. **Al quit:** `[track-diag] dispose framesProcessed=... framesEmpty=...`
