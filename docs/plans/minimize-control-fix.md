# Minimize Control Fix — TASK PLAN

> Risolve il blocco "quando minimizzo, le mani sono riconosciute ma niente funziona / va in pausa da solo".
> Project: HandControl v0.2.0 · Author: planning session 2026-05-05 · Tests baseline: 661/661

---

## ROOT CAUSE — 3 cause concorrenti che si manifestano insieme

### Cause 1: `open_palm` threshold troppo permissivo (falsi positivi PAUSED)

**File:line evidence**:
- `src/renderer/tracking/GestureClassifier.ts:44` — `const OPEN_PALM_RADIUS = 0.45`
- `src/renderer/intents/IntentEmitter.ts:304-307`:
  ```ts
  const bothOpen = !!(right && left
    && right.label === 'open_palm'
    && left.label === 'open_palm');
  this.handlePauseHold(bothOpen, tMs);
  ```
- `src/shared/fsm.ts:69` — `PAUSE_GESTURE: 1500ms`

**Sequenza che produce il bug**:
1. Utente minimizza l'app.
2. Mostra le mani alla webcam per controllarle (gesto naturale: dita rilassate, parzialmente aperte).
3. Distanza fingertip→palm-center è ~0.45-0.55× del bbox-diagonal.
4. Classificatore etichetta `open_palm` su ENTRAMBE le mani simultaneamente.
5. Counter pause parte; se l'utente tiene le mani visibili per ≥1.5s → `PAUSE_TOGGLE` Intent → FSM va in PAUSED.
6. Da PAUSED tutti gli Intent vengono droppati con `reason: 'paused'` (FSMReducer:80-85).

**Perché non era stato catturato**: la soglia 0.45 era stata abbassata in v0.1.0 dopo un fix per palm_flick_down. Il trade-off (più sensibile = più falsi positivi su pausa) non era stato testato in scenario "mani visibili a riposo" reale.

---

### Cause 2: SystemCursorMonitor falsi positivi durante HAND mode quando minimizzato

**File:line evidence**:
- `src/main/cursor/SystemCursorMonitor.ts:230-241` — delta threshold 5px + settle 50ms + debounce 200ms; nessuna distinzione tra HAND/MOUSE attivo
- `src/main/AppShell.ts:621` — `'mouse-detected'` listener flips controlState a MOUSE
- `src/main/os/OSController.ts:289-292` — `cursor-moved` event throttled a 33ms (CURSOR_EMIT_MIN_INTERVAL_MS)
- `src/main/fsm/FSMReducer.ts:130-143` — MOUSE controlSource → reject MOVE_CURSOR/DRAG_*

