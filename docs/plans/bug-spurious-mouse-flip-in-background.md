# Bug: passaggio spontaneo HAND → MOUSE in background mode

**Data:** 2026-05-05
**Versione:** v0.2.0
**Riportato da:** utente (dogfood)
**Severità:** Alta — rompe il caso d'uso "modalità background", costringe al doppio-pinch reclaim per riprendere

## 1. Sintomi osservati

> "Soprattutto quando metto l'app in background essenzialmente ogni tanto mi torna al
> controllo del mouse da solo."

- Si verifica con HUD principale minimizzata e `backgroundMode = true`.
- È intermittente ("ogni tanto"), non sistematico.
- L'unico modo per uscire dallo stato MOUSE è il doppio-pinch reclaim (Blocco 5).

## 2. Mappa del flusso di controllo HAND ↔ MOUSE

```
SystemCursorMonitor.tick (ogni 100 ms)
      │ legge electron.screen.getCursorScreenPoint() → DIP coords
      │ confronta con lastSampledPos
      │ se delta > effectiveThreshold (HAND=30 px / MOUSE=5 px)
      │    AND fuori settle (50 ms post-MOVE_CURSOR)
      │    AND fuori debounce (200 ms)
      └──> emit 'mouse-detected'
              │
ControlStateService.setSource('MOUSE','auto-detect')
              │
FSMReducer gate: filtra MOVE_CURSOR / DRAG_* finché controlSource === MOUSE
              │
(uscita possibile solo via SET_CONTROL_SOURCE rpc dal renderer
 dopo doppio-pinch reclaim)
```

Anchors di "settle":
- `FSMReducer.dispatch('MOVE_CURSOR')` → `os.moveCursor(x,y)` → `cursorMonitor.noteHandControlMove(px,py)` (refresh `lastSampledPos` + `lastHandMoveAt`).
- Sul `win.on('focus')` e `win.on('restore')` → `resetForReclaim('window-...')` (stop+start monitor + extendSettleOnce(2000) + force HAND).

Nessun anchor automatico durante la pausa o quando MOVE_CURSOR non viene emesso (mano non visibile, mano in altra modalità non-CURSOR, IntentEmitter throttle).

## 2.bis Nuove evidenze dal log dev e dallo screenshot dell'utente (2026-05-05)

### 2.bis.1 — Crash del main process durante la dettatura: `exit code 3221226505`

**RETTIFICA dopo conferma utente (2026-05-05):** il crash NON avviene al boot. La lazy-init funziona correttamente — `whisper_init_state` viene chiamato al PRIMO `DICTATE_START` della sessione, ed è quello che vediamo nei log.

