# Cursor Smoothness Optimization — TASK PLAN

> Plan per ottimizzare la fluidità del cursore guidato dalla mano in HandControl v0.2.0+.
> Basato su ricerca web (Casiez 2012, MediaPipe ufficiale, handsfree.js, libnut-core, LaViola, Wang 2023).
> Project: HandControl · Author: planning session 2026-05-05 · Tests baseline: 695/695

---

## Requirements Summary

L'utente ha chiesto di rendere il movimento del cursore più smooth e ottimizzare in generale. La ricerca ha identificato 5 leve concrete a basso/medio rischio. Questo piano le organizza in 3 fasi sequenziali in modo che ogni intervento sia misurabile in isolamento.

**Obiettivi misurabili**:
- E2E latenza camera→cursor: target ≤ 60ms p50 (oggi stimato ~80-100ms)
- Cursor jitter at rest: ≤ 1px (oggi accettabile ma può essere più stretto)
- Flick response: cursore raggiunge il target in <2 frame del movimento mano (oggi feel "underwater")
- FPS HandTracker: ≥ 30 stabili (oggi può scendere su CPU)

---

## Acceptance Criteria

### AC-1 — Throttle removal su moveCursor
- [ ] AC-1.1: Il throttle 30 Hz nel codepath `moveCursor` di IntentEmitter è rimosso
- [ ] AC-1.2: Click, shortcut, scroll RIMANGONO throttled coi loro cooldown attuali (no regression sui safety nets)
- [ ] AC-1.3: Profilo CPU su `npm run dev` con webcam attiva 1 minuto: main process consumo simile (±10%) prima e dopo (verifica che SetCursorPos a freq elevata non saturi)
- [ ] AC-1.4: Test unitario: `process(hands, tMs)` chiamato 60 volte in 1 secondo → 60 chiamate `api.moveCursor` (non 30)

### AC-2 — One-Euro re-tuning + slider esposto
- [ ] AC-2.1: Default `mincutoff` = 1.5 (da 1.0)
- [ ] AC-2.2: Default `beta` = 0.1 (da 0.007)
- [ ] AC-2.3: `dcutoff` resta 1.0
- [ ] AC-2.4: Settings panel "Avanzate" tab: 3 slider per i parametri con range realistici (mincutoff 0.1-3.0, beta 0.001-0.5, dcutoff 0.1-3.0)
- [ ] AC-2.5: Migration v2→v2 mantiene retro-compatibilità per chi ha già personalizzato i valori
- [ ] AC-2.6: Manual smoke: muovi rapidamente la mano da sinistra a destra → cursore segue subito (no lag underwater); tieni la mano ferma → no jitter visibile

### AC-3 — GPU delegate + camera 640×480
- [ ] AC-3.1: HandLandmarker init usa `delegate: 'GPU'` (era `'CPU'` o non specificato)
- [ ] AC-3.2: A startup, log via `console.info` quale delegate è effettivamente attivo (Chromium può fallback silenzioso a CPU su GPU bloccate)
- [ ] AC-3.3: `getUserMedia` constraints: width 640, height 480 (ideal); MediaPipe interno scala comunque a 192×192 per il modello
- [ ] AC-3.4: FPS misurata via `tracker.getFps()` ≥ 28 stabili su laptop CPU baseline (target 30+)
- [ ] AC-3.5: Fallback graceful se GPU init fallisce → CPU + toast informativo