**Sequenza che produce il bug**:
1. Utente minimizza, fa doppio-pinch reclaim → ControlState va a HAND. Extended settle window 1500ms attivo.
2. 1500ms passano. Utente non ha ancora mosso la mano destra fluidamente (sta provando a posizionarla).
3. `lastSampledPos` nel monitor è la posizione "nota" del cursore.
4. Windows o un'altra app muove il cursore di sistema (notifica, hover taskbar, popup, anche solo 6-10px).
5. Monitor.tick() vede delta >5px, NON in settle (1500ms scaduti, ultimo `noteHandControlMove` può essere più vecchio di 50ms perché throttled a 33ms e dipende da quando l'utente è ultimo riuscito a far emettere MOVE_CURSOR), NON in debounce → emette `mouse-detected`.
6. ControlState flippa a MOUSE → FSMReducer rifiuta successivi MOVE_CURSOR con `mouse_control_active`.
7. Effetto utente: "le mani sono riconosciute (skeleton nel ghost) ma il cursore non risponde".

**Perché i fix precedenti non bastavano**:
- `backgroundThrottling: false` mantiene il timer attivo, ma il timer È il problema (continua a polling il cursor anche durante drift di sistema).
- `extendSettleOnce(1500)` protegge solo i primi 1.5s dopo il reclaim.
- Anchor in OSController.cursor-moved è throttled a 33ms, e durante movimenti lenti/idle della mano ci sono gap >50ms che lasciano scoperto il monitor.

---

### Cause 3: Feedback PAUSED non sufficientemente visibile

**File:line evidence**:
- `src/renderer/indicator/indicator-renderer.ts:18-23,29` — PAUSED → ambra `#FFB020`, label "Pausa"
- `src/main/indicator/StateIndicatorWindow.ts:7,28-29` — finestra fissa 140×44 px, top-right

**Problema**: l'indicator è piccolo, in un angolo, ambra è meno saliente di ciano/magenta. Quando l'app è minimizzata e l'utente è concentrato sul lavoro, la transizione a PAUSED passa inosservata. L'utente vede "non risponde" e pensa che l'app sia rotta.

---

## REQUIREMENTS SUMMARY

Implementare 5 step ordinati che chiudono tutte e 3 le cause:
1. Tighten `open_palm` threshold + debounce per pausa
2. Anchor cursor monitor ad OGNI MOVE_CURSOR validato dalla FSM (non più via OSController throttled)
3. Soglia mouse-detection asimmetrica: 30px quando HAND, 5px quando MOUSE
4. Amplificare visivamente lo stato PAUSED (size 280×80, pulsazione amber, testo esplicito)
5. Test + verifica

---

## ACCEPTANCE CRITERIA

### AC-1 — Open palm hysteresis
- [ ] AC-1.1: `OPEN_PALM_RADIUS` aumentato da 0.45 a 0.55 in `src/renderer/tracking/GestureClassifier.ts`
- [ ] AC-1.2: Counter pause non scatta se per QUALSIASI frame singolo (entro 1500ms) una delle due mani non è etichettata `open_palm`. Implementato in `IntentEmitter.handlePauseHold` con frame-streak tracking che si resetta su qualunque frame "non both-open".
- [ ] AC-1.3: Test sintetico: feed fingertip distance 0.50× per 30 frame consecutivi → NO pause emit. Feed 0.60× per 50+ frame consecutivi → pause emit dopo ≥1500ms.
- [ ] AC-1.4: Test sintetico: feed both open per 1000ms, poi 1 frame con left=`idle`, poi both open per altri 1000ms → NO pause emit (counter resettato).

### AC-2 — Anchor cursor monitor in FSM
- [ ] AC-2.1: `FSMReducer.handleIntent` riceve un riferimento `cursorMonitor` opzionale (via deps). Su MOVE_CURSOR success, chiama `cursorMonitor.noteHandControlMove(xPx, yPx)` con la posizione pixel risolta da OSController.
- [ ] AC-2.2: La chiamata avviene SU OGNI MOVE_CURSOR (non throttled). OSController.moveCursor non chiama più direttamente `noteHandControlMove` (rimuovere il path).
- [ ] AC-2.3: Test: con HAND mode attivo e MOVE_CURSOR Intent ogni 50ms, tick del monitor ogni 100ms vede sempre `inSettle=true` (perché ultimo noteHandControl < 50ms) → nessun `mouse-detected` falsato.

### AC-3 — Soglia mouse-detection asimmetrica
- [ ] AC-3.1: `SystemCursorMonitor.tick()` legge `controlState.getSource()` (oppure ha un `setActiveSource(s)` chiamato da AppShell quando ControlState cambia).
- [ ] AC-3.2: Se source corrente è `HAND`, soglia movimento = `Math.max(threshold * 6, 30px)` (default 30px). Se `MOUSE`, soglia movimento = `threshold` (default 5px).
- [ ] AC-3.3: Test: in HAND mode, simulare cursor jitter ±10px → NO mouse-detected. Simulare cursor jump 35px → mouse-detected. In MOUSE mode, ±6px → mouse-detected (regression check).
- [ ] AC-3.4: Settings field `mouseDetect.handModeThresholdPx` esposto (default 30, range 10-100).

### AC-4 — Indicator amplificato in PAUSED
- [ ] AC-4.1: Quando state == 'Paused', StateIndicatorWindow chiede al renderer di passare a layout grande (280×80 px). Per gli altri stati, layout small (140×44 px).
- [ ] AC-4.2: In stato Paused, il renderer animat il dot/border con pulsazione 2Hz (alpha 0.6 → 1.0 → 0.6) tramite CSS animation o requestAnimationFrame.
- [ ] AC-4.3: Testo in stato Paused: "⏸ PAUSA — doppio pinch per riprendere" (italiano, esplicito).
- [ ] AC-4.4: All'ingresso in stato Paused, emit toast 1-shot via bridge: `{level: 'warn', message: 'In pausa. Doppio pinch su entrambe le mani per riprendere.', durationMs: 4000}`.
- [ ] AC-4.5: Reclaim gesture (double pinch entrambe le mani) DEVE funzionare anche in stato PAUSED. Verifica che FSMReducer e PAUSED-gate non blocchino il flusso. Se blocca, modificare la priority del gate: il reclaim detector è in IntentEmitter (renderer side) e chiama `setControlSource('HAND')` direttamente, NON un Intent FSM. Dovrebbe già passare. CONFERMARE.

### AC-5 — No regressions
- [ ] AC-5.1: All 661 test prior pass.
- [ ] AC-5.2: typecheck clean.
- [ ] AC-5.3: lint clean.
- [ ] AC-5.4: Build renderer + main + ghost + indicator + feedback tutti emessi senza errori.

---

## IMPLEMENTATION STEPS

### Step 1 — Open palm tighten + pause debounce
**Files**:
- `src/renderer/tracking/GestureClassifier.ts` line 44: `OPEN_PALM_RADIUS = 0.55`
- `src/renderer/intents/IntentEmitter.ts` `handlePauseHold(bothOpen, tMs)`:
  - Aggiungere `private pauseStreakStart: number | null = null`
  - Su `bothOpen=true`: se `pauseStreakStart == null` → `pauseStreakStart = tMs`. Quando `tMs - pauseStreakStart >= 1500`, emit `pauseToggle()`, reset `pauseStreakStart = null`.
  - Su `bothOpen=false`: reset `pauseStreakStart = null` IMMEDIATAMENTE (su qualsiasi frame discordante).

### Step 2 — Anchor monitor in FSMReducer
**Files**:
- `src/main/fsm/FSMReducer.ts`:
  - Aggiungere `cursorMonitor?: SystemCursorMonitor` come optional dep
  - In `handleIntent` case `MOVE_CURSOR` after `await this.os.moveCursor(intent.x, intent.y)`:
    - Risolvere xPx, yPx (OSController già lo fa internamente; espone una getter `getLastMovePixel(): {x, y} | null` oppure il reducer normalizza `intent.x * screenWidth, intent.y * screenHeight` se ha screen dimensions cached)
    - Chiamare `this.cursorMonitor?.noteHandControlMove(xPx, yPx)` non-throttled
  - Approccio più semplice: l'OSController già tracka `getLastCursorPx()` (verificare); FSMReducer chiama subito dopo moveCursor → `os.getLastCursorPx()` → passa a monitor.
- `src/main/AppShell.ts`:
  - Costruzione FSMReducer: passare `cursorMonitor`
  - RIMUOVERE il listener `os.onAction` che chiama `noteHandControlMove` (è ora ridondante e crea race con il path FSMReducer)
- `src/main/os/OSController.ts`:
  - Mantenere `cursor-moved` event per altri consumer (feedback window cursor ring); rimuovere SOLO la chiamata diretta (se presente) a noteHandControlMove

### Step 3 — Asymmetric threshold
**Files**:
- `src/shared/settings-v2.ts`: aggiungere `mouseDetect.handModeThresholdPx: number` default 30, range 10-100
- `src/main/cursor/SystemCursorMonitor.ts`:
  - Aggiungere `private currentSource: ControlSource = 'HAND'`
  - Public `setActiveSource(s: ControlSource): void` → aggiorna `currentSource`
  - In `tick()` calcolo threshold: `const effective = currentSource === 'HAND' ? handModeThreshold : threshold`
- `src/main/AppShell.ts`: nel listener `controlState.on('change')` chiamare `cursorMonitor.setActiveSource(source)`

### Step 4 — PAUSED indicator amplification
**Files**:
- `src/main/indicator/StateIndicatorWindow.ts`:
  - Aggiungere logica resize: quando `setState('Paused')` chiamato → `win.setSize(280, 80)`. Per altri stati → `win.setSize(140, 44)`.
- `src/renderer/indicator/indicator.html` + `indicator-renderer.ts`:
  - CSS `@keyframes pulse` (2Hz, alpha 0.6 → 1.0 → 0.6)
  - Quando state === 'Paused' applicare classe `.paused` che attiva l'animazione + cambia layout (font più grande, padding maggiore)
  - Testo aggiornato in italiano
- `src/main/AppShell.ts`:
  - Su transizione FSM verso 'PAUSED' o controlState che porta a IndicatorState `'Paused'`, emit one-shot toast tramite `bridge.emitToast`

### Step 5 — Test
**Test files**:
- `src/renderer/__tests__/IntentEmitter.test.ts` (extend): pause debounce reset on broken streak
- `src/renderer/__tests__/GestureClassifier.test.ts` (extend): open_palm threshold 0.55, distance 0.50 → NOT open_palm
- `src/main/__tests__/SystemCursorMonitor.test.ts` (extend): asymmetric threshold (HAND=30 vs MOUSE=5)
- `src/main/__tests__/FSMReducer.test.ts` (extend): MOVE_CURSOR successful → cursorMonitor.noteHandControlMove called once
- `src/main/__tests__/StateIndicatorWindow.test.ts` (extend): setState('Paused') → setSize(280, 80) called

### Memory updates
- `docs/memory/agents/[debugger or backend-dev].md` (chi esegue lo step)
- `docs/memory/ACTIVITY_LOG.md`
- `docs/memory/DECISIONS.md` (DEC-031: asymmetric mouse threshold; DEC-032: open_palm threshold tightening)

---

## RISKS & MITIGATIONS

| Rischio | Likelihood | Impact | Mitigation |
|---|---|---|---|
| OPEN_PALM_RADIUS 0.55 rende palm_flick_down troppo difficile da triggerare | Med | Med | palm_flick_down usa velocity check + open_palm. Se l'utente lamenta, abbassare a 0.50; mantenere flick velocity threshold separato. Aggiungere setting Advanced "Open palm sensitivity". |
| Anchor su MOVE_CURSOR ogni frame aumenta carico IPC main-process | Low | Low | `noteHandControlMove` è synchronous in-process (no IPC). Operazione O(1). |
| 30px threshold in HAND troppo larga, l'utente fa fatica a passare al mouse | Med | Med | Configurabile via Settings. Default 30 testato in dogfood; tuning rapido se necessario. |
| Indicator pulsante distrae | Low | Low | Solo in PAUSED (stato che PER DESIGN è "ti sei interrotto, recupera"). Se distrae, è perché l'utente lo nota — vittoria. |
| Resize indicator window 140→280 ha latenza visibile su Windows | Low | Low | `BrowserWindow.setSize` è veloce (<10ms). Eventualmente fare 2 finestre separate (stato normale + stato pausa) e nascondere/mostrare. |

---

## VERIFICATION STEPS

Dopo l'implementazione:

```bash
npm run typecheck      # AC-5.2 clean
npm run lint           # AC-5.3 clean
npm test               # AC-5.1 tutti i prior + nuovi pass
npm run build          # AC-5.4 4 entries renderer + main
```

Smoke manuale (`npm run dev` poi minimizza):

1. **AC-1 Open palm**: minimizza, mostra entrambe le mani naturalmente per 5 secondi. Non deve andare in PAUSED. Indicator resta su "Hand Control" o "Mouse Control".
2. **AC-2 Anchor**: in HAND mode minimizzata, muovere lentamente la mano destra (movimenti piccoli, frame ogni ~80ms). Indicator deve restare su "Hand Control" senza flip a MOUSE.
3. **AC-3 Asymmetric threshold**: in HAND mode, vedere se piccoli movimenti del cursore di sistema (notifica) NON triggerano flip a MOUSE. Muovere fisicamente il mouse di >30px → flip a MOUSE.
4. **AC-4 PAUSED visibile**: forza pausa (gesture entrambe le mani aperte tenute 1.5s). Indicator si ingrandisce a 280×80, pulsa amber, testo "⏸ PAUSA — doppio pinch per riprendere", toast appare.
5. **AC-4.5 Reclaim from PAUSED**: doppio pinch su entrambe le mani → torna in HAND mode (anche se prima era PAUSED, perché reclaim chiama setControlSource che è ortogonale alla FSM mode).

---

## FINAL CHECKLIST

- [x] Plan ha acceptance criteria testabili (15 AC, comportamentali)
- [x] Plan referenzia file:line precisi
- [x] Tutti i rischi hanno mitigation
- [x] Niente termini vaghi senza metrica (0.55, 1500ms, 30px, 280×80, 2Hz)
- [x] Plan salvato in `docs/plans/minimize-control-fix.md`