**Fenomeno reale:** dopo qualche secondo di dettatura attiva (utente tiene il pugno sinistro chiuso, sta parlando, l'audio scorre via `pushChunk(pcm)`), il main process muore con `STATUS_STACK_BUFFER_OVERRUN` (0xC0000409). L'utente perde la sessione.

**Possibili root cause:**

1. **Stack overrun in `whisper_full` / `whisper_pcm_to_mel`:** il decoder Whisper alloca buffer su stack durante l'inferenza. Su modelli `base` con `n_audio_state=512` e segmenti lunghi può superare lo stack di un thread. smart-whisper (Node.js binding) eredita questo rischio. Il fix upstream è settare `--ggml-max-tokens` o usare un thread-pool con stack più ampio. In alternativa: passare al modello `tiny` o aumentare `Worker --stack-size` se smart-whisper lo espone.
2. **Race fra `pushChunk` e `stop()`** dentro smart-whisper: se `DICTATE_STOP` arriva mentre c'è un `whisper_full` in volo, il binding può dereferenziare un puntatore liberato. Verificare in `src/main/stt/STTService.ts`.
3. **Buffer PCM disallineato:** il worklet renderer side (`pcm-worklet.js`) emette Float32 a 16 kHz. Se la frame size non è multiplo di 320 (20 ms) o se in qualche tick passiamo un chunk di byte-length sbagliata a `pushChunk`, smart-whisper potrebbe scrivere oltre il buffer interno.
4. **Native build mismatch:** smart-whisper compila contro una specifica versione di V8/Node-API. Se la versione di Electron è cambiata e `npm rebuild` non è stato rifatto, l'ABI è disallineata e il binding crasha in modi imprevedibili.
5. **CFG / control flow guard di Windows** che scatta su un `__fastfail` interno di whisper.cpp quando c'è una stack-cookie corruption — questo È il significato letterale di 0xC0000409, è il sintomo non la causa.

**Verifica:**
- Reproduce con `--inspect-brk` su electron main, attaccare `windbg` per leggere lo stack al `__fastfail`.
- Provare `ggml-tiny.bin` invece di `base` per vedere se la frequenza del crash cambia (se sì → cause 1).
- Provare `npm rebuild smart-whisper` e poi rifare la dettatura (cause 4).
- Ispezionare `STTService.start/stop/pushChunk` per cause 2/3.
- Aggiungere `process.on('exit')` con stack trace in `STTService` per catturare il momento esatto.

### 2.bis.1.timing — il crash è al `DICTATE_STOP`, non durante il push

Lettura di `src/main/stt/STTService.ts`:
- `pushChunk(pcm)` (riga 210) è SOLO `Buffer.concat`/append. Niente chiamata native pesante.
- `stop()` (riga 240+) concatena gli Int16 in Float32 e chiama `this.whisper.transcribe(float, {...})` (riga 286). **Qui** smart-whisper invoca whisper.cpp `whisper_full` → la riga in cui scatta `STATUS_STACK_BUFFER_OVERRUN`.

L'utente dice "dopo qualche secondo di dettatura" — ma il transcribe parte SOLO al rilascio del pugno (DICTATE_STOP). Il "qualche secondo" è quindi probabilmente la latenza del transcribe stesso (whisper.cpp impiega ~1 s per un audio di pochi secondi su CPU), durante la quale il main muore.

Causa molto probabile: **stack overrun dentro whisper.cpp** durante `whisper_full`. Note pratiche:
- Il modello `base` ha 6 audio layer × 8 head con stati di tipo float che, se allocati su stack del thread principale (default 1 MB su Windows), superano lo spazio.
- smart-whisper potrebbe lanciare `whisper_full` sul main thread invece che su un worker. Verificare `node_modules/smart-whisper/lib/*` se l'inferenza è in `Worker_thread` o no.
- Workaround possibili: `gpu: true` (riga 181: `new Whisper(modelPath, { gpu: false })` — provare `true` se disponibile). Oppure scendere a `tiny` (più piccolo, meno layer, meno stack pressure).
- Fix vero: patch upstream o compilazione locale di smart-whisper con `/STACK:8388608` (Windows linker).

### 2.bis.1.legacy — (analisi precedente errata, mantenuta per cronologia)

**Vecchia ipotesi (errata):** il crash avveniva al boot perché la lazy-init era violata. Falso: l'utente ha confermato che il boot procede normalmente; i log mostrati erano del primo PTT di quella sessione, non del boot.

Output `npm run dev`:
```
[electron] whisper_init_state: kv self size  =   18.87 MB
[electron] whisper_init_state: kv cross size =   18.87 MB
[electron] whisper_init_state: kv pad  size  =    3.15 MB
[electron] wait-on tcp:5173 dist/main/index.js && cross-env ... electron dist/main/index.js
            exited with code 3221226505
--> Sending SIGTERM to other processes..
```

`3221226505` (= `0xC0000409`) è `STATUS_STACK_BUFFER_OVERRUN` di Windows — tipicamente innescato da `__fastfail` / `/GS` cookie corruption nel codice nativo.

**Punti load-bearing:**
- Il crash arriva **DURANTE l'inizializzazione di `whisper_init_state`** (kv self / kv cross / kv pad sono le ultime tre righe prima del termina­re del processo).
- CLAUDE.md / `src/main/AppShell.ts:259-264` documenta esplicitamente che `STTService.init` provocava `STATUS_STACK_BUFFER_OVERRUN inside whisper_init_state` e che per questo è stato spostato a **lazy** (caricato al primo PTT, non al boot).
- Nei log però **vediamo whisper caricarsi al boot** ("loading model from ggml-base.bin" + "kv self/cross/pad" = `whisper_init_state` già in corso). Questo significa **una di due cose**:
  - (a) qualcuno chiama `ensureSttReady()` durante il boot — accidentalmente o tramite sequenza di Intent fittizi che scatta su startup;
  - (b) c'è una regressione nella lazy-init: `STTService.init()` viene invocato comunque (es. modifica recente, hot-reload watcher che reinjecta vecchio codice).
- Il crash del main fa **exit 0xC0000409 → SIGTERM al watcher** → l'app si chiude. In dogfood (build packaged) lo stesso crash è probabilmente la causa di alcuni "ogni tanto torna al mouse da solo": il main muore, il monitor del cursore non emette più nulla, ma l'overlay/tray esiste ancora con stato pre-crash; la HUD del renderer **non riceve più ack di MOVE_CURSOR** ma il toggle a MOUSE potrebbe essere semplicemente un sintomo della UI che mostra l'ultimo stato emesso prima del kill.
- **Probabilità che questo crash e il bug "torna al mouse" siano lo stesso bug:** media. Più probabilmente sono due bug correlati: (i) lazy-init violata che crasha il main, (ii) auto-detect mouse che flippa per cause §3.

**Verifica imediata:**
- Grep `stt.init` chiamato fuori da `ensureSttReady` (deve esistere SOLO dentro `ensureSttReady`).
- Grep di chiamate a `ensureSttReady` durante il boot (es. al primo `app.whenReady`, al primo IPC handler register, ecc.).
- Verifica che il watcher esbuild non stia ricaricando un `dist/main/index.js` vecchio con la non-lazy init.
- Esegui `node --trace-deprecation` ed esamina lo `util._extend` warning (probabilmente è dentro `node-gyp-build` o `smart-whisper` — non è la causa del crash, ma indica path nativo).

### 2.bis.2 — Lo screenshot dell'utente: il flip avviene quando il cursore è in **alto-destra (≈ 1340, 120)**

Lo screenshot mostra la HUD HandControl in primo piano con Task Manager aperto. Il pallino-cursore (cerchio cyan) è **sopra il pulsante "X" in alto-destra del Task Manager**, e il banner di stato in alto-destra del desktop riporta **"Mouse"** → il flip è già avvenuto. L'utente segnala che "succede spesso quando arriva in questa posizione".

**Implicazioni:**
- L'angolo in alto a destra è la zona di **clamp** del mapping landmark→pixel (riga 277-281 di OSController: `clamp(xNorm, 0, 1) * (w-1)`). Quando l'utente porta la mano vicino al bordo destro/superiore dell'inquadratura, il filtro One-Euro produce coordinate che **saturano** a (w-1, 0).
- Quando il cursore è già a (w-1, 0) e arriva un nuovo MOVE_CURSOR con coordinate ancora oltre il bordo (xNorm > 1, yNorm < 0), `clamp` riporta sempre lo stesso `xPx, yPx`. Quindi `mouse.setPosition(w-1, 0)` viene chiamato **ma il cursore è già lì** → la lettura successiva di `screen.getCursorScreenPoint()` ritorna lo stesso valore → delta=0 → niente flip apparente.
- **Però:** alle scale display ≠ 100% c'è un altro effetto. Se nut-js scrive in pixel fisici e Electron legge in DIP, sui bordi:
  - target fisico = (1919, 0), nut-js chiama `SetCursorPos(1919, 0)`;
  - Windows clampa al bordo della work-area DIP — su scala 125% la work area in pixel fisici è (0..1919, 0..1079) ma in DIP è (0..1535, 0..863); il puntatore viene snappato a un pixel DIP che NON corrisponde al target fisico richiesto;
  - `noteHandControlMove(1919, 0)` salva (1919, 0); `tick()` legge DIP (1535, 0); `delta = 1919-1535 = 384` → ben oltre 30 px → **flip MOUSE garantito** ad ogni tick mentre il cursore è ai bordi.
- Variante 2: lo **snap-to-edge** di Windows (Aero Snap / Show desktop hot corner / "Get tips, tricks, and suggestions"). In particolare il pulsante **"Mostra desktop"** in basso-destra fa muovere il cursore alla sua hitbox. Stesso meccanismo per "Action Center" hot corner.
- Variante 3: **il pulsante X di chiusura finestra ha un *snap-to-button*** se l'utente ha attivato accessibility "Snap mouse to default button". Lo snap muove il cursore di N px ⇒ flip a MOUSE.

**Causa primaria stimata (sopra il sospetto §3.A):** il bug è SCALA DISPLAY ≠ 100% combinata con **clamp ai bordi del rettangolo schermo**. Nei bordi, il mismatch DIP/fisico diventa massimo (centinaia di px). Lontano dai bordi, il mismatch è proporzionale ma il puntatore reale segue comunque il movimento richiesto, mascherando il problema fino a quando il movimento non si ferma.

**Verifica chiave:** chiedere all'utente la scala display. Se ≠ 100%, §3.A è confermato senza bisogno di altro logging.

## 3. Cause candidate (ordine di probabilità)

### 3.A (sospetto primario) — Mismatch coordinate space `nut-js` ↔ `electron.screen`

**Evidenza:**
- `OSController.getScreenSize` (src/main/os/OSController.ts:614-623) usa `screen.width()` / `screen.height()` di `@nut-tree-fork/nut-js`, NON di Electron.
- `OSController.moveCursor` (riga 274-293) calcola `xPx = xNorm * (w-1)` con `w` di nut-js, poi chiama `mouse.setPosition(new Point(xPx, yPx))`. Su Windows libnut/robotjs sotto cambia comportamento a seconda del DPI-awareness del processo.
- `cursorMonitor.noteHandControlMove(px, py)` riceve l'output di `os.getLastCursorPx()` → coordinate in spazio nut-js.
- `SystemCursorMonitor.tick` (src/main/cursor/SystemCursorMonitor.ts:241) legge `electron.screen.getCursorScreenPoint()` → restituisce DIP (Device-Independent Pixels) di Electron.
- Se la scala display di Windows è ≠ 100% (es. 125%, 150%, 175%), e nut-js opera in pixel fisici mentre Electron riporta DIP, **la baseline `lastSampledPos` non corrisponde alla lettura del tick successivo**, generando delta artificiali centinaia di px.

**Perché "ogni tanto" e non sempre:**
- Se la scala fosse il problema unico, il flip sarebbe costante. Probabilmente:
  - in alcuni momenti il refresh di `noteHandControlMove` (33 ms cadenza tipica) tiene viva la finestra `settleMs` e maschera il delta;
  - quando la mano esce dal frame o si ferma (no MOVE_CURSOR per > 50 ms), `lastHandMoveAt` invecchia e il prossimo tick lo cattura.

**Verifica:**
1. `Get-DisplayResolution`/`(Get-WmiObject Win32_DesktopMonitor).PixelsPerXLogicalInch` per leggere la scala corrente.
2. Aggiungere log temporaneo in `SystemCursorMonitor.tick` con `prev`, `cur`, `delta`, `effectiveThreshold`, `inSettle`, `inDebounce`, `currentSource`.
3. Aggiungere log in `OSController.moveCursor` con `xNorm/yNorm`, `screen.width()/height()` di nut-js, `xPx/yPx` risolti.
4. Confrontare `lastSampledPos` di `noteHandControlMove` con la prossima lettura `screen.getCursorScreenPoint()` — DEBUG su scala 100% vs 125%.

### 3.B — `settleMs (50 ms)` < `pollIntervalMs (100 ms)` → finestra di grazia troppo stretta

**Evidenza:**
- Default `settleMs = 50` (src/shared/settings-v2.ts), `pollIntervalMs = 100`.
- Tra due tick (≥ 100 ms) il settle (50 ms) è già scaduto da almeno 50 ms.
- Funziona solo perché `noteHandControlMove` aggiorna anche `lastSampledPos`: il prossimo tick vede delta ≈ 0 → niente trigger anche fuori settle.
- **Si rompe quando** la lettura `electron.screen.getCursorScreenPoint()` ritorna un valore lievemente diverso dalla `(xPx,yPx)` salvata (cause possibili: arrotondamento DIP/fisico, race con `mouse.setPosition` in coda nel kernel, multi-monitor con DPI per-display).

**Verifica:**
- Stesso log di 3.A: cercare casi in cui `inSettle === false`, `delta > 30` ma il sample arriva immediatamente dopo un MOVE_CURSOR riuscito (verificabile incrociando timestamp con log di OSController).

### 3.C — Periodi di silenzio di `MOVE_CURSOR` (mano fuori inquadratura, gesture non-CURSOR, OS notification che muove il puntatore)

**Evidenza:**
- IntentEmitter throttla `MOVE_CURSOR` a 33 ms ma emette **solo** in modalità CURSOR/DRAG e quando il dito è visibile.
- In background mode l'utente:
  - può scrivere a tastiera con entrambe le mani (nessuna mano in cam);
  - può gesticolare per altri scopi → MediaPipe vede mano ma classificatore non genera CURSOR;
  - può alzare la mano dal campo per pochi secondi.
- Durante il silenzio, `lastHandMoveAt` invecchia. Qualunque movimento del cursore di sistema sopra 30 px (notifica Windows che "snap"-pa, accessibility, brushing accidentale del mouse, KVM, screen-recorder che intercetta input) → trigger `mouse-detected`.

**Verifica:**
- Log timestamp del **gap** tra l'ultimo `noteHandControlMove` e il `'mouse-detected'` emesso.
- Se il gap è > 200-500 ms ricorrentemente prima del flip, è 3.C.

### 3.D — `DRAG_START` e `DRAG_END` non aggiornano `noteHandControlMove`

**Evidenza:**
- `FSMReducer.dispatch` (src/main/fsm/FSMReducer.ts:180-203) chiama `cursorMonitor.noteHandControlMove` SOLO nel case `MOVE_CURSOR`.
- `case 'DRAG_START'` (riga 219) e `case 'DRAG_END'` (riga 229) chiamano `os.dragStart`/`os.dragEnd` (che internamente fanno `moveCursor`) ma NON chiamano `noteHandControlMove`.
- Per la durata di un drag i MOVE_CURSOR continuano ad ancorare il monitor → ok.
- Ma il singolo evento DRAG_START/DRAG_END muove il cursore a una nuova posizione che non viene comunicata al monitor. Per ≤ 1 tick (100 ms) la baseline è stale.

**Mitigazione:**
- Aggiungere `cursorMonitor.noteHandControlMove(...)` nei case DRAG_START/DRAG_END dopo `os.dragStart`/`os.dragEnd` leggendo `os.getLastCursorPx()`.

### 3.E — Nessun reset del monitor quando si rientra DAL ghost overlay

**Evidenza:**
- `win.on('restore')` chiama `resetForReclaim('window-restore')` → forza HAND, extendSettle 2 s, ribaseling monitor.
- `win.on('focus')` idem (debounced 500 ms).
- **In background mode con HUD minimizzato e ghost aperto**, l'utente non scatena né restore né focus dell'HUD principale: la sessione continua minimizzata. Se il cursor monitor flippa a MOUSE durante quella fase, niente lo riporta a HAND fino a quando l'utente non:
  - esegue il doppio-pinch reclaim, OPPURE
  - clicca sull'HUD nella taskbar (focus event).
- Se l'utente sposta il mouse anche solo per spostare un focus ad altra app, e l'`autoDetect` flippa a MOUSE, il flip rimane sticky **per tutta la sessione di background** finché non si ripristina la HUD.

### 3.F — `screen.getCursorScreenPoint` race con `SetCursorPos` di nut-js

**Evidenza:**
- nut-js `mouse.setPosition` è async ma scrive via SendInput; il kernel può impiegare un frame per propagare. Se `tick()` scatta nel mezzo della propagazione, legge la posizione vecchia, calcola delta enorme.
- `noteHandControlMove` riempie `lastSampledPos` con il **target richiesto**, non con la lettura post-fact. Discrepanza temporanea ⇒ trigger.

## 4. Logging instrumentation proposta (temporanea, da rimuovere dopo diagnosi)

Aggiungere flag `HANDCONTROL_LOG_LEVEL=debug` (già documentato in CLAUDE.md) e:

1. **`SystemCursorMonitor.tick`** — log per ogni emit OPPURE per ogni soppressione vicina alla soglia:
   ```
   [monitor] delta=NN.N thr=NN src=HAND inSettle=true|false inDebounce=true|false
             prev=(x,y) cur=(x,y) sinceMove=NNNms sinceEmit=NNNms
   ```

2. **`OSController.moveCursor`** — log debug con scale info:
   ```
   [os.moveCursor] xNorm=0.NNN yNorm=0.NNN -> xPx=NNNN yPx=NNNN screen=(WxH nut-js)
   ```
   Aggiungere all'avvio una riga unica:
   ```
   [os] nut-js screen=(W,H) | electron primaryDisplay size=(W,H) scaleFactor=N.N
   ```

3. **`ControlStateService.setSource`** — già esiste l'evento `'change'`, aggiungere log nel listener AppShell:
   ```
   [control] HAND→MOUSE reason=auto-detect at=NNNms-from-boot fsm=CURSOR
   ```

4. **`AppShell` minimize/restore handler** — log dello stato (`backgroundMode`, ghost open):
   ```
   [lifecycle] minimize backgroundMode=true ghostOpen=true → enter_background
   ```

5. **`SystemCursorMonitor`** — log esplicito quando `lastSampledPos` viene aggiornato da `noteHandControlMove`, includendo se il sample successivo trova un delta > 5 px (sintomo di mismatch coords):
   ```
   [monitor] noteHandControlMove(NNN,NNN) — next tick delta=N.N
   ```

Tutti i log devono passare per `console.warn`/`console.info` con prefisso `[handcontrol-debug]` per essere filtrabili. **Mai** loggare contenuto trascritto, PCM, audio.

## 5. Acceptance Criteria della patch

Una volta identificata la causa fra 3.A–3.F:

| ID | Criterio | Misura |
|----|----------|--------|
| AC-1 | In background mode con tracking attivo, **0 flip spontanei** HAND→MOUSE in 30 minuti di test mentre la mano è in inquadratura. | log `mouse-detected` count = 0 |
| AC-2 | Su scala display 100%, 125%, 150% il flip avviene SOLO con un movimento intenzionale del mouse fisico > 30 px. | test manuale su 3 scale |
| AC-3 | Se l'utente bumpa il mouse e flippa a MOUSE, riprendere via doppio-pinch reclaim ripristina HAND in ≤ 1 tick (≤ 100 ms). | misurazione log |
| AC-4 | DRAG_START → primo tick subito dopo: nessun flip spurio. | nuovo unit test su FSMReducer + monitor |
| AC-5 | I test esistenti (513/513) restano verdi. | `npm test` |
| AC-6 | `tsc --noEmit` e `eslint` puliti. | CI |

## 6. Plan delle modifiche (in ordine di rischio crescente)

### Step 1 — instrumentation (no behavior change) — 30 min

Aggiungere i log temporanei della §4. Riprodurre il bug su sistema reale con scala display nota. **Output atteso:** un log file di una sessione di 5–10 min in cui il flip si verifica almeno una volta. Da quel log si determina quale fra 3.A–3.F è dominante.

### Step 2 — fix a basso rischio (sempre dovuti) — 1 h

Indipendentemente dalla causa principale, applicare:

a) **Anchor in DRAG_START / DRAG_END** (causa 3.D):
   - In `src/main/fsm/FSMReducer.ts` aggiungere dopo `os.dragStart` / `os.dragEnd`:
     ```ts
     if (this.cursorMonitor) {
       const px = this.os.getLastCursorPx();
       if (px) this.cursorMonitor.noteHandControlMove(px.x, px.y);
     }
     ```
   - Aggiungere unit test in `src/main/__tests__/FSMReducer-mouseControl.test.ts`.

