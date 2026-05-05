# Bug #2 — La mano controlla cursore/click anche quando ControlSource = MOUSE

**Data apertura:** 2026-05-05
**Stato:** **Temporaneamente risolto · 2026-05-05** — utente conferma "ora molto meglio". Policy A applicata e verificata. Restano finezze UX (es. discoverability del reclaim).
**Versione:** v0.2.0
**Severità:** Alta (correttezza + sicurezza)
**Componenti:** `src/main/fsm/FSMReducer.ts`, `src/main/actions/ActionExecutor.ts`, `src/main/AppShell.ts`, `src/renderer/bindings/BindingDispatcher.ts`

## Sommario fix applicate

1. **Hard gate completo nel FSMReducer** — in MOUSE ogni Intent eccetto `PANIC_EXIT` viene bloccato con `reason: 'mouse_control_active'`. Niente più click "fantasma" su posizione sbagliata.
2. **Gate `ControlSource` su `ActionExecutor`** — chiusa la falla che lasciava passare le binding custom (`click`, `shortcut`, `type_text`, `launch_app`, `open_url`, `macro`, `pause_toggle`, `ptt`, `system`).
3. **Gate `ControlSource` su `BindingDispatcher`** lato renderer — defense in depth, evita IPC inutili.
4. **Toast 1× per sessione MOUSE** — "Mouse attivo — fai doppio-pinch su entrambe le mani per riprendere".
5. **Split `resetMonitorBaseline` / `resetForReclaim`** — `win.on('focus')` non forza più HAND silenziosamente. Solo `win.on('restore')` lo fa.
6. **Nuovo error code** `'mouse_control_active'` in `ActionLogger`.

Test: nuovi describe in `FSMReducer-mouseControl.test.ts`, `ActionExecutor.test.ts` (9 cases per kind), `BindingDispatcher.test.ts`. Suite totale **719/719 verde**.

## Da rivedere "in futuro" (finezze UX)

- Discoverability del gesto reclaim — qualche utente potrebbe non capire "doppio-pinch entrambe le mani" dal solo toast.
- Reclaim alternativo via tasto fisico (es. F8) per chi fa fatica con il gesto.
- Toast persistente nel ghost overlay quando minimizzato (oggi il toast vive solo nella HUD principale).
- Tray menu badge "MOUSE" durante il flip — feedback indipendente dall'overlay.

---


## 1. Sintomo

> "Mi capita anche che sto usando il mouse o facendo altro e posso controllare o fare click con la mano sinistra anche se in realtà non faccio il doppio pinch." — utente, 2026-05-05

Quando `ControlSource = MOUSE`, l'utente si aspetta che **nessun gesto della mano** produca side effect, finché non viene eseguito il doppio-pinch reclaim. In realtà oggi:
- Il movimento cursore (MOVE_CURSOR / DRAG_*) viene gateato → ok.
- **Click pinch-thumb-index/middle continuano a funzionare** → click "fantasma" mentre l'utente usa il mouse.
- **Shortcut (Ctrl+C, Alt+Tab, ...) continuano a funzionare** → input keyboard fantasma.
- **Dictation (DICTATE_START)** continua a funzionare → registrazione audio fantasma.
- **Azioni binding custom** (qualunque kind via `action:execute` RPC) bypassano completamente il gate.

## 2. Root cause

### 2.1 Gate FSMReducer parziale "by design"

`src/main/fsm/FSMReducer.ts:121-136` filtra solo cursor-moving Intents:
```ts
if (this.controlState && this.controlState.getSource() === 'MOUSE') {
  if (intent.type === 'MOVE_CURSOR' || intent.type === 'DRAG_START' || intent.type === 'DRAG_END') {
    return { ok: false, reason: 'mouse_control_active' };
  }
}
```

Il commento di riga 122-124 documenta esplicitamente "CLICK / SHORTCUT / DICTATE_* are unaffected". L'utente ha rifiutato questa policy e richiede **policy A — hard gate completo**.