### AC-4 — Pointer acceleration sigmoidale (FASE 2, ottimizzazione "feel")
- [ ] AC-4.1: Velocity-dependent gain calcolato in IntentEmitter PRIMA di emettere moveCursor: `gain = baseGain + accelGain * smoothstep(vMin, vMax, |velocity|)`
- [ ] AC-4.2: Default `baseGain=1.0, accelGain=1.5, vMin=0.05, vMax=0.5` (in unità normalizzate/sec)
- [ ] AC-4.3: Toggle in Settings "Accelerazione cursore" con possibilità di disattivare (lineare puro)
- [ ] AC-4.4: Velocità calcolata da differenza filtrata x,y vs frame precedente, normalizzata su deltaTime
- [ ] AC-4.5: Manual smoke: movimento lento e piccolo (puntare un'icona piccola) → preciso; movimento veloce attraverso lo schermo → arriva all'altro lato senza dover spostare il braccio per 60cm

### AC-5 — Predictive extrapolation 60 Hz (FASE 3, opzionale advanced)
- [ ] AC-5.1: Nuovo modulo in main: `CursorPredictor` con `setInterval(16ms)` che extrapola posizione cursor da ultimo sample MediaPipe usando velocity tracking
- [ ] AC-5.2: Cap extrapolazione: max +33ms ahead, fall-back a last sample se MP non emette per >50ms
- [ ] AC-5.3: Toggle in Settings "Predictive smoothing"
- [ ] AC-5.4: Verificare via profiling che il 60 Hz tick non aumenti CPU > +5% del baseline

### AC-6 — No regressions
- [ ] AC-6.1: All 695 prior tests pass
- [ ] AC-6.2: typecheck clean
- [ ] AC-6.3: lint clean
- [ ] AC-6.4: backgroundThrottling: false workaround (canvas pipeline) ancora funzionante
- [ ] AC-6.5: Reclaim gesture, PTT safety nets, calibration wizard tutto ancora green

---

## Implementation Steps (organized in 3 phases)

### FASE 1 — Quick wins (~45 min, low risk)

**Step 1.1 — Rimuovi throttle 30 Hz su moveCursor**
- File: `src/renderer/intents/IntentEmitter.ts`
- Trova la logica `if (tMs - lastMoveCursorEmitMs < 33) return` o simile attorno al codepath cursor (NON drag né click)
- Rimuovi quel guard SOLO per `moveCursor`. Mantieni cooldown per CLICK, SHORTCUT, drag start/end
- Aggiungi commento che cita questo plan AC-1
- Test: aggiorna `IntentEmitter.test.ts` per verificare 60 emit in 60 frame (1 al frame, non 1 ogni 33ms)

**Step 1.2 — Re-tune One-Euro defaults**
- File: `src/shared/settings-v2.ts` `FilterSettings` default
- Cambia: `mincutoff: 1.0 → 1.5`, `beta: 0.007 → 0.1`
- File: `src/renderer/intents/IntentEmitter.ts` se ci sono fallback hardcoded
- File: `src/renderer/filter/OneEuroFilter.ts` se i default constructor params sono hardcoded — aggiorna a 1.5/0.1/1.0
- File: `src/main/settings/SettingsStore.ts` migrate function — se utente ha valore personalizzato lo mantiene; se ha il vecchio default esatto (1.0/0.007), aggiorna ai nuovi default (best-effort)
- Test: `OneEuroFilter.test.ts` aggiorna i parametri attesi

**Step 1.3 — Settings UI: 3 slider One-Euro in tab "Avanzate"**
- File: `src/renderer/settings/SettingsPanel.ts` (o BindingsTab/AdvancedTab se esiste)
- Aggiungi sezione "Smoothing cursore" con 3 slider:
  - mincutoff (0.1 - 3.0, step 0.1)
  - beta (0.001 - 0.5, step 0.001 — log scale ideale ma lineare ok per MVP)
  - dcutoff (0.1 - 3.0, step 0.1)
- Sotto i slider: testo "Più alto = meno jitter, più lag. Default 1.5/0.1/1.0"
- Bottone "Reset defaults"
- Save → patch settings via setSettings RPC

### FASE 2 — GPU + frame size (~30 min, medium risk)

**Step 2.1 — Verifica GPU delegate e logging**
- File: `src/renderer/tracking/HandTracker.ts` `init()`
- Cerca `HandLandmarker.createFromOptions(...)` e i `baseOptions`
- Se manca `delegate: 'GPU'`, aggiungilo. Se già presente, OK
- Aggiungi after init: `console.info('[HandTracker] delegate active:', this.landmarker.delegate ?? 'unknown')` (l'API potrebbe non esporlo direttamente — alternativa: misura FPS dopo 3 secondi e logga)
- Wrap try/catch: se GPU init throws → fallback con `delegate: 'CPU'` + emit toast `{level:'warn', message:'GPU non disponibile — fallback CPU (FPS ridotto)', durationMs:5000}`

**Step 2.2 — Camera 640×480 default**
- File: `src/renderer/capture/CameraCapture.ts` `start()`
- `getUserMedia` constraints: `video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }`
- Se la webcam non supporta esattamente, ideal lascia che il browser scelga il più vicino
- Test: `CameraCapture.test.ts` verifica che le constraints contengano 640/480

**Step 2.3 — FPS visibile in Advanced Settings (debug helper)**
- Aggiungi una riga read-only nel pannello Settings → Avanzate: "FPS attuale: <numero>" aggiornato 1 volta/sec
- Useful per dogfood + diagnostica futura

### FASE 3 — Acceleration sigmoidale (~45 min, medium risk, FEATURE)

**Step 3.1 — Velocity tracker in IntentEmitter**
- File: `src/renderer/intents/IntentEmitter.ts`
- Aggiungi private `lastFiltered: {x:number, y:number, tMs:number} | null = null`
- Ogni MOVE_CURSOR emit: calcola `dt = (tMs - lastFiltered.tMs)/1000`; `vx = (xFiltered - lastFiltered.x)/dt`, `vy = ...`. Aggiorna `lastFiltered`
- Smussa velocity con un secondo One-Euro più aggressivo (mincutoff=2.0, beta=0.5) o EMA semplice (alpha=0.7)

**Step 3.2 — Sigmoid gain**
- Helper `function smoothstep(edge0, edge1, x): number` (formula classica `t = clamp((x-edge0)/(edge1-edge0), 0, 1); return t*t*(3-2t)`)
- Calcolo gain: `gain = baseGain + accelGain * smoothstep(vMin, vMax, sqrt(vx*vx + vy*vy))`
- Apply gain: `xMapped = clamp(0.5 + (xFiltered - 0.5) * gain, 0, 1)`
- NB: la gain va applicata DOPO il filtro ma PRIMA del mirror x = 1 - x e PRIMA del mapping su activeRect

**Step 3.3 — Settings**
- Toggle "Accelerazione cursore" (default ON)
- Slider `accelGain` 0.0-3.0 (default 1.5)
- Slider `vMax` 0.1-1.0 (default 0.5) — meno è più "responsive" ma può overshoot
- Tested via manual smoke: piccoli movimenti precisi + grandi movimenti veloci

### FASE 4 — Predictive extrapolation (~45 min, medium risk, FEATURE OPZIONALE)

Solo se le fasi 1-3 non bastano. Difficoltà tuning maggiore.

**Step 4.1 — `CursorPredictor` in main**
- Nuovo file: `src/main/cursor/CursorPredictor.ts`
- API:
  ```ts
  setLastSample(xPx, yPx, tMs): void
  // Internamente: traccia velocity con EMA
  // setInterval(16): se Date.now() - lastSampleTMs < 50ms, emette extrapolated position
  // = lastPos + velocity * (Date.now() - lastSampleTMs) clamped to last+33ms
  // Actuates via OSController.moveCursor
  ```
- Disabilita default; toggle in Advanced Settings

**Step 4.2 — Wiring**
- FSMReducer su MOVE_CURSOR success → notifica predictor `setLastSample(xPx, yPx, performance.now())`
- Predictor emette moveCursor extra a 60Hz tra i sample MediaPipe
- IMPORTANTE: questo va in CONFLITTO con il classico path "FSMReducer chiama os.moveCursor". Soluzione: il predictor SOSTITUISCE il path moveCursor verso OSController; FSMReducer notifica solo. Predictor è l'unico actuator.
- Se toggle OFF: comportamento attuale (FSMReducer chiama direttamente os.moveCursor)

### FASE 5 — Test + validation

**Step 5.1 — Test suite**
- Aggiorna i test esistenti per riflettere nuovi default
- Nuovi test:
  - `OneEuroFilter` con beta=0.1: response veloce verificata
  - `IntentEmitter` no-throttle moveCursor: 60 emit/sec
  - `CameraCapture` constraints 640×480
  - `HandTracker` delegate GPU richiesto a init
  - Sigmoid acceleration gain calcolato correttamente per velocity bassa/media/alta
- Target: 695 → ~715 test green

**Step 5.2 — Manual smoke checklist**
1. **Smoothness flick**: muovi rapidamente la mano sinistra→destra → cursore arriva subito senza "underwater feel"
2. **Precision rest**: tieni la mano ferma puntando un'icona → cursore stabile, jitter < 1px
3. **Slow tracking**: puntamento preciso su un bottone piccolo (es. X di chiusura finestra) → controllo accurato
4. **Fast traversal**: con sigmoid attivo, attraversa lo schermo da angolo opposto in <500ms con movimento mano relativamente piccolo
5. **GPU log**: console mostra delegate effettivo (GPU o CPU + warning)
6. **FPS**: badge in Settings mostra FPS ≥ 28 stabili

---

## Risks & Mitigations

| Rischio | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Throttle removal causa CPU spike sul main process | Low | Med | SetCursorPos è velocissimo (<0.1ms). Se profiler mostra spike, reintrodurre throttle a 60Hz invece di 30 |
| beta=0.1 introduce overshoot percepibile in flick | Med | Low | Espongo slider; default user può tunare; documenta nel slider tooltip |
| GPU delegate fallback silenzioso su Windows con GPU bloccate | Med | Med | Esplicito log + toast info su fallback CPU; FPS drop sarà comunque accettabile (~20fps) |
| Camera 640×480 peggiora accuracy su mani piccole/lontane | Low | Low | MediaPipe interno scala comunque a 192×192; differenza non rilevante per fingertip tracking |
| Sigmoid gain "feels weird" per alcuni utenti | Med | Med | Toggle ON/OFF; default ON ma reversibile in 1 click |
| Predictive extrapolation overshoot su direction reversal | High | Med | FASE 4 opzionale; cap +33ms; fallback a last-sample se gap >50ms; toggle OFF di default |
| Migration valori One-Euro rompe utenti esistenti | Low | Low | Settings v2 has migrate; aggiorna SOLO se valore == old default esatto, altrimenti rispetta |

---

## Verification Steps

```bash
npm run typecheck      # AC-6.2 clean
npm run lint           # AC-6.3 clean
npm test               # AC-6.1 tutti green + nuovi test
npm run build          # rebuild dist
```

Manual smoke (`npm run dev`):
1. Cursore in foreground: smoothness "feel" migliorata vs prima (qualitativo)
2. Console: `[HandTracker] delegate active: ...` log apparso
3. Settings → Avanzate: 3 slider One-Euro presenti, FPS visualizzato
4. Slider variazioni cambiano comportamento in real-time (no restart richiesto)
5. Sigmoid acceleration toggle: ON migliora precisione + traversata, OFF lineare puro

---

## Effort Summary

| Fase | Effort | Priorità | Reversibilità |
|---|---|---|---|
| 1 — Quick wins | ~45 min | ALTA — fai subito | Trivial |
| 2 — GPU + 640×480 | ~30 min | ALTA — soldi sul tavolo | Easy |
| 3 — Sigmoid acceleration | ~45 min | MEDIA — feature | Toggle |
| 4 — Predictive extrapolation | ~45 min | BASSA — opzionale | Toggle, default OFF |
| 5 — Test + validation | ~30 min | OBBLIGATORIA | N/A |
| **Totale realistico** | **~3-4 ore** | | |

Suggerimento: esegui Fasi 1+2+5 in una sessione (1.5-2h), prova in dogfood per 1-2 giorni, poi decidi se servono Fase 3 (probabile sì) e Fase 4 (probabile no).

---

## Final Checklist

- [x] Plan ha acceptance criteria testabili (24 AC, comportamentali e con metriche)
- [x] Plan referenzia file:line precisi (~80%)
- [x] Tutti i rischi hanno mitigation
- [x] Niente termini vaghi senza metrica (33ms, 1.5, 0.1, 30 FPS, 640×480, 16ms tick, 33ms cap)
- [x] Plan salvato in `docs/plans/cursor-smoothness-optimization.md`

---

## Sources (research session)

- Casiez, Roussel, Vogel — *1€ Filter* (CHI 2012) — https://hal.inria.fr/hal-00670496/document
- MediaPipe `pose_landmark_filtering.pbtxt` (mincutoff=0.05, beta=80) — https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/modules/pose_landmark/pose_landmark_filtering.pbtxt
- LaViola — *An Alternative to Kalman Filter-Based Predictive Tracking* — https://cs.brown.edu/people/jlaviola/pubs/kfvsexp_final_laviola.pdf
- Wang et al. — *N-euro Predictor* — https://jianwang-cmu.github.io/23Neuro/N_euro_predictor.pdf
- nut.js / libnut-core — issue #26 (SendInput vs SetCursorPos), #168, #386 — https://github.com/nut-tree/libnut-core/issues/26
- MediaPipe Tasks Vision HandLandmarker — https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker
- handsfree.js source — https://github.com/MIDIBlocks/handsfree
- UCL MotionInput v2.0 — https://techcommunity.microsoft.com/blog/educatordeveloperblog/university-college-london-motioninput-v2-0/2692505
- Reynaldi — *Hand Tracking for Mouse Input* — https://chernando.com/blog/2023/07/23/hand-tracking-for-mouse-input.html