b) **Allargare `settleMs` di default** da 50 → 150 ms (causa 3.B / 3.F):
   - In `src/shared/settings-v2.ts` `DEFAULT_SETTINGS_V2.mouseDetect.settleMs = 150`.
   - Migrazione: il valore viene letto dallo store; per utenti esistenti con `settleMs:50` aggiungere bump in `migrateSettings` (schemaVersion bump + branch che riporta a 150 SOLO se `settleMs === 50`, lasciando intatti override custom).
   - Aggiornare test in `src/main/__tests__/SystemCursorMonitor.test.ts`.

c) **Anchor anche su `cursor-moved` event in AppShell** (cintura + bretelle, causa 3.F):
   - Già rimosso in passato per evitare race con FSMReducer (vedi commento in AppShell.ts:632). Reintrodurlo MA lasciando FSMReducer come anchor primario: l'evento OS è solo un secondary refresh che va a `noteHandControlMove`. La race era duplica-write su `lastSampledPos`, mitigabile usando un campo `lastHandMoveAt` ma NON `lastSampledPos` quando l'evento viene dal `cursor-moved` throttlato. Variante più sicura: rimuovere il path osservatorio e accettare 3.F come tradeoff finché il log di Step 1 non lo conferma come causa primaria.
   - **Decisione:** non implementare 6.c finché Step 1 non conferma. Rischio regressione.