### 2.2 Bypass totale via ActionExecutor

`src/main/actions/ActionExecutor.ts` non importa né consulta `controlState` (verificato con grep `controlState|ControlSource|getSource` → 0 match). Tutte le 9 kind di `ActionDescriptor` passano senza alcun controllo. Le binding custom dell'utente sono quindi eseguibili anche in MOUSE mode.

### 2.3 Reset HAND su `win.on('focus')` viola DEC-016

`src/main/AppShell.ts:881-887` chiama `resetForReclaim('window-focus')` ad ogni focus dell'HUD principale. `resetForReclaim` (riga 856-863) include `controlState.setSource('HAND', reason)` — quindi qualunque focus ripristina HAND **senza** reclaim gesture esplicita. Questo viola l'invariante DEC-016 / Blocco 5: "il ritorno a HAND da MOUSE deve essere SOLO via doppio-pinch reclaim".

## 3. Decisione di design — Policy A (hard gate completo)

> Decisione utente, 2026-05-05.

In MOUSE mode:
- **Nessun** gesto della mano produce side effect (no click, no shortcut, no dictation, no binding action, no pause toggle).
- L'unica via di uscita è il **doppio-pinch reclaim** (Blocco 5, RPC `SET_CONTROL_SOURCE`, NON passa per il FSMReducer).
- **PANIC_EXIT** (tasto Esc fisico) resta sempre attivo (ShortcutGuard).

## 4. Fix proposta

### 4.1 Estendere il gate del FSMReducer

In `src/main/fsm/FSMReducer.ts:121-136`, sostituire la branch:
```ts
if (this.controlState && this.controlState.getSource() === 'MOUSE') {
  if (intent.type !== 'PANIC_EXIT') {
    // Toast 1× per sessione MOUSE (vedi 4.5)
    this.maybeEmitMouseGateToast();
    return { ok: false, reason: 'mouse_control_active' };
  }
}
```

Tutti gli Intent eccetto PANIC_EXIT vengono respinti. Il reclaim NON arriva al reducer (passa via SET_CONTROL_SOURCE RPC) quindi non serve eccezione.

Aggiornare il commento di riga 121-127 per riflettere la nuova policy.

### 4.2 Gate `ControlSource` su `ActionExecutor`

In `src/main/actions/ActionExecutor.ts`:
- Aggiungere `controlState: ControlStateService` alle `ActionExecutorDeps`.
- All'inizio di `execute(action)` (prima del switch sul kind):
  ```ts
  if (this.controlState.getSource() === 'MOUSE') {
    return { ok: false, error: 'mouse_control_active' };
  }
  ```

In `src/main/AppShell.ts:296-310`, iniettare `controlState` nel costruttore.

### 4.3 Gate lato renderer (defense in depth)

In `src/renderer/bindings/BindingDispatcher.ts`:
- Aggiungere stato `private currentSource: ControlSource = 'HAND'`.
- Esporre `setControlSource(source: ControlSource)`.
- In `process(...)` skip totale se `currentSource === 'MOUSE'`.

In `src/renderer/AppRoot.ts`:
- Subscribe a `IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED`.
- Su evento: `dispatcher.setControlSource(payload.source)`.

