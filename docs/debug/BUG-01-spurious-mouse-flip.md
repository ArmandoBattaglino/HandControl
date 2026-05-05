# Bug #1 — Flip spurio HAND → MOUSE durante l'uso

**Data apertura:** 2026-05-05
**Stato:** **Temporaneamente risolto · 2026-05-05** — utente conferma "ora molto meglio" dopo round 4 di fix. In osservazione: qualche flip residuo in casi limite + finezze da rifinire in futuro.
**Versione:** v0.2.0
**Severità:** Alta
**Componente:** `src/main/cursor/SystemCursorMonitor.ts` + `src/main/AppShell.ts`

## Sommario fix applicate (round 1-4)

1. **Streak detection** (`requiredStreak: 5` default) — un singolo tick anomalo non basta più per flippare; servono 5 tick consecutivi (≈500 ms) di moto sostenuto.
2. **Soglia HAND alzata** (`handModeThresholdPx: 50` default, era 30) — filtra gli snap di software di terze parti.
3. **Settle window allargata** (`settleMs: 200` default, era 50) — copre più del poll interval (100 ms).
4. **Boot-settle 3 s** in `start()` — niente flip nei primi secondi prima che la mano sia pronta.
5. **Guardia gap automatico** in `noteHandControlMove` — gap > settle arma una extended settle proporzionale al gap (cap 5 s).
6. **Hotfix DICTATING / PAUSED** — il monitor entra in extended settle di 60 s quando il FSM è in stato cursor-frozen, evitando flip durante dettatura.
7. **Patch migration** in `migrateSettings` — utenti con i vecchi default vengono aggiornati ai nuovi automaticamente.

Test: 24 unit test nel file `SystemCursorMonitor.test.ts`, suite totale **719/719 verde**.

## Da rivedere "in futuro" (finezze)

- Esporre `requiredStreak` e `bootSettleMs` nella UI F2 → Mouse Detect.
- Soglia HAND adattativa più alta vicino ai bordi finestra (richiede info Win32 enum windows).
- Telemetria locale dei flip per capire se la frequenza scende davvero a zero in uso reale.
- Eventuale alert visuale nel ghost overlay quando si flippa a MOUSE in background.

---


## 1. Sintomo

> "A volte succede mentre muovo la mano e mi appare il mouse a caso." — utente, 2026-05-05

Mentre l'utente sta pilotando il cursore con la mano destra (movimento attivo, mano in inquadratura), il `SystemCursorMonitor` flippa spontaneamente `ControlSource` da `HAND` a `MOUSE`. Una volta in MOUSE, il gate del FSMReducer blocca MOVE_CURSOR e l'utente è costretto al doppio-pinch reclaim. **Si verifica spesso ai bordi delle finestre** (non i bordi dello schermo).

## 2. Ambiente di riferimento

- Risoluzione display: **1920×1080**
- Scala Windows: **100%**
- `SnapToDefaultButton` registry: **0** (disattivato)
- Software di terze parti che possono modificare il cursore: **presenti** (PowerToys, FancyZones, software OEM mouse, ecc.). L'utente NON intende disabilitarli — la fix deve convivere.

Cause precedentemente sospettate ed ESCLUSE:
- §3.A — mismatch DIP/fisico nut-js↔Electron (escluso da scala 100%).
- §3.I — Snap-to-default-button OS (escluso da regkey).
- §3.C — silenzio MOVE_CURSOR (escluso: utente conferma movimento attivo).

## 3. Root cause