### Step 3 — fix per coordinate space (causa 3.A, solo se confermata) — 2 h

Se i log di Step 1 mostrano `noteHandControlMove(px,py)` seguito da `screen.getCursorScreenPoint()` con delta > 5 px e scala display ≠ 100%:

a) Far leggere a `OSController.getScreenSize` da Electron `screen.getPrimaryDisplay().workAreaSize` (DIP) invece di nut-js. Usare `nut-js` solo per la chiamata `mouse.setPosition`, che dovrà ricevere coordinate fisiche. Conversione: `physicalPx = dipPx * scaleFactor`.

b) In alternativa più semplice: dopo ogni `mouse.setPosition`, leggere la posizione effettiva con `electron.screen.getCursorScreenPoint()` e usare QUELLA come `lastCursorPx`, così `noteHandControlMove` viene allineato al sistema di coordinate del monitor.

c) Test manuale su 3 scale (100/125/150%).

### Step 4 — escape automatico dal flip in background mode (causa 3.E, miglioramento UX) — 1 h

Quando `backgroundMode === true` e si flippa a MOUSE da auto-detect, mostrare un toast persistente nel ghost overlay: "Controllo mouse rilevato — doppio-pinch per riprendere". Niente cambio comportamento, solo discoverability. Modifica in:
- `src/main/AppShell.ts` cursor monitor listener — aggiungere check `if (settings.backgroundMode && win.isMinimized()) bridge.emitToast(...)` o pushare al ghost.

### Step 5 — verifica end-to-end e cleanup — 30 min

a) Rimuovere i log di debug di Step 1.
b) `npm test` (atteso 513/513 + eventuali nuovi test aggiunti).
c) `npm run typecheck` e `npm run lint` puliti.
d) Smoke test manuale di 30 min in background mode su scala 125%.
e) Aggiornare `docs/memory/CHANGELOG.md` con la fix.

## 7. Risks & Mitigations

| Rischio | Probabilità | Impatto | Mitigazione |
|---------|-------------|---------|-------------|
| Allargare `settleMs` a 150 ms maschera detection legittima del mouse | Media | Bassa | Il debounce (200 ms) e la finestra threshold (5 px MOUSE / 30 px HAND) restano. 150 ms è un quinto della media reazione umana, non si sente. |
| Refactor coordinate space in OSController rompe i 190 test esistenti | Bassa | Alta | Step 3 isolato, solo se confermato. Test unitario nuovo BEFORE refactor. Mantenere il vecchio path dietro un feature flag temporaneo. |
| Anchor su DRAG_START introduce duplicato con il MOVE_CURSOR successivo | Bassa | Bassa | `noteHandControlMove` è idempotente (scrive `lastSampledPos`); chiamarla 2 volte di fila con stesso pixel è no-op. |
| Log temporanei finiscono in produzione | Media | Media | Gating su `process.env.HANDCONTROL_LOG_LEVEL === 'debug'` (già documentato). Cleanup in Step 5. |
| Bug è in nut-js / driver mouse Windows e non in HandControl | Bassa | Alta | Step 1 lo distingue: se il delta è zero alla baseline ma il tick lo legge maggiore, è OS/driver; rimedio = upgrade nut-js o switch a SendInput diretto via FFI. Fuori scope di questa fix. |

## 8. Verification Steps (post-merge)

1. **Riproduzione del bug pre-fix:** lasciare l'app in background mode per 10 min, mano dentro/fuori dall'inquadratura alternativamente, contare i flip spontanei. Atteso pre-fix: ≥ 1.
2. **Ripeti post-fix:** stessa procedura. Atteso: 0 flip spontanei.
3. **Sanity check su scala display:** ripetere su 100% / 125% / 150% (richiede logout/login per applicare la scala).
4. **Reclaim:** dopo flip volontario (bump del mouse), il doppio-pinch deve ripristinare HAND in ≤ 100 ms (1 tick + RPC).
5. **Pause/restore:** il path Pause-on-minimize (backgroundMode=false) deve restare invariato (un test esistente lo copre).
6. **Logs privacy audit:** confermare che nessun log aggiunto contiene transcript/audio/PCM (`grep -nE "transcript|pcm|audio" src/main/cursor/ src/main/os/`).