L'IntentEmitter NON va gateato lato renderer per i motivi seguenti:
- IntentEmitter contiene la `DoublePinchReclaimDetector` che DEVE girare anche in MOUSE (è l'unica via di reclaim).
- Le altre Intent (MOVE_CURSOR, CLICK, ecc.) generate dall'IntentEmitter sono gateate lato main da §4.1.

### 4.4 Restringere `win.on('focus')` reset

In `src/main/AppShell.ts`, sostituire `resetForReclaim` con due funzioni separate:

```ts
// Solo refresh baseline + extended settle. Non tocca controlState.
const resetMonitorBaseline = (): void => {
  if (cursorMonitor.isRunning()) {
    cursorMonitor.stop();
    cursorMonitor.start();
  }
  cursorMonitor.extendSettleOnce(2000);
};

// Refresh baseline + force HAND. Solo per win.on('restore').
const resetForReclaim = (reason: string): void => {
  resetMonitorBaseline();
  controlState.setSource('HAND', reason);
};

win.on('restore', () => {
  // ... (logica esistente per ghost / lifecycle event)
  resetForReclaim('window-restore');
});

win.on('focus', () => {
  const now = Date.now();
  if (now - lastFocusResetAt < 500) return;
  lastFocusResetAt = now;
  resetMonitorBaseline();  // NIENTE force HAND
});
```

Dopo questa modifica, l'unica via dal MOUSE al HAND è:
1. **Doppio-pinch reclaim** (intenzionale, DEC-016).
2. **`win.on('restore')`** (l'utente ha intenzionalmente riportato la HUD in primo piano dopo minimize — è un atto chiaro).

### 4.5 Toast user-facing

In `FSMReducer`, aggiungere flag `private mouseGateToastShownInSession = false`.
- Reset a `false` su ogni `controlState.on('change', ...)` con `source = 'MOUSE'` (subscribe nel costruttore o setter).
- Helper `maybeEmitMouseGateToast()`:
  ```ts
  if (!this.mouseGateToastShownInSession) {
    this.mouseGateToastShownInSession = true;
    this.bridge.emitToast({
      level: 'warn',
      message: 'Mouse attivo — fai doppio-pinch su entrambe le mani per riprendere',
      durationMs: 4000,
    });
  }
  ```

Discoverability migliorata: l'utente capisce subito perché i suoi gesti non funzionano.

## 5. Acceptance criteria

| ID | Criterio | Misura |
|----|----------|--------|
| AC-1 | In MOUSE mode, ogni Intent eccetto PANIC_EXIT viene respinto con `reason: 'mouse_control_active'`. | unit test FSMReducer per ogni kind |
| AC-2 | In MOUSE mode, `ActionExecutor.execute(...)` di ogni kind ritorna `{ok:false, error:'mouse_control_active'}` senza eseguire side effect. | unit test ActionExecutor per ogni kind |
| AC-3 | In MOUSE mode, `BindingDispatcher.process(...)` non chiama `action:execute` RPC. | unit test BindingDispatcher |
| AC-4 | `win.on('focus')` NON forza HAND. | unit test AppShell + integration |
| AC-5 | `win.on('restore')` continua a forzare HAND (comportamento invariato per UX restore). | unit test |
| AC-6 | Doppio-pinch reclaim è l'unica via funzionante MOUSE→HAND in normale uso. | smoke manuale |
| AC-7 | Toast "Mouse attivo" emesso al primo Intent bloccato per sessione MOUSE. | unit test |
| AC-8 | Tasto Esc fisico (PANIC_EXIT) continua a funzionare in MOUSE. | unit test ShortcutGuard + manual |
| AC-9 | Tutti i 513 test esistenti restano verdi. | `npm test` |
| AC-10 | `npm run typecheck` e `npm run lint` puliti. | CI |

## 6. Implementazione step-by-step

### Step 1 — FSMReducer hard gate (45 min)

File: `src/main/fsm/FSMReducer.ts`
- Aggiungere campo `private mouseGateToastShownInSession = false`.
- Aggiungere subscribe a `controlState.on('change', ...)` nel costruttore: reset flag a `false` se `source === 'MOUSE'`.
- Riscrivere branch `MOUSE` filtering: tutti gli Intent eccetto PANIC_EXIT respinti + helper `maybeEmitMouseGateToast`.
- Aggiornare commento riga 121-127.

File: `src/main/__tests__/FSMReducer-mouseControl.test.ts`
- Aggiungere casi per CLICK, SHORTCUT, DICTATE_START, DICTATE_AUDIO_CHUNK, DICTATE_STOP, PAUSE_TOGGLE → tutti `mouse_control_active`.
- PANIC_EXIT → passa.
- Toast emesso 1 volta sola per sessione.

### Step 2 — ActionExecutor gate (30 min)

File: `src/main/actions/ActionExecutor.ts`
- Aggiungere `controlState: ControlStateService` a `ActionExecutorDeps` interface.
- All'inizio di `execute(action)`, gate `MOUSE → return {ok:false, error:'mouse_control_active'}`.

File: `src/main/AppShell.ts:296-310`
- Iniettare `controlState` nel `new ActionExecutor({...})`.

File: `src/main/__tests__/ActionExecutor.test.ts`
- Aggiungere `describe('MOUSE control gate')` con 9 casi (uno per kind).
- Mock `controlState.getSource` per ritornare 'MOUSE'.
- Verificare `os.click`, `os.typeText`, `spawn`, `shell.openExternal`, `emitIntent` NON chiamati.

### Step 3 — BindingDispatcher gate renderer (30 min)

File: `src/renderer/bindings/BindingDispatcher.ts`
- Stato `currentSource`, setter `setControlSource`.
- In `process(...)`, early return se MOUSE.

File: `src/renderer/AppRoot.ts`
- Subscribe a `CONTROL_SOURCE_CHANGED` (può essere già sottoscritto per HUD banner — riusare).
- Forward al dispatcher.

File: `src/renderer/__tests__/BindingDispatcher.test.ts`
- Caso "MOUSE source → process is no-op".

### Step 4 — AppShell focus/restore separation (30 min)

File: `src/main/AppShell.ts`
- Splittare `resetForReclaim` in `resetMonitorBaseline` + `resetForReclaim`.
- `win.on('focus')` chiama solo `resetMonitorBaseline`.
- `win.on('restore')` chiama `resetForReclaim('window-restore')` (invariato).

File: `src/main/__tests__/AppShell-background.test.ts`
- Verificare focus event NON chiama `controlState.setSource('HAND', ...)`.
- Verificare restore event SI chiama setSource HAND.

### Step 5 — Verifica end-to-end (45 min)

- `npm test` (513 + nuovi).
- `npm run typecheck`, `npm run lint`.
- Smoke manuale:
  - flip a MOUSE intenzionale (muovi il mouse fisico) → prova ogni gesto della mano (pinch, scissors, fist, swipe) → nessun effetto, toast appare.
  - doppio-pinch entrambe le mani → torna a HAND → gesti funzionano di nuovo.
  - tasto Esc fisico in MOUSE → app esce con panic.
- Aggiornare `docs/memory/CHANGELOG.md` e `docs/memory/DECISIONS.md` (nuova DEC: "Policy A hard gate in MOUSE mode").

## 7. Rischi & mitigazioni

| Rischio | P | Impatto | Mitigazione |
|---------|---|---------|-------------|
| L'utente flippa accidentalmente a MOUSE e perde tutti i gesti — confusione | Media | Media | Toast §4.5 spiega come uscire. |
| Reclaim gesture (doppio-pinch) difficile da eseguire correttamente | Media | Alta | Già coperto da `DoublePinchReclaimDetector` test. Eventuale dogfood: aumentare la finestra temporale del detector se l'utente segnala. Tracciare separatamente. |
| Una vecchia binding custom dell'utente smette di funzionare in MOUSE | Bassa | Bassa | È esattamente l'effetto richiesto da policy A. Documentato in toast. |
| Restore cambio comportamento rompe minimize-control-fix.md AC-4.4 | Bassa | Media | AC-4.4 era "esplicito toast su minimize → PAUSED". `win.on('restore')` ancora forza HAND — invariato. Solo focus cambia. |
| Test esistente verifica che focus forza HAND e va in rosso | Alta | Bassa | Aggiornare il test per riflettere il nuovo comportamento. Annotare in DECISIONS.md. |

## 8. Verifica post-merge

1. **Repro pre-fix:** flip a MOUSE → prova click pinch → click avviene (bug). Repro post-fix → click bloccato.
2. **Focus reset:** flip a MOUSE → minimizza HUD (background mode off → pause; o on → ghost) → riapri con click in taskbar (focus, non restore) → verificare ControlSource resta MOUSE (post-fix). Pre-fix: HAND.
3. **Restore reset:** flip a MOUSE → minimizza → riapri con restore (click su tray "Show") → ControlSource = HAND (invariato).
4. **Reclaim:** flip a MOUSE → doppio-pinch → HAND (invariato).
5. **Panic Esc:** flip a MOUSE → tasto Esc fisico → app esce e modificatori rilasciati (invariato).

## 9. Logging strumentale (durante il test)

Gating su `process.env.HANDCONTROL_LOG_LEVEL === 'debug'`. Rimuovere dopo conferma fix.

### 9.1 FSMReducer gate hit

In `src/main/fsm/FSMReducer.ts`, dentro la branch `if (controlState.getSource() === 'MOUSE')`:
```ts
if (DEBUG) {
  console.warn(`[bug02-fsm] gate kind=${intent.type} state=${this.state} → blocked`);
}
```

E nel branch PANIC_EXIT che passa:
```ts
if (DEBUG) {
  console.warn(`[bug02-fsm] gate kind=${intent.type} → ALLOWED (panic exception)`);
}
```

### 9.2 ActionExecutor gate hit

In `src/main/actions/ActionExecutor.ts.execute`:
```ts
if (this.controlState.getSource() === 'MOUSE') {
  if (DEBUG) {
    console.warn(`[bug02-action] gate kind=${action.kind} → blocked`);
  }
  return { ok: false, error: 'mouse_control_active' };
}
```

### 9.3 BindingDispatcher early return

In `src/renderer/bindings/BindingDispatcher.ts.process`:
```ts
if (this.currentSource === 'MOUSE') {
  if (DEBUG) {
    console.info(`[bug02-dispatcher] skip — currentSource=MOUSE`);
  }
  return;
}
```

### 9.4 AppShell focus/restore

In `src/main/AppShell.ts`:
```ts
win.on('focus', () => {
  if (DEBUG) console.info('[bug02-shell] focus → baseline only (no force HAND)');
  // ...
});

win.on('restore', () => {
  if (DEBUG) console.info('[bug02-shell] restore → baseline + force HAND');
  // ...
});
```

E sul subscribe a `controlState.on('change', ...)`:
```ts
if (DEBUG) {
  console.warn(`[bug02-shell] source=${payload.previous}→${payload.source} reason=${payload.reason}`);
}
```

### 9.5 Toast deduplication

In `FSMReducer.maybeEmitMouseGateToast`:
```ts
if (this.mouseGateToastShownInSession) {
  if (DEBUG) console.info('[bug02-toast] already shown this session — skip');
  return;
}
this.mouseGateToastShownInSession = true;
if (DEBUG) console.warn('[bug02-toast] EMIT mouse-active toast');
```

### 9.6 Cosa cercare durante il test

- Ogni gesto della mano in MOUSE deve produrre `[bug02-fsm] gate kind=... → blocked` o `[bug02-action] gate kind=... → blocked`.
- Esattamente UN `[bug02-toast] EMIT` per ciclo MOUSE→HAND→MOUSE.
- `[bug02-shell] focus → baseline only` su Alt+Tab dell'HUD = ControlSource preservato.
- `[bug02-shell] restore → baseline + force HAND` solo se l'utente clicca "Show" da tray o ripristina da minimize = HAND ripristinato.

### 9.7 Filtro

```bash
grep "\[bug02-" devlog.txt > bug02-evidence.txt
```

## 10. Out of scope

- Bug #1 (flip spurio) — `BUG-01-spurious-mouse-flip.md`. Indipendente, può essere mergeato prima o dopo.
- Bug #3 (crash STT) — `BUG-03-stt-stack-overrun.md`.
- Cambio del gesto di reclaim (es. tripla-pinch o altro) — fuori scope, è un'altra discussione UX.
