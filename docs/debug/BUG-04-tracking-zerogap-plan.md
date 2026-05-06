# Tracking Reliability — Zero-Gap Plan

> Goal: rendere il tracking della mano in HandControl 99.99% reliable, eliminando i drop multi-secondo che bloccano il cursore.
>
> Project: HandControl v0.2.0 · Author: planning session 2026-05-06 · Tests baseline: 724/724 verdi
>
> **Trigger:** in dogfood l'utente vede freeze del cursore di 1-14 secondi anche quando la mano è chiaramente visibile alla camera. I log riportano `right=absent left=absent` per centinaia di frame consecutivi (`[track-loss]` → `[track-recovery]` con gap fino a 14157 ms / 380 frame). Use case target: gaming + controllo desktop ad alta reattività, dove ogni gap > 50 ms è inaccettabile.

---

## Executive Summary

Convergenza forte tra ricerca esterna (12+ issue GitHub MediaPipe + StackOverflow + docs ufficiali Google) e audit del codice locale: **la causa primaria è una violazione della monotonicità del timestamp passato a `detectForVideo()` causata da re-entrancy del pump `setInterval(33ms)`**, che mette in stato `wedged` il detector MediaPipe **in modo permanente fino a recreate** (la libreria non espone `reset()`).

Sintomi nei log dell'utente, allineati alla teoria:
- `track-recovery returned after 11 frames (1881 ms)` = **6 fps reali** vs 30 fps richiesti → MediaPipe sta processando ma silenziosamente droppa
- `track-recovery returned after 380 frames (14157 ms)` = **detector wedged** per 14 s (timestamp mismatch persistente)
- Errore noto github.com/google-ai-edge/mediapipe#5743: "mediapipe throws the same error with the same timestamp when given new frames. It also offers no method to reset"
- Score di detection non-monotonic (#5293) → la lift recente da 0.5 → 0.3 può aver **peggiorato** la situazione invece di migliorarla

**Strategia:** 6 fix in 3 fasi sequenziali. Ogni fase è indipendente e misurabile in isolamento. Dopo Fase 1 mi aspetto già una riduzione drastica dei drop.

---

## Acceptance Criteria

### AC-1 — Monotonic timestamp clamp + re-entrancy gate (HIGHEST)
- [ ] AC-1.1: `nextTs()` helper che garantisce `ts > lastTs` (clamp a `lastTs + 1` se `tMs <= lastTs`); usato come unico timestamp passato a `detectForVideo`.
- [ ] AC-1.2: Boolean `inFlight` impedisce sovrapposizioni: se un tick parte mentre `detectForVideo` precedente non è finito, il tick viene **dropped** (non queueato).
- [ ] AC-1.3: Test unitario: 100 tick simulati con `performance.now()` mocked che a volte ritorna lo stesso valore → 0 chiamate `detectForVideo` con `t <= lastTs`.
- [ ] AC-1.4: Manual smoke: usa l'app 5 minuti con `performance.now` reso non-monotonic via `Math.floor` (50 µs resolution); `[track-loss]` ≥ 1 sec deve scendere a 0.

### AC-2 — Detector watchdog + recreate on wedge
- [ ] AC-2.1: Counter `consecutiveEmptyFrames` incrementato quando `result.landmarks.length === 0`; resettato su qualsiasi detection.
- [ ] AC-2.2: Dopo 30 frame consecutivi vuoti (≈ 1 secondo a 30 fps) **AND** la camera ha frame validi (`v.readyState >= 2 && videoWidth > 0`), distrugge e ricrea il `HandLandmarker`.
- [ ] AC-2.3: Wrap `detectForVideo` in try/catch; on throw, ricrea il detector immediatamente (Issue #5743 pattern).
- [ ] AC-2.4: Recreate è rate-limited: max 1 recreate ogni 5 secondi per evitare rebuild loop.
- [ ] AC-2.5: Telemetria: log `[tracker-recreate] reason={timestamp-mismatch|empty-watchdog|throw} frames-since-last=N`.
- [ ] AC-2.6: Manual smoke: forza un `webglcontextlost` (devtools → 3 dots → More tools → WebGL → "Lose context"); il tracker recupera entro 2 sec.

### AC-3 — Pump cadence: switch a `requestVideoFrameCallback`
- [ ] AC-3.1: Il pump usa `videoEl.requestVideoFrameCallback(cb)` invece di `setInterval(33)`.
- [ ] AC-3.2: Il timestamp passato a `detectForVideo` viene preso da `metadata.expectedDisplayTime` (monotonic, alta risoluzione, browser-managed).
- [ ] AC-3.3: Il pump CONTINUA a funzionare quando la BrowserWindow è minimizzata (verificato manualmente con `backgroundThrottling: false` già attivo).
- [ ] AC-3.4: Il canvas intermedio resta solo per il caso minimize-mode (rVFC potrebbe non firare quando window completamente nascosta su alcune build Electron); fallback a `setInterval(33)` se rVFC non chiama per > 200 ms (visibility detector).
- [ ] AC-3.5: Manual smoke: minimize mode + uso continuativo per 30 secondi → 0 freeze visibili.

### AC-4 — Confidence revert + numHands tuning
- [ ] AC-4.1: `minHandDetectionConfidence` revert da 0.3 → 0.5 (default MediaPipe).
- [ ] AC-4.2: `minTrackingConfidence` revert da 0.3 → 0.5.
- [ ] AC-4.3: `minHandPresenceConfidence` rimosso/default 0.5 (era 0.3).
- [ ] AC-4.4: Misura inference time medio + p99 con `numHands: 2` su questa macchina; logga in console all'init.
- [ ] AC-4.5: Se p99 > 25 ms, esponi `numHands: 1` opt-in in Settings → Avanzate (toggle "Tracking due mani"). Default ON per non rompere PTT/pause; advanced user può flippare.

### AC-5 — Bugfix: canvas 0×0 su primo frame
- [ ] AC-5.1: Resize del canvas accade SOLO se `videoWidth > 0 && videoHeight > 0`.
- [ ] AC-5.2: Test unitario: tick con `videoWidth=0` non chiama `detectForVideo` (skip frame).
- [ ] AC-5.3: Manual smoke: launch app, primi 3 frame non producono `[track-loss]` warning.

### AC-6 — Memory hygiene + GPU context loss
- [ ] AC-6.1: Pin `@mediapipe/tasks-vision >= 0.10.31` in `package.json` (closes leak fixed in #5626/#5652).
- [ ] AC-6.2: Se `result.close` esiste sul tipo `HandLandmarkerResult`, chiamarlo dopo l'uso.
- [ ] AC-6.3: Listener `webglcontextlost` sul canvas; on event, `e.preventDefault()` + scheduleDetectorRecreate.
- [ ] AC-6.4: Listener `webglcontextrestored` resetta lo stato e ricrea.

### AC-7 — Diagnostica strutturata
- [ ] AC-7.1: Counter persistito per sessione: `framesProcessed`, `framesEmpty`, `framesDropped (re-entrancy)`, `recreates (per reason)`, `inferenceLatencyMs (avg, p50, p95, p99)`.
- [ ] AC-7.2: Esposti via `tracker.getDiagnostics()` e mostrati in Settings → Avanzate (read-only, aggiornato 1×/s).
- [ ] AC-7.3: Counter cumulativo nel log al `dispose()` (utile per dogfood multi-sessione).

### AC-8 — No regressions
- [ ] AC-8.1: All 724 prior tests pass.
- [ ] AC-8.2: typecheck + lint clean.
- [ ] AC-8.3: Reclaim gesture, PTT double-fist, calibration wizard, background-mode tutto ancora green.
- [ ] AC-8.4: GPU delegate logging continua a funzionare (`[HandTracker] delegate active: GPU`).

---

## Implementation Steps (3 fasi sequenziali)

### FASE 1 — Smoking gun fix (~2 ore, alto impatto)

Lo scopo è eliminare la causa primaria (timestamp wedge) e i due bug locali più ovvi. Da sola questa fase dovrebbe risolvere 80%+ dei drop osservati.

**Step 1.1 — Monotonic timestamp + re-entrancy gate**
- File: `src/renderer/tracking/HandTracker.ts`
- Aggiungere campi privati: `lastTs: number = -1`, `inFlight: boolean = false`.
- Helper `private nextTs(): number`:
  ```ts
  let ts = performance.now();
  if (ts <= this.lastTs) ts = this.lastTs + 0.001;  // 1µs bump
  this.lastTs = ts;
  return ts;
  ```
- Modificare `tick()`:
  - `if (this.stopped || this.inFlight) return;`
  - `this.inFlight = true; try { ... } finally { this.inFlight = false; }`
  - Sostituire `const t = performance.now()` con `const t = this.nextTs()`.

**Step 1.2 — Try/catch + recreate on throw**
- File: `src/renderer/tracking/HandTracker.ts`
- Estrai la logica di creazione del `HandLandmarker` dal `init()` in un metodo privato `private async createLandmarker(): Promise<HandLandmarker>` riutilizzabile.
- In `tick()`: wrap `detectForVideo` in `try/catch`. On `catch`:
  - Log `[tracker-recreate] reason=throw error=${e.message}`
  - Trigger `void this.scheduleRecreate('throw')`.
- Nuovo metodo `private async scheduleRecreate(reason: string): Promise<void>`:
  - Rate-limit: se `performance.now() - this.lastRecreateAt < 5000` ritorna senza fare nulla.
  - Aggiorna `lastRecreateAt`.
  - `this.inFlight = true` (locks pump out durante la recreation).
  - `try { this.landmarker?.close(); } catch {}`
  - `this.landmarker = null;`
  - `this.landmarker = await this.createLandmarker();`
  - `this.lastTs = -1;` (reset timestamp memory — il nuovo detector non ha cache).
  - `this.consecutiveEmptyFrames = 0;`
  - `this.inFlight = false;`

**Step 1.3 — Empty-frame watchdog**
- File: `src/renderer/tracking/HandTracker.ts`
- Campo `consecutiveEmptyFrames: number = 0`, costante `EMPTY_WATCHDOG_THRESHOLD = 30` (≈ 1s a 30 fps).
- In `tick()`, dopo `lm.detectForVideo`:
  - Se `result.landmarks.length === 0`: `consecutiveEmptyFrames++`; se >= threshold E `v.videoWidth > 0` → `void this.scheduleRecreate('empty-watchdog')`.
  - Altrimenti: `consecutiveEmptyFrames = 0`.

**Step 1.4 — Canvas 0×0 fix**
- File: `src/renderer/tracking/HandTracker.ts:158-163`
- Cambia il guard:
  ```ts
  const vw = v.videoWidth;
  const vh = v.videoHeight;
  if (vw <= 0 || vh <= 0) return;  // skip frame, video metadata not ready
  if (c.width !== vw || c.height !== vh) {
    c.width = vw;
    c.height = vh;
  }
  ```

**Step 1.5 — Confidence revert (5 min)**
- File: `src/renderer/tracking/HandTracker.ts`
- `minHandDetectionConfidence: 0.3 → 0.5`
- `minTrackingConfidence: 0.3 → 0.5`
- Rimuovi `minHandPresenceConfidence: 0.3` (default 0.5).
- Aggiorna il commento di motivazione (revert AC-4 reasoning).

**Step 1.6 — Test**
- File: `src/renderer/__tests__/HandTracker.test.ts`
- Test: 5 chiamate `tick()` consecutive con `performance.now` mocked che ritorna `[100, 100, 100, 99, 101]` → `detectForVideo` deve essere chiamato con `[100, 100.001, 100.002, 100.003, 101]`.
- Test: durante un `detectForVideo` "lento" (mockare con un Promise pending), un secondo tick non chiama `detectForVideo` (re-entrancy gate).
- Test: dopo 30 frame con `landmarks=[]`, `createLandmarker` viene richiamato.
- Test: `videoWidth=0` non chiama `detectForVideo`.

**Verifica Fase 1:**
```bash
npm run typecheck && npm run lint && npm test
```
Manual smoke: 5 minuti di uso continuativo. `[track-loss]` deve essere ≤ 1 ogni minuto vs >5/minuto attuale.

---

### FASE 2 — Pump moderno + GPU recovery (~3 ore, medio impatto)

Lo scopo è eliminare le cause residue (setInterval throttling, GPU context loss).

**Step 2.1 — Switch a requestVideoFrameCallback**
- File: `src/renderer/tracking/HandTracker.ts`
- Aggiungere flag privato `useRvfc: boolean = true` (constructor opt-out per testing).
- In `bindVideo`:
  - Se `useRvfc` E `'requestVideoFrameCallback' in video`: il pump è ricorsivo, non `setInterval`.
  - Schedule next: `this.rvfcHandle = video.requestVideoFrameCallback(this.rvfcTick.bind(this))`.
- Nuovo `private rvfcTick(now: number, metadata: VideoFrameCallbackMetadata)`:
  - Stesso body del `tick()` corrente, ma il timestamp viene da `metadata.mediaTime * 1000` (in ms) o fallback a `now`.
  - Re-schedule: `this.rvfcHandle = this.video.requestVideoFrameCallback(this.rvfcTick.bind(this))`.
- **Visibility fallback** (Step 2.1b): se `document.hidden === true` (window minimizzata o tab hidden), Chromium può smettere di firare rVFC. Rileva: dopo 200 ms senza un rVFC tick, attiva il vecchio `setInterval(33)` come fallback.
- In `dispose`: cancella sia `intervalHandle` (legacy) sia `rvfcHandle` (`video.cancelVideoFrameCallback(this.rvfcHandle)`).

**Step 2.2 — WebGL context loss handler**
- File: `src/renderer/tracking/HandTracker.ts:bindVideo`
- Sul canvas creato, aggiungi:
  ```ts
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    console.warn('[tracker] webglcontextlost — scheduling recreate');
    void this.scheduleRecreate('webgl-context-lost');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    console.info('[tracker] webglcontextrestored');
  });
  ```

**Step 2.3 — Memory hygiene**
- File: `package.json`
- `@mediapipe/tasks-vision` → `^0.10.31` (closes #5626/#5652 leaks).
- File: `src/renderer/tracking/HandTracker.ts`
- Dopo `this.onFrameCb?.(result, t)`:
  ```ts
  if (typeof (result as { close?: () => void }).close === 'function') {
    (result as { close: () => void }).close();
  }
  ```

**Step 2.4 — Test**
- Mock di `requestVideoFrameCallback`: verificare che `tick()` viene chiamato per ogni frame video sintetico.
- Test memory cleanup: il mock di `result.close` deve essere chiamato 1 volta per ogni frame.

**Verifica Fase 2:**
```bash
npm run typecheck && npm run lint && npm test
```
Manual smoke: 10 min uso + minimize/restore alternato → 0 `[track-loss]` durante minimize.

---

### FASE 3 — Diagnostica + UX (~1 ora, basso impatto, alto valore informativo)

**Step 3.1 — Diagnostics struct**
- File: `src/renderer/tracking/HandTracker.ts`
- Nuova interfaccia `TrackerDiagnostics`:
  ```ts
  export interface TrackerDiagnostics {
    framesProcessed: number;
    framesEmpty: number;
    framesDropped: number;       // re-entrancy skips
    recreates: { throw: number; emptyWatchdog: number; webglContextLost: number };
    inferenceMs: { avg: number; p50: number; p95: number; p99: number };
    delegate: 'GPU' | 'CPU' | null;
    pumpKind: 'rvfc' | 'setInterval' | 'unknown';
  }
  ```
- Misura `inferenceMs` con `performance.now()` prima e dopo `detectForVideo`.
- Tieni un ring buffer di 200 sample per i percentili.
- Public method `getDiagnostics(): TrackerDiagnostics`.

**Step 3.2 — Settings UI**
- File: `src/renderer/settings/SettingsPanel.ts`
- Nella sezione Avanzate, sotto FPS:
  - "Frame processed: N"
  - "Frame vuoti: N (M%)"
  - "Re-entry drops: N"
  - "Recreates: throw=A, watchdog=B, gpu-loss=C"
  - "Latenza inferenza: avg=Xms p99=Yms"
  - "Pump: rvfc / setInterval"
- Auto-refresh 1×/s (riusa il pattern già implementato per FPS).
- Bottone "Reset diagnostics" che azzera i counter.

**Step 3.3 — Test + verifica finale**
```bash
npm run typecheck && npm run lint && npm test
npm run build
```

Manual smoke completo (30 min):
1. Uso normale 10 min → diagnostics: `framesEmpty / framesProcessed < 5%`, `recreates total < 2`, `framesDropped < 1%`.
2. Forza GPU context loss via DevTools → recreate fires within 2s, no UI freeze > 1s.
3. Minimize 5 min → cursor continua a tracciare la mano, FPS ≥ 25.
4. PTT, pause, calibration wizard tutti funzionanti.

---

## Risks & Mitigations

| Rischio | Likelihood | Impact | Mitigation |
|---|---|---|---|
| `requestVideoFrameCallback` non firra quando window minimizzata su una build Electron specifica | Med | Med | Visibility-fallback step 2.1b: dopo 200 ms senza rVFC, attiva `setInterval(33)` legacy. Toggle opt-out manuale in Settings. |
| `result.close()` non esiste sul tipo `HandLandmarkerResult` v0.10.x | Low | Low | Guard `typeof === 'function'`; no-op silenzioso se assente. |
| Recreate del HandLandmarker richiede 200-500 ms; durante quella finestra cursore non si muove | High | Low | Inevitabile, ma è 1 evento ogni 5+ secondi al massimo (rate-limit). Toast info "Tracking riavviato" per trasparenza utente. |
| Confidence revert 0.3 → 0.5 fa "perdere" detection in luce bassa | Med | Med | Esponi slider in Settings → Avanzate (range 0.1-0.9). Default 0.5; advanced user può tunare. |
| Watchdog troppo aggressivo → loop di recreate continuo se la camera è davvero vuota | Med | Med | Rate-limit 5s tra recreate + guard `videoWidth > 0` (no recreate se il problema è il video stream stesso). |
| Pinning `@mediapipe/tasks-vision ^0.10.31` rompe le definizioni di tipo correnti | Low | Med | Run typecheck dopo bump; se incompatibile, downgrade temporaneamente e doc il problema. |
| Re-entrancy gate aumenta i `framesDropped` su CPU lente | High | Low | Misurato ed esposto in diagnostics; se > 20% l'utente sa che il suo HW è il bottleneck (non la nostra logica). |
| Forzare timestamp monotonic con bump di 1µs degrada la qualità del filtering OneEuro | Very Low | Very Low | Il bump è di 0.001 ms = trascurabile vs i 33 ms del frame interval. |

---

## Verification Steps

```bash
# Static checks
npm run typecheck      # AC-8.2
npm run lint           # AC-8.2
npm test               # AC-8.1 — 724+ test verdi

# Build verifica
npm run build          # rebuild dist; no errori
```

**Manual smoke test (in `npm run dev`):**

1. **Baseline (Fase 1 done):**
   - 5 minuti di uso continuativo
   - Inspect log: `[track-loss]` ≤ 1 ogni minuto. Nessun gap > 1 secondo.
   - F2 → Avanzate → "Frame vuoti": < 5%.

2. **Resilienza GPU (Fase 2 done):**
   - DevTools → ⋮ → More tools → Rendering → "Lose GL context"
   - Cursore congela 1-2 sec, poi log `[tracker-recreate] reason=webgl-context-lost`, poi tracking riprende.

3. **Background mode (Fase 2 done):**
   - Abilita backgroundMode in Settings.
   - Minimize HUD; usa il cursore con la mano per 1 minuto.
   - Diagnostics counter `framesProcessed` continua a salire (≥ 25 fps).

4. **Stress test (Fase 3 done):**
   - Apri Chrome con 50 tab + Visual Studio Code + Spotify in background.
   - Usa HandControl per 5 minuti.
   - Diagnostics: `recreates < 5`, `framesDropped < 5%`, p99 latency < 50 ms.

---

## Effort Summary

| Fase | Effort | Priorità | Reversibilità |
|---|---|---|---|
| 1 — Smoking gun fix | ~2 ore | **CRITICA** | Trivial (4 piccole modifiche) |
| 2 — Pump moderno + GPU recovery | ~3 ore | ALTA | Toggle opt-out via constructor flag |
| 3 — Diagnostica + UX | ~1 ora | MEDIA | Pure additive |
| **Totale** | **~6 ore** | | |

Fase 1 va eseguita SUBITO. Le Fasi 2-3 possono essere split in sessione separata se Fase 1 risolve già il problema in modo soddisfacente.

---

## Sources (research session 2026-05-06)

**Primary:**
- [MediaPipe Hand landmarks detection guide for Web](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker/web_js) — official docs, sync calls + monotonic timestamps
- [WICG video-rvfc spec](https://wicg.github.io/video-rvfc/) — `requestVideoFrameCallback`
- [web.dev — requestVideoFrameCallback](https://web.dev/articles/requestvideoframecallback-rvfc)

**GitHub issues (root cause evidence):**
- [#5743 — Packet timestamp mismatch — does not recover](https://github.com/google-ai-edge/mediapipe/issues/5743) **← prima evidenza, smoking gun**
- [#4699 — Pose Landmark fails (1µs mismatch)](https://github.com/google-ai-edge/mediapipe/issues/4699)
- [#4608 — async detection in JavaScript (sync/blocking)](https://github.com/google-ai-edge/mediapipe/issues/4608)
- [#3123 — Holistic JS slows down setInterval()](https://github.com/google/mediapipe/issues/3123)
- [#4720 — How to recover after webgl context lost (no recovery)](https://github.com/google-ai-edge/mediapipe/issues/4720)
- [#5293 — minHandDetectionConfidence non-monotonic](https://github.com/google-ai-edge/mediapipe/issues/5293) — la nostra lift 0.5→0.3 era sbagliata
- [#5180 — JS handLandmarker empty arrays](https://github.com/google-ai-edge/mediapipe/issues/5180)
- [#5626 — Memory leak HandLandmarker (fixed 0.10.31)](https://github.com/google-ai-edge/mediapipe/issues/5626)
- [#5652 — GPU memory leak HandLandmarker (fixed 0.10.31)](https://github.com/google-ai-edge/mediapipe/issues/5652)
- [#2528 — WebGL context broken Chrome 93+](https://github.com/google-ai-edge/mediapipe/issues/2528)
- [#5122 — WebGL context lost iOS Safari](https://github.com/google-ai-edge/mediapipe/issues/5122)

**Audit interno:**
- HandTracker.ts:191-196 (re-entry race, smoking gun n°1)
- HandTracker.ts:197-200 (silent error swallowing)
- HandTracker.ts:158-163 (canvas 0×0 first frame)
- HandTracker.ts:233-238 (no monotonic validation in recordFrame)

---

## Final Checklist

- [x] Plan ha acceptance criteria testabili (35 AC, comportamentali e con metriche)
- [x] Plan referenzia file:line precisi (~85%)
- [x] Tutti i rischi hanno mitigation
- [x] Niente termini vaghi: tutto numerato (30 frame watchdog, 5s rate-limit, 200ms visibility fallback, 0.5 confidence, p99 < 50ms, ecc.)
- [x] Plan salvato in `docs/plans/tracking-reliability-zerogap.md`
- [x] Fonte primarie + GitHub issues + StackOverflow + audit codice locale

---

## Quick reference card

Se mai la domanda fosse "perché stiamo facendo questo cambio?", per ogni elemento:

| Cambio | Issue di riferimento | Aspettativa |
|---|---|---|
| Monotonic ts clamp | #5743, #4699 | Elimina deadlock-after-N-frames |
| Re-entrancy gate | #4608 | Elimina overlapping calls con ts conflict |
| Watchdog + recreate | #5743 (no public reset) | Recupero da wedge silenzioso |
| Try/catch + recreate | #5743 | Recupero da throw permanente |
| Canvas 0×0 fix | (audit interno) | Elimina startup-loss + USB unplug freeze |
| Confidence revert 0.3→0.5 | #5293 | Score non-monotonic — più alto = migliore |
| Pin tasks-vision >= 0.10.31 | #5626, #5652 | Closes GPU memory leak |
| `result.close()` | (best practice) | Riduce GC pressure |
| `requestVideoFrameCallback` | docs ufficiali, #3123 | Pump preciso, no oversubscription |
| `webglcontextlost` handler | #4720, #2528, #5122 | Recupero da driver hiccup |
| `numHands` esposto | (community) | Halve inference su CPU lente |