## 8.bis Step aggiuntivo — Crash STT al boot (priorità alta, indipendente)

Indagare in parallelo:

1. `git log --oneline -20 src/main/AppShell.ts src/main/stt/` per cercare commit recenti che possano aver violato la lazy-init.
2. `grep -rn "stt.init\|ensureSttReady" src/` per verificare che `init()` sia chiamata SOLO dentro `ensureSttReady`.
3. Lanciare `node --trace-deprecation` (via `electron --trace-deprecation`) per localizzare il `util._extend`.
4. Se la lazy-init è intatta ma vediamo i log di `whisper_init_state` al boot, c'è una **doppia istanza** di STTService o un autoload di smart-whisper a livello di modulo (top-level `require('smart-whisper')` con side effect).
5. Forzare `delete C:\Users\arman\HandControl\dist\` + `npm run build` pulito per eliminare cache esbuild stantia.
6. Se il crash persiste anche a `STTService` lazy: mettere `process.on('exit')` + `process.on('SIGTERM')` con stack trace per capire chi termina il main.

## 8.ter Conferme dall'utente (2026-05-05)

- **Risoluzione display:** 1920×1080
- **Scala Windows:** 100%
- **Conseguenza:** §3.A (mismatch coordinate space DIP/fisico) **escluso** come causa primaria. Lo screenshot in alto-destra deve quindi essere spiegato da:
  - §3.C — silenzio di MOVE_CURSOR (la mano fuori inquadratura/freeze sul bordo) + un bump del mouse fisico o uno snap di Windows;
  - §3.B — settleMs stretto (50 ms) che si chiude tra due tick;
  - §3.F — race tra `mouse.setPosition` e `screen.getCursorScreenPoint` ai bordi (clamp che fa restare il cursore fermo mentre `lastSampledPos` viene riscritto a coords saturate, ma con un tick fuori-settle un nano-shift di driver mouse hookato basta);
  - §3.E — una volta flippato a MOUSE in background, la sticky-ness lo fa percepire come "spontaneo".
- **Riconfigurazione priorità Step 2:**
  - 2.b (allargare `settleMs` 50→150) sale a fix obbligatoria (regola lo squilibrio settleMs<pollIntervalMs).
  - Step 3 (refactor coordinate space) **rinviato/cancellato** salvo nuove evidenze.

## 8.quater Risposta utente — Domanda 2 (2026-05-05)

L'utente conferma **due scenari distinti**, che indicano DUE bug separati:

### Bug 1 — Flip spurio HAND→MOUSE durante movimento attivo (caso A)
> "A volte succede mentre muovo la mano e mi appare il mouse a caso"

- La mano è in inquadratura E si sta muovendo → MOVE_CURSOR Intents stanno fluendo (33 ms cadence).
- Eppure il `SystemCursorMonitor` emette `mouse-detected` e flippa a MOUSE.
- **Implicazione:** §3.C (silenzio MOVE_CURSOR) NON è la causa di questo scenario. Le cause residue sono:
  - **§3.B** (settleMs 50 ms < pollIntervalMs 100 ms) — la settle window può essere scaduta tra un MOVE_CURSOR e il tick successivo se il throttle dell'IntentEmitter (33 ms) viene momentaneamente starveato (GC, MediaPipe inference picco, IPC backlog) e arriva un tick a t > t_lastMove + 50 ms.
  - **§3.F** (race `mouse.setPosition` ↔ `screen.getCursorScreenPoint`) — `lastSampledPos` viene settato al **target richiesto** in `noteHandControlMove`, ma il tick legge la posizione dopo `mouse.setPosition`. Se SendInput è stato accodato e il tick è veloce, c'è discrepanza > 30 px.
  - **Nuova causa §3.G — accumulo di MOVE_CURSOR Intents in coda IPC:** se la pipeline renderer→main è congestionata, il main può eseguire un batch di `mouse.setPosition` molto rapidamente. Tra l'ultimo `setPosition` e il prossimo tick il puntatore reale può essere cambiato di centinaia di px (è il drag della mano!) ma `lastSampledPos` punta al **target vecchio** dell'ultimo `noteHandControlMove` precedente quel batch — discrepanza enorme.
    - In realtà no: ogni `MOVE_CURSOR` chiama subito `noteHandControlMove` con il NUOVO target. Quindi ad ogni Intent, `lastSampledPos` è aggiornato. La race vera è solo a livello di tick.

### Bug 2 — La mano controlla cursore/click ANCHE durante MOUSE control (mancato gate)
> "A volte mi capita anche che sto usando il mouse o facendo altro e posso controllare o fare click con la mano sinistra anche se in realtà non faccio il doppio pinch"

**Questo è un bug di sicurezza/correttezza distinto, potenzialmente più grave.** Il gate del `FSMReducer.process` (riga 128-136) DOVREBBE filtrare:
```ts
if (this.controlState && this.controlState.getSource() === 'MOUSE') {
  if (intent.type === 'MOVE_CURSOR' || intent.type === 'DRAG_START' || intent.type === 'DRAG_END') {
    return { ok: false, reason: 'mouse_control_active' };
  }
}
```

Ma:
- **CLICK NON è nel gate** — gli Intent CLICK (left/right pinch) e SHORTCUT passano ANCHE in MOUSE mode "by design" (riga 122-123: "CLICK / SHORTCUT / DICTATE_* are unaffected: a pinch-to-click is an explicit user act and is allowed to fire even while the mouse is steering").
- L'utente però descrive **cursore mosso e click fatti dalla mano sinistra** — entrambi. Quindi:
  - I click sono **by design** (passano sempre). L'utente non lo sa o lo trova confondente — questo è UX, non bug funzionale.
  - Il controllo cursore con la mano (in MOUSE) NON dovrebbe passare. Qui c'è il vero bug.

**Possibili cause Bug 2:**
1. **`ControlSource` non è davvero MOUSE quando l'utente crede:** dopo un flip spurio a MOUSE l'utente non se ne accorge (mancanza di feedback chiaro), poi muove la mano, l'auto-detect successivo torna a HAND? **No** — auto-detect va solo HAND→MOUSE, mai inverso. Allora è il `resetForReclaim` su `win.on('focus')` (debounced 500 ms): se l'utente clicca su un'altra app per riprendere il mouse e poi torna nell'HUD dell'app sotto-tracking, qualunque focus event sull'HUD scatena `controlState.setSource('HAND', 'window-focus')` **senza** che l'utente abbia fatto il reclaim gesture.
2. **`win.on('focus')` triggera anche su Alt+Tab silenzioso:** ogni volta che l'HUD prende il focus (anche brevemente), il reset forza HAND. L'utente sta usando il mouse, fa Alt+Tab per controllare HandControl ⇒ HAND ripristinato senza reclaim.
3. **Intent CLICK con landmark a (0.5, 0.5) prima di un MOVE_CURSOR:** un CLICK arriva, FSMReducer lo accetta sempre, ma `os.click` usa `lastCursorPx` come posizione. Se l'utente vede un click "dove c'è la mano" mentre era in MOUSE, è perché l'ultimo `lastCursorPx` registrato era quello del precedente periodo HAND. Cosmetico.
4. **Il `BindingDispatcher` lato renderer dispatcha azioni custom via `action:execute` RPC che NON passano per il FSMReducer gate.** Le azioni `click`/`shortcut`/`type_text` di una BindingProfile vanno in `ActionExecutor.execute` direttamente — bypass completo del gate MOUSE. Se l'utente ha mappato un gesto della mano sinistra a "click", quel binding fa click anche con MOUSE source attivo. **Sospetto forte.**

**Verifica Bug 2:**
- `grep -n "ActionExecutor\|action:execute" src/main/AppShell.ts src/main/actions/`
- Verificare se `ActionExecutor.execute` consulta `controlState.getSource()` prima di emettere il side effect (mi aspetto **no** dalla lettura precedente).
- Se così è, il gate non vale per le azioni custom — è una falla del design.

### Conferma in-codice (2026-05-05)

- `grep` su `src/main/actions/ActionExecutor.ts` per `controlState|ControlSource|getSource` → **0 match**.
- `ActionExecutor.execute` NON consulta `controlState`. Tutte le azioni binding (click, shortcut, type_text, launch_app, open_url, macro, system, pause_toggle, ptt) sono eseguite SENZA gate MOUSE.
- `FSMReducer.process` (riga 121-136) ha il gate ma applicato SOLO a MOVE_CURSOR / DRAG_START / DRAG_END. CLICK / SHORTCUT / DICTATE_* sono bypassati "by design" (commento riga 122-124).
- **Conseguenza concreta:** se l'utente ha mappato un gesto a "click" o "type_text" via binding, quel gesto fa effetto **anche durante MOUSE control**. Inoltre anche CLICK/SHORTCUT nativi (mappati hardcoded all'IntentEmitter) passano in MOUSE — questo è il caso che l'utente descrive ("posso fare click con la mano sinistra anche se non faccio il doppio pinch").

### Decisione di design — Policy A (hard gate completo) — utente 2026-05-05

> "In MOUSE control, NESSUN gesto della mano produce side effect. L'unico gesto attivo è il doppio-pinch reclaim."

Conseguenze sul codice:

#### A.1 — Estendere il gate del FSMReducer a TUTTI gli Intent eccetto reclaim e PANIC

In `src/main/fsm/FSMReducer.ts` la branch `if (controlState.getSource() === 'MOUSE')` deve filtrare:
- MOVE_CURSOR, DRAG_START, DRAG_END  → già filtrati oggi
- **CLICK** → aggiungere
- **SHORTCUT** → aggiungere
- **DICTATE_START / DICTATE_AUDIO_CHUNK / DICTATE_STOP** → aggiungere
- **PAUSE_TOGGLE** → aggiungere (in MOUSE non si pausa con la mano; usa Esc o tray)
- **PANIC_EXIT** → NON filtrare (Esc deve sempre uscire)

Tutti questi ritornano `{ ok: false, reason: 'mouse_control_active' }`. Il commento riga 122-127 va riscritto.

Il "double-pinch reclaim" non passa per il FSMReducer: va via `SET_CONTROL_SOURCE` RPC dal renderer (DoublePinchReclaimDetector). Quindi NON va aggiunto al gate.

Aggiornare `src/main/__tests__/FSMReducer-mouseControl.test.ts` aggiungendo casi per CLICK / SHORTCUT / DICTATE_START / PAUSE_TOGGLE in MOUSE → tutti devono restituire `mouse_control_active`.

#### A.2 — Gate `ControlSource` su `ActionExecutor` (chiude il bypass dei binding custom)

In `src/main/actions/ActionExecutor.ts`:
- Aggiungere `controlState: ControlStateService` alle dependencies del costruttore.
- All'inizio di `execute(action)`:
  ```ts
  if (this.controlState.getSource() === 'MOUSE') {
    return { ok: false, error: 'mouse_control_active' };
  }
  ```
- Iniettare `controlState` da `AppShell.ts` (riga 297-310) nel `new ActionExecutor({...})`.
- Aggiungere unit test in `ActionExecutor.test.ts`: per ogni kind, in MOUSE → `{ok: false, error: 'mouse_control_active'}` e nessuna chiamata a `os.click`/`os.typeText`/`spawn`/ecc.

#### A.3 — Gate anche su `BindingDispatcher` lato renderer (cintura+bretelle)

Il dispatcher è il primo punto in cui il renderer decide di chiamare `action:execute`. Far conoscere al renderer il `ControlSource` corrente — è già esposto via `IPC_EVENT_CHANNELS.CONTROL_SOURCE_CHANGED` (riga 660-666 di AppShell). Il renderer può saltare l'invocazione RPC quando in MOUSE, evitando il roundtrip IPC. Defense-in-depth: il main filtra comunque in A.2.

In `src/renderer/bindings/BindingDispatcher.ts`:
- Aggiungere uno stato `currentSource: ControlSource = 'HAND'`.
- Subscribe a `CONTROL_SOURCE_CHANGED` in `AppRoot.ts` e propagare via `dispatcher.setControlSource(...)`.
- In `dispatcher.process(...)` skip early se `currentSource === 'MOUSE'` SALVO che il gesto sia il reclaim (gestito da IntentEmitter, non dispatcher — quindi semplice skip totale).

#### A.4 — Restringere `win.on('focus')` reset (causa correlata Bug 2.b)

Il reset attuale forza HAND ad ogni focus dell'HUD, senza che l'utente abbia fatto il reclaim gesture (DEC-016 / Blocco 5 violato). Modifica come da §2.6:
```ts
const resetMonitorBaseline = (reason: string): void => {
  if (cursorMonitor.isRunning()) { cursorMonitor.stop(); cursorMonitor.start(); }
  cursorMonitor.extendSettleOnce(2000);
  if (reason === 'window-restore') {
    controlState.setSource('HAND', reason);  // solo su restore
  }
  // su 'window-focus' niente flip — SOLO baseline refresh
};
```

#### A.5 — Feedback all'utente quando un gesto viene bloccato dal gate

Per non lasciare l'utente confuso ("perché il pinch non clicca?"), emettere un toast UNA VOLTA per sessione MOUSE quando il primo Intent viene bloccato:
- `FSMReducer` mantiene un flag `mouseGateToastShownInThisSession`, resettato al flip HAND→MOUSE.
- Al primo Intent che ritorna `mouse_control_active`, emit toast "Mouse attivo — fai doppio-pinch su entrambe le mani per riprendere".

### Riconfigurazione delle priorità

| Bug | Sintomo | Severità | Nuovo step |
|-----|---------|----------|-----------|
| 1 | flip spurio HAND→MOUSE durante movimento | Alta | Step 2.b (allargare settleMs) + Step 1 instrumentation |
| 2 | mano controlla quando dovrebbe essere MOUSE | Alta-Critica | **NUOVO Step 2.5**: gate ControlSource su ActionExecutor + `win.on('focus')` reset più conservativo |
| 3 | crash STT al boot (3221226505) | Alta (boot rotto) | Step 8.bis (parallelo) |

### Nuovo Step 2.5 — Gate `ControlSource` su ActionExecutor (BUG 2)

In `src/main/actions/ActionExecutor.ts.execute`, all'inizio del metodo:
```ts
if (this.controlState?.getSource() === 'MOUSE') {
  return { ok: false, error: 'mouse_control_active' };
}
```

E in `AppShell.ts` ipcMain.handle `EXECUTE_ACTION` (riga 317), iniettare `controlState` nel costruttore di `ActionExecutor`. Aggiungere unit test `ActionExecutor.test.ts` per la branch.

Caveat: alcune azioni (es. `pause_toggle`, `system` volume) potrebbero essere desiderabili anche in MOUSE. Decidere quali. Conservativo: blocca tutte le azioni che muovono cursore/scrivono testo/mandano click; lascia passare `pause_toggle` (uscita d'emergenza), `system` (volume), e `ptt` (dictation è già gestita altrove).

### Nuovo Step 2.6 — Restringere `win.on('focus')` reset (BUG 2)

Attualmente ogni focus dell'HUD ripristina HAND senza che l'utente faccia il reclaim. Comportamento attuale documentato in AppShell.ts:877-887.

Opzioni:
- (a) Rimuovere completamente il reset su focus, lasciarlo solo su `restore`.
- (b) Mantenere il reset su focus SOLO se la finestra è stata appena restaurata (entro 1 s da un `restore`).
- (c) Reset solo se `controlState.getSource() === 'HAND'` (in pratica: aggiorna baseline ma non flippa).

Raccomandato: **(c)** — il reset re-baselina il monitor ma NON forza HAND. La transizione MOUSE→HAND deve essere SOLO via doppio-pinch reclaim (DEC-016 / Blocco 5). Il reset attuale viola l'invariante "reclaim è esplicito".

Modifica `resetForReclaim`:
```ts
const resetMonitorBaseline = (reason: string): void => {
  if (cursorMonitor.isRunning()) {
    cursorMonitor.stop();
    cursorMonitor.start();
  }
  cursorMonitor.extendSettleOnce(2000);
  // NON forzare HAND su focus — solo su restore.
  if (reason === 'window-restore') {
    controlState.setSource('HAND', reason);
  }
};
```

Test esistenti su `AppShell-background.test.ts` da rivedere per allinearsi.

## 8.quinquies — Conferma utente Bug 1 (2026-05-05)

> "Avviene spesso quando è ai bordi delle finestre, non schermo intero."

**Questo esclude:**
- §3.A (mismatch DIP/fisico) — già escluso da scala 100%.
- §3.F (clamp ai bordi schermo) — i bordi finestra non saturano `xNorm * (w-1)`. Le coords sono al centro dello schermo.
- §3.C (silenzio MOVE_CURSOR) — utente conferma movimento attivo.

**Cause residue plausibili:**

### §3.H (NUOVO) — Snap-to-window-edge / pointer ballistics di Windows ai bordi finestra

Windows ha diverse feature OS che fanno **snap il cursore** quando si avvicina a un bordo finestra:
- **Aero Snap** — quando trascini una finestra al bordo schermo, ma il cursore può subire micro-snap quando ci passa sopra in resize-mode.
- **Sticky window edges / window auto-hover** — alcune utility di terze parti (DisplayFusion, AltDrag, fancy-mouse) intercettano e modificano la posizione del cursore vicino ai bordi delle finestre.
- **Resize cursor change zones** — quando il cursore entra nella regione 4-8 px ai bordi di una finestra ridimensionabile, Windows cambia l'icona del cursore. Il cambio cursore in sé non muove il puntatore, ma alcuni driver mouse/applicazioni reagiscono (es. mouse gaming con "smart sensitivity" che modifica la velocità in base alla zona).
- **DWM hit-testing** sui chrome di finestre custom (Electron, WPF, app moderne UWP/WinUI) può triggerare side-effects su WM_NCHITTEST che, in caso di hook globali, riportano la posizione cursore con piccoli aggiustamenti.

In tutti questi casi: **il puntatore reale fa un piccolo salto** non causato da HandControl. `screen.getCursorScreenPoint()` legge la nuova posizione, `lastSampledPos` punta al target del precedente `noteHandControlMove` — delta > 30 px → flip MOUSE.

### §3.I (NUOVO) — Hover-snap di applicazioni custom

Alcune app (Edge, Office) implementano "snap to default button" o "tooltip cursor magnetism". Quando il cursore si avvicina al bordo di un dialog o di un control, l'app può chiamare `SetCursorPos` per snappare al pulsante default. Se l'utente ha l'opzione **"Sposta automaticamente il puntatore sul pulsante predefinito in una finestra di dialogo"** attiva (Pannello di controllo → Mouse → Opzioni puntatore → "Snap to"), Windows stesso fa SetCursorPos quando appare un dialog.

Lo screenshot dell'utente mostra **il cursore sopra il pulsante X di chiusura del Task Manager** — è esattamente il pattern di snap-to-button.

### §3.J (NUOVO) — One-Euro filter overshoot vicino ai bordi finestra dovuto al rilevamento

Quando l'utente avvicina la mano a un bordo per cliccare un pulsante:
1. Velocità mano cala (sta puntando un target).
2. One-Euro filter con `beta=0.007` riduce il damping → `mincutoff` domina → smoothing molto aggressivo.
3. Il cursore arriva "tardi" sul target. L'utente continua a muovere la mano oltre.
4. Il filtro produce un piccolo overshoot/correzione.
5. Tra due `mouse.setPosition` consecutive (33 ms throttle) la posizione "vera" del cursore può differire di 30+ px DALLA posizione che il monitor si aspetta.

**Ma:** `noteHandControlMove` aggiorna `lastSampledPos` ad OGNI `MOVE_CURSOR`, anche se piccolo. Quindi `lastSampledPos` segue l'ultima richiesta. La discrepanza vera nasce SE il tick (100 ms) cade tra un Intent e quello successivo, in un istante in cui Windows ha snap-modificato il cursore. **Plausibile combinazione di §3.H + §3.B.**

### §3.K (NUOVO) — Latenza sleep di SetCursorPos quando il cursore attraversa un confine NCHITTEST

`mouse.setPosition` in nut-js → SetCursorPos di Windows. Quando SetCursorPos chiama mosse cursor su un altro chrome di finestra, Windows invia WM_NCHITTEST/WM_MOUSEMOVE a entrambe le finestre. In caso di app pesante (browser con DevTools, IDE, Task Manager) la coda messaggi può ritardare. Il cursore **logico** è già posizionato ma l'**effetto visivo / readback** può arrivare con qualche ms di delay. `screen.getCursorScreenPoint` rilegge dal kernel — dovrebbe essere immediato. Bassa probabilità.

### Causa primaria stimata

**Combinazione §3.H + §3.B.** Vicino ai bordi finestra, software OS o di terze parti micro-aggiusta il cursore di alcuni px. Con settleMs=50ms < pollIntervalMs=100ms, c'è una finestra di 50ms in cui qualunque shift OS è interpretato come "user moved the mouse". Soglia HAND=30px è abbastanza alta da filtrare jitter normale, ma uno snap di 30+ px ai bordi finestra (es. snap-to-button) la supera.

**Verifica:**
1. Controllare se `Snap to default button` è attivo: PowerShell `Get-ItemProperty 'HKCU:\Control Panel\Mouse' -Name 'SnapToDefaultButton'`. Se `1` → causa probabilissima.
2. Controllare utility installate che modificano il cursore: `Get-Process | Where-Object {$_.Name -match 'fusion|altdrag|fancyzones|powertoys|displayfusion|nahimic|logitech|razer|corsair'}`.
3. Disabilitare temporaneamente PowerToys (FancyZones / Mouse Utilities) e ripetere.
4. Test mirato: portare il cursore vicino al bordo di una finestra e tenerlo lì con la mano FERMA. Se flippa anche senza movimento → è snap OS, non bug HandControl. Se non flippa → il movimento contestuale è il trigger.

### Implicazioni sulla fix

§3.B (allargare settleMs) è ancora la fix corretta. Allargandolo a 150–200 ms si copre 1-2 tick interi: anche se il cursore subisce uno snap OS, il prossimo `MOVE_CURSOR` dell'utente lo riallinea entro 33 ms, dentro la finestra settle.

In più: introdurre una **soglia più alta vicino ai bordi finestra** non è praticabile (il main process non sa quali sono i bordi finestra senza chiamare API Win32 enum windows ad ogni tick — costoso). Meglio:

#### Nuova mitigazione §3.B+ — settleMs = 150 ms + soglia HAND = 50 px

Aumentare `handModeThresholdPx` da 30 a 50:
- Snap-to-button di Windows tipicamente sposta il cursore di 20-100 px (dipende dalla distanza dal pulsante default).
- 50 px filtra gli snap < 50px (i più comuni).
- Snap > 50px (raro, di solito è movimento mouse fisico vero) ancora flippa correttamente.
- Per disambiguare l'utente: aggiungere il toast §A.5 "Mouse attivo — fai doppio-pinch per riprendere".

## 8.sexies — Conferma utente Bug 1, parte II (2026-05-05)

- **`SnapToDefaultButton = 0`** — la feature di Windows non è attiva. Esclusa §3.I (snap-to-button OS).
- **Software di terze parti che modificano il cursore:** confermati presenti in numero non specificato (PowerToys / FancyZones / software mouse OEM / utility varie). L'utente NON vuole disabilitarli.
- **Requisito imposto dall'utente:** "deve funzionare a prescindere, senza conflitti".

### Implicazione progettuale

Non possiamo basare la fix su "chiedere all'utente di disabilitare X". Il `SystemCursorMonitor` deve essere progettato per **distinguere un movimento mouse fisico da un'intercettazione software/snap di terze parti**.

### Strategia robusta — riformulazione del modello di detection

Il design attuale dice "se il cursore si è mosso > 30 px senza che ci sia stato un MOVE_CURSOR di HandControl negli ultimi 50 ms, è il mouse fisico". Questa euristica è **distruttivamente fragile** perché:

a. Non distingue un movimento "sostenuto e progressivo" (mouse umano) da uno "scatto isolato" (snap software, hover-magnet, FancyZones move-when-snapping, OEM "smart precision" che ricalibra il cursore).

b. Una singola osservazione di "delta > 30 px in un tick" decide tutto. Una sola false positive → flip MOUSE sticky per tutta la sessione.

#### Nuova logica `SystemCursorMonitor` — Detection a CONFERMA MULTI-TICK

Sostituire la logica "1 tick > soglia → flip" con "**N tick consecutivi sopra soglia → flip**":

```
ogni 100 ms:
  cur = screen.getCursorScreenPoint()
  delta = |cur - lastSampledPos|

  if delta > thresholdPx AND fuori settle/debounce:
    suspicionStreak++
    suspiciousLastDelta = delta
  else:
    suspicionStreak = 0

  if suspicionStreak >= REQUIRED_STREAK:
    emit('mouse-detected')
    suspicionStreak = 0

  lastSampledPos = cur