**Causa primaria:** la logica di detection di `SystemCursorMonitor.tick()` flippa a MOUSE su **un singolo tick** in cui `delta > handThreshold` e fuori dalla finestra `settleMs`. Una sola osservazione anomala (snap di FancyZones, hover-magnet di un'app, intercettazione driver mouse OEM, "smart precision" di certi mouse gaming, frame skip di MediaPipe che lascia stale `lastSampledPos`) produce un flip che diventa **sticky** finché l'utente non fa il doppio-pinch reclaim.

**Causa contributiva:** `settleMs = 50 ms` < `pollIntervalMs = 100 ms`. La grace window post-MOVE_CURSOR si chiude tra due tick. Se il primo tick post-move arriva a 60 ms, settle è già scaduto.

**Causa contributiva 2:** `handModeThresholdPx = 30 px` è troppo bassa per essere robusta a snap di terze parti, che tipicamente spostano il cursore di 20-100 px.

Riferimenti codice:
- `src/main/cursor/SystemCursorMonitor.ts:237-290` — `tick()` con la branch single-shot.
- `src/main/cursor/SystemCursorMonitor.ts:121-129` — costruttore default.
- `src/shared/settings-v2.ts:106-130` — defaults `mouseDetect`.

## 4. Fix proposta — detection a conferma multi-tick + soglie più alte

### 4.1 Streak detection

Sostituire la logica "1 tick > soglia → flip" con "**N tick consecutivi sopra soglia → flip**":

```ts
// Nuovo stato interno
private suspicionStreak = 0;

// In tick(), nella branch delta > effectiveThreshold AND fuori settle/debounce:
this.suspicionStreak++;
if (this.suspicionStreak >= REQUIRED_STREAK) {
  this.lastEmitAt = now;
  this.emit('mouse-detected', payload);
  this.suspicionStreak = 0;
}
// In tutti gli altri rami (delta <= threshold, in settle, in debounce):
this.suspicionStreak = 0;
```

Costante `REQUIRED_STREAK = 3` (300 ms di movimento sostenuto a polling 100 ms).

### 4.2 Default settings

In `src/shared/settings-v2.ts`:
- `settleMs: 50 → 200`
- `handModeThresholdPx: 30 → 50`
- `movementThresholdPx: 5` invariato (è la soglia in MOUSE mode, deve restare bassa per consentire return rapido al mouse fine quando già in MOUSE).
- Aggiungere campo `requiredStreak: number` con default 3, esposto in F2 → Mouse Detect.

### 4.3 Migrazione settings

Bump `schemaVersion` e in `migrateSettings`:
```ts
// v3 → v4 (esempio): se settleMs/handModeThresholdPx coincidono col default vecchio, aggiornali al nuovo. Lascia intatti override custom.
if (prev.mouseDetect?.settleMs === 50) prev.mouseDetect.settleMs = 200;
if (prev.mouseDetect?.handModeThresholdPx === 30) prev.mouseDetect.handModeThresholdPx = 50;
prev.mouseDetect.requiredStreak ??= 3;
```

### 4.4 UI in F2 → Mouse Detect

Aggiungere slider/spinner per `requiredStreak` (range 1-10). Etichetta IT: "Tick di conferma per rilevamento mouse fisico". Default 3.

## 5. Acceptance criteria

| ID | Criterio | Misura |
|----|----------|--------|
| AC-1 | In una sessione di 30 min con HUD aperta, mano in inquadratura, **0 flip spuri** non causati da movimento mouse fisico intenzionale. | log monitor, count = 0 |
| AC-2 | Snap singolo (1 tick > soglia, poi 0) NON triggera flip. | unit test |
| AC-3 | Movimento mouse fisico continuativo (3+ tick > soglia) flippa a MOUSE entro 300 ms. | unit test |
| AC-4 | `noteHandControlMove` durante uno streak resetta lo streak a 0. | unit test |
| AC-5 | Migrazione: utenti con vecchi default vengono aggiornati ai nuovi. Utenti con override personalizzati restano intatti. | unit test su migrateSettings |
| AC-6 | Tutti i 513 test esistenti restano verdi. | `npm test` |
| AC-7 | `npm run typecheck` e `npm run lint` puliti. | CI |

## 6. Implementazione step-by-step

### Step 1 — SystemCursorMonitor (1 h)

File: `src/main/cursor/SystemCursorMonitor.ts`
- Aggiungere `private suspicionStreak = 0;` accanto agli altri campi privati.
- Aggiungere `private readonly requiredStreak: number;` letto da opts (default 3).
- In `tick()` riscrivere la branch della detection per accumulare streak.
- Tutti i return path (in settle, in debounce, delta sotto soglia) DEVONO resettare `suspicionStreak = 0`.
- `noteHandControlMove`: aggiungere `this.suspicionStreak = 0;`.
- `setActiveSource`: NON resettare streak (se l'utente è in MOUSE da prima, lo streak è già 0).

File: `src/main/cursor/SystemCursorMonitor.ts` interface
- Aggiungere `requiredStreak?: number` in `SystemCursorMonitorOpts`.

### Step 2 — Defaults & schema migration (30 min)

File: `src/shared/settings-v2.ts`
- Bump `schemaVersion` constant (era 2, diventa 3 — verificare il valore corrente prima del cambio).
- Cambiare default `mouseDetect.settleMs` 50 → 200.
- Cambiare default `mouseDetect.handModeThresholdPx` 30 → 50.
- Aggiungere `mouseDetect.requiredStreak: 3` con zod schema `z.number().int().min(1).max(10).default(3)`.
- In `migrateSettings`, branch versione corrente → nuova: aggiornare i 3 campi come sopra.

File: `src/shared/__tests__/settings-v2.test.ts`
- Aggiungere caso "v2 → v3 con default vecchi → aggiorna al nuovo".
- Aggiungere caso "v2 → v3 con override custom → preserva".
- Aggiungere caso "v2 → v3 senza requiredStreak → default 3".

### Step 3 — Wiring in AppShell (15 min)

File: `src/main/AppShell.ts`
- Riga ~219: passare `requiredStreak: initialSettingsForMonitor.mouseDetect.requiredStreak` al costruttore di `SystemCursorMonitor`.
- Verificare che `settingsStore.onChange` ripropaghi cambi runtime al monitor (oggi richiede restart — ok per MVP, documentare).

### Step 4 — Unit test (1 h)

File: `src/main/__tests__/SystemCursorMonitor.test.ts`
- "snap singolo non triggera": fake screen.getCursorScreenPoint sequence [(0,0), (100,0), (100,0), (100,0)] con poll 100ms → 0 emit.
- "streak completa triggera": [(0,0), (40,0), (80,0), (120,0)] → 1 emit dopo terzo tick.
- "noteHandControlMove resetta streak": dopo 2 tick > soglia, chiamare noteHandControlMove → terzo tick > soglia non triggera.
- "settle 200 ms maschera": noteHandControlMove(0,0), poll a t+100 e t+150 con delta 60 → 0 emit (entrambi in settle).
- "soglia HAND 50": delta=40 in HAND mode → no streak. delta=60 → streak.

### Step 5 — UI Mouse Detect (45 min)

File: `src/renderer/settings/SettingsPanel.ts` (sezione mouse-detect)
- Aggiungere row "Tick di conferma" con `<input type="number" min="1" max="10">` legato a `mouseDetect.requiredStreak`.
- Test in `src/renderer/__tests__/SettingsPanel.test.ts`.

### Step 6 — Verifica end-to-end (30 min)

- `npm test` → 513 + nuovi test verdi.
- `npm run typecheck`, `npm run lint`.
- Smoke manuale: 30 min di uso con HUD aperta, conta flip spuri (atteso 0).
- Aggiornare `docs/memory/CHANGELOG.md` con la fix.

## 7. Rischi & mitigazioni

| Rischio | P | Impatto | Mitigazione |
|---------|---|---------|-------------|
| Latenza flip MOUSE +200ms percepita "lenta" | Media | Bassa | È in MOUSE→HAND→MOUSE: appena l'utente muove davvero il mouse continuativamente, 300 ms è accettabile. Reclaim HAND→MOUSE è esplicita (doppio-pinch), latenza non cambia. |
| Streak troppo permissivo: mouse fisico lento non flippa più | Bassa | Media | requiredStreak esposto in UI, utente può abbassarlo a 2 o 1 se preferisce. |
| Migrazione settings rompe utenti con override | Bassa | Media | Branch in migrateSettings aggiorna SOLO se valore = vecchio default. Override custom preservati. Test esplicito. |
| Conflitto con la fix di Bug #2 (gate MOUSE) | Bassa | Bassa | I due bug sono ortogonali. Bug #1 cambia la frequenza del flip; Bug #2 cambia il comportamento dopo il flip. Test sequenziali. |

## 8. Verifica post-merge

1. **Ripro pre-fix:** sessione di 10 min con HUD aperta, ascolta i flip spuri. Atteso: ≥ 1.
2. **Ripeti post-fix:** stessa sessione. Atteso: 0.
3. **Test mouse fisico:** muovi il mouse fisico ≥ 300 ms. Atteso: flip a MOUSE.
4. **Test reclaim:** doppio-pinch ripristina HAND in ≤ 100 ms (invariato).
5. **Test migration:** avvia con `~/.config/HandControl/config.json` v2 esistente → controlla che venga aggiornato a v3 e i tre campi assumano i nuovi default.

## 8.bis Causa identificata in dogfood (2026-05-05)

### Evidenza dai log dell'utente

```
[bug01-monitor] note(0,830) ageSinceLast=617ms streak=0          ← gap di 617ms
[bug01-monitor] delta=1645.4 ... inSettle=true sinceMove=110ms
[bug01-monitor] delta=73.5 ... inSettle=false sinceMove=331ms    ← settle scaduto
[bug01-monitor] delta=284.5 ... streak=1
[bug01-monitor] delta=268.3 ... streak=2
[bug01-monitor] EMIT prev=(1597,805) cur=(1477,1045)
[bug01-control] HAND→MOUSE reason=auto-detect fsm=CURSOR
```

### Root cause aggiuntiva: hand-resume gap

`noteHandControlMove` viene chiamato a 33-70 ms di distanza in regime stabile (CURSOR_THROTTLE_MS=33 ms in IntentEmitter). Quando il gap salta a > 200 ms (settle window), succede uno di questi:
- mano fuori inquadratura per 0.5-1 secondo;
- gesture non-CURSOR per qualche frame (PAUSED, DICTATING, swipe);
- minimize→ghost transition (renderer rAF stallato);
- MediaPipe inference stutter sotto carico (Whisper init + GC concorrenti).

Al ripristino dell'attività di tracking, il PRIMO `noteHandControlMove` arriva dopo che `lastHandMoveAt` ha più di 200 ms. La settle window è già scaduta. Il prossimo tick legge un cursore molto distante da `lastSampledPos` (la mano si è mossa molto durante il gap → il filtro One-Euro produce coordinate diverse). Streak parte: 1 → 2 → 3 → flip a MOUSE.

L'utente ha confermato anche che **succede in modalità minimize/overlay** — coerente: il rendering è throttlato, la pump del HandTracker rallenta, il gap è frequente.

### Fix aggiuntiva implementata

In `noteHandControlMove`:
```ts
const ageSinceLast = now - this.lastHandMoveAt;
if (ageSinceLast > this.settle) {
  const extra = Math.max(this.settle * 4, 1000);
  this.oneShotExtendedSettleUntil = now + extra;
}
```

Quando rileva un gap superiore alla settle window, arma una extended settle "generosa" (max(800ms, 1000ms) = 1000ms con default settle=200) per assorbire il burst di catch-up post-resume. Costa zero in regime stabile (gap < settle = no extension) e annulla la causa primaria del flip in regime instabile.

In aggiunta, `win.on('minimize')` con backgroundMode armerà `extendSettleOnce(2000)` per coprire la transizione minimize→ghost, dove il renderer ha latenza sicuramente alta.

Test: `hand-resume after a long gap arms extended settle (no spurious flip)` aggiunto in `SystemCursorMonitor.test.ts`.

## 9. Logging strumentale (durante il test)

Da inserire come parte del Step 1 e rimuovere al Step 6. Tutti i log gating su:
```ts
const DEBUG = process.env.HANDCONTROL_LOG_LEVEL === 'debug';
```

### 9.1 `SystemCursorMonitor.tick`

In `src/main/cursor/SystemCursorMonitor.ts`, prima del return finale del tick aggiungere:
```ts
if (DEBUG && (delta > this.thresh / 2 || this.suspicionStreak > 0)) {
  console.info(
    `[bug01-monitor] delta=${delta.toFixed(1)} thr=${effectiveThreshold} ` +
    `src=${this.currentSource} streak=${this.suspicionStreak} ` +
    `inSettle=${inSettle} inDebounce=${inDebounce} ` +
    `sinceMove=${(now - this.lastHandMoveAt)|0}ms`
  );
}
```

E sull'emit:
```ts
if (DEBUG) {
  console.warn(
    `[bug01-monitor] EMIT mouse-detected delta=${delta.toFixed(1)} ` +
    `streak=${REQUIRED_STREAK} prev=(${prev.x},${prev.y}) cur=(${cur.x},${cur.y})`
  );
}
```

### 9.2 `noteHandControlMove`

Aggiungere:
```ts
if (DEBUG) {
  const ageSinceLast = this.lastHandMoveAt ? Date.now() - this.lastHandMoveAt : -1;
  console.info(`[bug01-monitor] note(${xPx},${yPx}) ageSinceLast=${ageSinceLast}ms`);
}
```

### 9.3 `ControlStateService.setSource` (subscribe in AppShell)

In `src/main/AppShell.ts:660` (`controlState.on('change', ...)`):
```ts
if (DEBUG) {
  console.warn(
    `[bug01-control] ${payload.previous}→${payload.source} reason=${payload.reason} ` +
    `fsm=${currentFsm} winState=${win.isMinimized() ? 'min' : 'shown'}`
  );
}
```

### 9.4 Avvio del processo

In `src/main/AppShell.ts` dopo che `cursorMonitor` è stato costruito:
```ts
if (DEBUG) {
  console.info(
    `[bug01-config] poll=${initialSettingsForMonitor.mouseDetect.pollIntervalMs}ms ` +
    `settle=${initialSettingsForMonitor.mouseDetect.settleMs}ms ` +
    `thrMouse=${initialSettingsForMonitor.mouseDetect.movementThresholdPx} ` +
    `thrHand=${initialSettingsForMonitor.mouseDetect.handModeThresholdPx} ` +
    `streak=${initialSettingsForMonitor.mouseDetect.requiredStreak}`
  );
}
```

### 9.5 Come usarli durante il test

```bash
# Windows PowerShell
$env:HANDCONTROL_LOG_LEVEL="debug"; npm run dev
```

Cosa cercare nei log:
- Sequenza `streak=1` → `streak=2` → `streak=3` → `EMIT` → in 300 ms a partire da quando l'utente ha mosso il mouse fisico = comportamento corretto.
- `streak=1` poi al tick successivo `streak=0` (snap di terzi) = comportamento corretto, no flip.
- `EMIT` con `sinceMove < 200ms` = potenziale settle troppo stretto, bug residuo.
- Picco di `delta` su tick consecutivi senza che l'utente abbia mosso il mouse = qualche software esterno sta intercettando — `streak` accumula e flippa erroneamente. **Patch 2:** alzare `requiredStreak` a 4-5 oppure alzare `handModeThresholdPx`.

### 9.6 Filtri per estrarre i log

```bash
# Estrarre solo log Bug #1 da una sessione di test
grep "\[bug01-" devlog.txt > bug01-evidence.txt
```

## 10. Out of scope

- Bug #2 (gate MOUSE incompleto su CLICK/SHORTCUT/ActionExecutor) — `BUG-02-mouse-mode-gate.md`.
- Bug #3 (crash STT durante dettatura) — `BUG-03-stt-stack-overrun.md`.
- Refactor coordinate space DIP/fisico (non necessario, scala 100%).