```

Con `REQUIRED_STREAK = 3` (300 ms di movimento sostenuto):
- **Mouse umano:** muove il cursore per ≥ 300 ms continuativi → 3+ tick di delta > 30 px → flip corretto.
- **Snap di FancyZones/OEM:** singolo evento istantaneo → 1 tick di delta > 30, poi cursore fermo → streak resettata al tick successivo → nessun flip.
- **Brushing accidentale:** 1-2 tick di delta lieve → streak < 3 → nessun flip.
- **HandControl che muove il cursore:** ogni MOVE_CURSOR aggiorna `lastSampledPos` → delta = 0 → streak resettata.

Costo: latenza di flip MOUSE aumentata da ~100 ms a ~300 ms. Trade-off accettabile per eliminare false positives.

#### Soglia adattiva HAND/MOUSE rinforzata

In aggiunta a streak:
- **handThreshold = 50 px** (oggi 30) — su uno schermo 1920×1080, un movimento di 50 px è chiaramente intenzionale.
- **mouseThreshold = 5 px** invariato (per consentire ritorno a movimento fine quando già in MOUSE).

#### Settle window allargata

`settleMs: 50 → 200 ms` per coprire 2 tick interi. Combinato con streak di 3, anche se HandControl smette momentaneamente di emettere MOVE_CURSOR per un tick, il monitor resta paziente.

#### Mantieni soglia "movimento sostenuto" per somma

Pattern alternativo (cumulativo): tracciare la **somma di delta degli ultimi N tick** e flippare solo se la somma supera una soglia "lifetime" (es. 100 px in 300 ms). Questo cattura il pattern "umano sposta il mouse per fare una cosa" meglio di una soglia istantanea. Più complesso di STREAK ma più robusto. Implementazione futura se STREAK non basta.

#### Riassunto delle modifiche §3.B+ rinforzato

In `src/main/cursor/SystemCursorMonitor.ts`:
1. Aggiungere campo `suspicionStreak: number = 0`.
2. Aggiungere costante `REQUIRED_STREAK = 3`.
3. Riscrivere la branch `if (delta > effectiveThreshold)` in `tick()` per accumulare streak invece di flippare immediatamente.
4. Cambiare default `settleMs` 50 → 200 in `src/shared/settings-v2.ts`.
5. Cambiare default `handModeThresholdPx` 30 → 50.
6. Esposta come setting tunabile in F2 → Mouse Detect (i 3 default + la streak).
7. Migrazione `migrateSettings` per utenti esistenti — bump `schemaVersion` e portare `settleMs:50 → 200`, `handModeThresholdPx:30 → 50` SE il valore corrente è quello del default vecchio.

#### Test

In `src/main/__tests__/SystemCursorMonitor.test.ts`:
- Test "snap singolo non triggera": tick con delta=100, poi 5 tick con delta=0 → no `'mouse-detected'`.
- Test "movimento sostenuto triggera": 3 tick consecutivi con delta=40 → 1 `'mouse-detected'`.
- Test "streak interrotto da MOVE_CURSOR HandControl": 2 tick delta=40, poi noteHandControlMove(...), poi tick delta=0 → streak reset, no flip.
- Test "settleMs 200 maschera il salto post-MOVE_CURSOR": noteHandControlMove(0,0), poi tick a t+100 con cursore a (50,50) → no flip (in settle).

## 9. Domande aperte da porre all'utente prima di partire

1. Quale **scala display** è impostata su Windows (100/125/150%)?
   - Settings → System → Display → "Scale" — riportare il valore.
2. **Mouse fisico**: marca/modello e DPI? Mouse gaming ad alto DPI saltano facilmente sopra 30 px con un brushing minimo.
3. Quando il flip avviene "da solo", **la mano è in inquadratura** o no?
4. Hai installato **utility di tweak mouse** (X-Mouse Button Control, KVM, screen recorder, software OEM tipo Logitech G HUB)?
5. Sul sistema gira un **secondo monitor** o un display virtuale (DisplayLink, Spacedesk)? La PRD dice "single primary monitor" ma vale la pena confermare.
6. Riesci a riprodurre il bug **senza** background mode (HUD aperta in primo piano)?

Risposte a queste 6 domande riducono lo spazio di indagine in §3 da 6 cause a 1-2 prima ancora di scrivere log.
