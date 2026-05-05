# Bug #3 — Crash main process durante la dettatura (`STATUS_STACK_BUFFER_OVERRUN`)

**Data apertura:** 2026-05-05
**Stato:** **In test (Round 8 — UtilityProcess refactor applicato) · 2026-05-05** — smart-whisper isolato in un processo OS separato via `Electron.utilityProcess.fork()`. Crash native non possono più killare il main. `dictationEnabled = true` di default. Da verificare con dogfood: 5-10 dettature consecutive.
**Versione:** v0.2.0
**Severità:** Alta (rompe completamente la dettatura)
**Componenti:** `src/main/stt/STTService.ts`, native binding `smart-whisper`, modello whisper.cpp `ggml-base.bin`

## Step già applicati (2026-05-05)

1. **`@electron/rebuild` aggiunto** come devDependency, con script `npm run rebuild-native`.
2. **`smart-whisper` ricompilato contro Electron 30** (`npx electron-rebuild -f -w smart-whisper` → "Rebuild Complete"). **Verificato in dogfood:** il rebuild da solo NON risolve. Crash riproducibile a `whisper_init_state` con audio breve (700 ms / 11200 samples). Conferma: la causa NON è ABI mismatch, è uno stack overrun reale dentro whisper.cpp.
3. **Instrumentazione log** (`[bug03-stt]` + `[bug03-process]` + `[bug03-worker]`):
   - `start()` logga il modello in uso e il `modelReady`.
   - `stop()` logga in apertura `samples`, `float32Bytes`, `memRSS`. In chiusura `segments` count + `elapsedMs`. Nessun transcript / PCM / audio loggato.
   - `process.on('exit'|'SIGTERM'|'SIGINT')` lasciano breadcrumb prima della terminazione.
4. **Verifica opzioni transcribe**: pulite — niente `dtw` né `word_timestamps`. La causa §3.E del piano è esclusa.
5. **Step 4 implementato — Worker thread con stack 16 MB:**
   - `src/main/stt/whisper-worker.ts` — Worker dedicato che possiede l'handle smart-whisper. Riceve `init` / `transcribe` / `shutdown` via `parentPort`. Risponde con `ready` / `result` / `init-error` / `transcribe-error`. Privacy invariants intatti: il transcript esiste solo nel worker e viene posted ai segmenti `.text` (niente token IDs, niente PCM).
   - `STTService.ts` — refactor: NON importa più `smart-whisper`. `init()` calcola SHA-256, poi spawna il Worker con `resourceLimits: { stackSizeMb: 16 }`. `stop()` invia il Float32 transferred (zero-copy) e attende `result`. `worker.on('exit')` con codice ≠ 0 → fail con `transcribe_failed` + null della reference (la prossima dettatura respawna un worker fresco).
   - `esbuild.main.mjs` — secondo entry point per il worker (`dist/main/whisper-worker.js`).
   - `WHISPER_MODEL_HASHES` mantiene la verifica SHA-256 nel main process (prima di passare il path al worker).
   - **`.eslintrc.cjs`** — `whisper-worker.ts` aggiunto alla whitelist `smart-whisper` (firewall lint preservato).
6. **Test:** 720/720 verdi. Nuovo test `BUG-03: worker crash mid-transcribe does NOT throw — main survives with transcribe_failed` simula `exit code 3221226505` durante una transcribe e verifica che STTService risponda con `transcribe_failed` invece di lasciar morire il processo.
7. **Build:** `npm run build:main` produce sia `dist/main/index.js` che `dist/main/whisper-worker.js`. asarUnpack già copre `dist/main/**` per il packaging.

## Conseguenza per l'utente

Anche se il crash native dentro `whisper_init_state` / `whisper_full` rimane (lato whisper.cpp non possiamo fixarlo senza patchare la libreria), **il main process Electron sopravvive**. L'utente vede:
- nessuna chiusura dell'app;
- toast "Errore vocale, riprova" (via il flusso `cb.onResult({success:false, error:'transcribe_failed'})`);
- la prossima dettatura ri-spawna un worker fresco e ritenta da capo.

In pratica, il bug "rompe la dettatura saltuariamente" → diventa "qualche dettatura fallisce con errore visibile, ma l'app non muore mai". L'utente può continuare ad usare HandControl per cursore / click / shortcut anche dopo un crash worker.

## Da fare se ANCHE il worker continua a crashare ad ogni dettatura

Step ulteriori (in ordine di costo):
- Provare modello `tiny` (download tramite `npm run fetch-whisper -- tiny`, hash pinning, switch in settings).
- Patch upstream o vendor di smart-whisper / whisper.cpp con `/STACK:8388608` linker flag.
- Re-spawn automatico di N tentativi (oggi è singolo: dopo crash, l'utente deve fare un altro PTT per ri-armare).

## Round 6 — feedback dogfood (2026-05-05)

Verificato: il rebuild contro Electron 30 + il refactor a Worker thread NON hanno risolto il crash. Il main process continua a morire con `STATUS_STACK_BUFFER_OVERRUN` durante `whisper_init_state`. Ulteriori fix tentati:

1. **Path del worker**: `process.resourcesPath` punta erroneamente a `node_modules/electron/dist/resources/` in dev. Sostituito con `app.isPackaged`. Pre-flight check di `fsSync.existsSync(workerPath)` aggiunto.
2. **`PTT_GESTURE: 250 → 600 ms`** per filtrare i falsi positivi di `fist`.
3. **`pttSafety.maxHoldMs: 30000 → 10000 ms`** per rilasciare l'utente dopo 10 sec invece di 30.
4. **Esc context-aware**: in DICTATING fa solo `forceIdle` (toast "Dettatura interrotta"), NON quit dell'app.
5. **`forceIdle()` sul reclaim MOUSE→HAND** in `controlState.on('change')`: se eri in DICTATING quando il flip a MOUSE è scattato, dopo il reclaim torni a IDLE (cursore funziona, niente più "stuck DICTATING").
6. **`forceIdle()` quando l'init STT fallisce**: se `ensureSttReady` rejected, il FSM esce immediatamente da DICTATING invece di restare bloccato per 10 sec di safety timer.
7. **`ensureSttReady` retry-friendly**: cache cancellata su failure; il prossimo PTT riprova.

**Esito:** la dettatura entra correttamente, ma il main muore comunque al `whisper_init_state` perché un Node Worker thread è un THREAD, non un processo separato — un `STATUS_STACK_BUFFER_OVERRUN` in qualunque thread del processo Node uccide tutto il processo. Lo stack di 16 MB del worker non è abbastanza per impedire il `__fastfail` interno di whisper.cpp (che dipende dal contenuto audio, non dalla dimensione dello stack del thread che lo invoca).

## Round 7 — feature OFF di default (2026-05-05)

Decisione pragmatica: la dettatura è troppo instabile lato libreria nativa. Aggiunto **master switch `dictationEnabled` (default false)** in `SettingsV2`. Conseguenze:
- Gesto fist non innesca DICTATE_START se la feature è off (toast informativo "Dettatura disattivata — attiva da Impostazioni").
- L'app non può più crashare per un PTT involontario.
- L'utente può riattivare quando vuole (F2 → Vocale, da implementare nella UI Settings — al momento si può flippare manualmente nel JSON `~/.config/handcontrol/config.json` → `dictationEnabled: true`).

### Per riattivare la dettatura in modo stabile in futuro

Servirà uno dei seguenti refactor (in ordine di preferenza):
1. **Spostare smart-whisper in `Electron.UtilityProcess`** (Electron 22+) — è un processo OS separato, isolation totale, `STATUS_STACK_BUFFER_OVERRUN` non tocca il main.
2. **Spostare smart-whisper in `child_process.fork(workerPath)`** — Node child process, stesso isolation. Comunicazione via IPC.
3. **Ricompilare smart-whisper con `/STACK:8388608` linker flag** (Windows MSVC) — aumenta lo stack di TUTTI i thread del modulo native, potenzialmente sufficiente. Non isola crash.
4. **Switch al modello `tiny`** — meno layer, meno stack pressure. Potrebbe non bastare.

Tracciato in `docs/debug/BUG-03-stt-stack-overrun.md` come "round 7+ futuro".

---


## 1. Sintomo

> "Continua ad avvenire quando provo a usare whisper per dettare, dopo qualche secondo di dettatura crasha tutto." — utente, 2026-05-05

L'utente esegue il gesto **pugno sinistro chiuso > 250 ms** (push-to-talk) per avviare la dettatura. Parla per qualche secondo. Al rilascio del pugno, il main process Electron termina con `exit code 3221226505` (= `0xC0000409 = STATUS_STACK_BUFFER_OVERRUN`).

Log osservato (estratto):
```
[electron] whisper_init_from_file_with_params_no_state: loading model from
           'C:\Users\arman\HandControl\whisper-models\ggml-base.bin'
[electron] whisper_init_with_params_no_state: use gpu    = 0
[electron] ...
[electron] whisper_init_state: kv self size  =   18.87 MB
[electron] whisper_init_state: kv cross size =   18.87 MB
[electron] whisper_init_state: kv pad  size  =    3.15 MB
[electron] wait-on tcp:5173 dist/main/index.js && cross-env ... electron dist/main/index.js
            exited with code 3221226505
--> Sending SIGTERM to other processes..
```

## 2. Diagnosi

### 2.1 Timing del crash

`src/main/stt/STTService.ts`:
- `pushChunk(pcm)` (riga 210) accumula gli Int16 PCM in buffer in-memory. Niente chiamata native pesante. Non è qui.
- `stop()` (riga 240+) concatena buffer → Float32 e chiama `this.whisper.transcribe(float, {...})` (riga 286). **Questo** invoca `whisper_full` di whisper.cpp via smart-whisper binding → qui scatta lo stack overrun.

L'utente percepisce "qualche secondo di dettatura": è il tempo che impiega `whisper.transcribe` su CPU per un audio di pochi secondi (modello `base`, 16 kHz mono). Durante quella latenza il main process muore.

### 2.2 Significato di 0xC0000409

`STATUS_STACK_BUFFER_OVERRUN` è il codice che Windows assegna quando una funzione protetta da `/GS` (Stack-Buffer-Overrun Detection) rileva corruzione del cookie di stack OPPURE quando `__fastfail` è chiamato esplicitamente. Cause tipiche in ambito native:
- **Buffer overflow su array stack-allocated.** whisper.cpp ha buffer locali di tipo `float[N]` con N derivato da `n_audio_state * n_audio_layer`. Modello base: 512 × 6 = 3072 float = 12 KB. Sembra sicuro, ma ci sono cumulativi (audio + mel + state).
- **Stack thread troppo piccolo.** Su Windows il default thread stack è 1 MB. Se whisper.cpp gira sul thread principale del binding e usa allocazioni stack-large, può sforare. Workaround: linker flag `/STACK:8388608` (8 MB).
- **Heap corruption diagnosticata via `__fastfail(7)`.** Un free su pointer non allocato, double-free, write su buffer freed. Più rara nel codice whisper.cpp stabile.
- **ABI mismatch con N-API/Node.** Se `smart-whisper` è compilato per una major version diversa da quella di Electron in uso, il binding può crashare in modi imprevedibili. CLAUDE.md cita esplicitamente questo come causa di problemi su Windows ("STATUS_STACK_BUFFER_OVERRUN inside whisper_init_state").

### 2.3 Note pratiche

- Il commento in `src/main/AppShell.ts:259-264` documenta che `STTService.init` aveva crashato al boot (regression risolta con lazy init). Il bug attuale è il **complemento**: la lazy init funziona (utente conferma boot ok), ma il crash è ora in `transcribe`.
- Modello: `ggml-base.bin` (147 MB). Modello più grande = più stack pressure.
- `gpu: false` (riga 181). CPU-only inference.
- smart-whisper version: da verificare (`npm ls smart-whisper`).

## 3. Cause candidate (ordine di probabilità)

### 3.A — Stack overflow nel thread che esegue `whisper_full`

Probabile se smart-whisper non spawna un Worker dedicato. Verificare con:
```bash
node -e "console.log(require('smart-whisper'))"
# o ispezione di node_modules/smart-whisper/lib/*.js
```

Se whisper.cpp gira sul main thread Electron, lo stack è quello con cui è stato avviato il processo (1 MB default). Workaround:
- Spawnare un `Worker` (`node:worker_threads`) con `resourceLimits.stackSizeMb` ≥ 8 e fare la transcribe lì dentro.
- Oppure ricompilare smart-whisper / electron-rebuild con `/STACK:8388608` linker flag.

### 3.B — ABI mismatch smart-whisper ↔ Electron

Se `npm install` ha buildato smart-whisper contro Node.js standalone invece che contro Electron headers, l'ABI del binding può essere incompatibile. Symptom: crash random in modi diversi, spesso 0xC0000409.

Fix:
```bash
npx electron-rebuild -f -m node_modules/smart-whisper
# oppure
npm install --save-dev electron-rebuild
npx electron-rebuild
```

### 3.C — Buffer Float32 disallineato

Potenziale bug in `STTService.stop`: la concatenazione Int16 → Float32 ha la lunghezza giusta? Se la lunghezza è 0 o non è multiplo di 320 (20 ms a 16 kHz), whisper.cpp può comportarsi male. Verificare il path con `audio.byteLength`.

### 3.D — Modello corrotto

Improbabile (l'init passa la validazione SHA-256). Ma possibile se la pinned hash è vecchia e il modello scaricato è una variante. Verificare:
```powershell
(Get-FileHash whisper-models\ggml-base.bin -Algorithm SHA256).Hash
```
Confrontare con `WHISPER_MODEL_HASHES.base` in STTService.ts:58.

### 3.E — DTW alignment buffer overflow

`whisper_init_state` log mostra `dtw = 161` (riga `whisper_init_with_params_no_state: dtw = 161`). DTW (Dynamic Time Warping) è una feature di smart-whisper che alloca buffer aggiuntivi per word-level timestamps. Verificare se `transcribe()` viene chiamato con `compute_word_level_timestamps: true` o simili.

In `STTService.ts:286`:
```ts
const task = await this.whisper.transcribe(float, { ... });
```
Verificare gli option passati. Se `dtw: true` o `word_timestamps: true` sono presenti, **rimuoverli** — non servono per la dettatura, e DTW è notoriamente instabile su Windows (issue github smart-whisper).

## 4. Fix proposta — approccio incrementale

### Step 1 — Rebuild native + verifica ABI (10 min, costo zero, alta probabilità di fix)

```bash
npm install --save-dev @electron/rebuild  # se non presente
npx electron-rebuild -f -w smart-whisper -v <electron-version>
```

Se il crash sparisce dopo rebuild → era 3.B. Done.

Se persiste → step 2.

### Step 2 — Verifica options passati a `transcribe` (15 min)

File: `src/main/stt/STTService.ts:286`
- Loggare a debug i options usati.
- Se `dtw / word_timestamps / split_on_word` sono attivi, disattivarli.
- Rieseguire la dettatura.

Se sparisce → era 3.E. Aggiungere comment + test.

### Step 3 — Switch a modello `tiny` (10 min)

Cambia `STTServiceOpts.model` in `'tiny'` (richiede download del modello tiny: ~75 MB):
```bash
node scripts/fetch-whisper.mjs tiny
```
Aggiungere hash pinned in `WHISPER_MODEL_HASHES.tiny`. Avviare app, dettare.

Se sparisce con `tiny` ma persiste con `base` → conferma 3.A (stack pressure proporzionale alla dimensione modello).

Decisione utente:
- Se l'utente accetta la qualità di `tiny`, ship con tiny e documentare.
- Altrimenti procedere a step 4.

### Step 4 — Worker thread con stack ampio (1.5 h)

File: `src/main/stt/STTService.ts`
- Refactor: la chiamata a `transcribe` viene marshallata a un `Worker` (`node:worker_threads`) creato con `new Worker(workerPath, { resourceLimits: { stackSizeMb: 16 } })`.
- Il worker carica smart-whisper, riceve il Float32Array tramite `MessagePort`, esegue transcribe, ritorna i segments via postMessage.
- Il main resta libero, il crash del worker (se persiste) viene catturato da `worker.on('error')` → toast all'utente, no kill del main.

File: `src/main/stt/whisper-worker.ts` (nuovo)
- Entry point del worker. Riceve `{ pcmFloat32, options }`, esegue transcribe, posta `{ ok: true, segments }` o `{ ok: false, error }`.

Test in `src/main/__tests__/STTService.test.ts`:
- Mock del worker (vi.mock). Verifica che il main non muore se il worker emette 'error'.

### Step 5 — Cattura crash + UI degradation (30 min)

Anche con il fix, in caso di crash residuo:
- `process.on('uncaughtException')` esiste già (AppShell.ts:890-895). Verificare che il path STT crash venga catturato qui — probabilmente NO, perché 0xC0000409 è un crash nativo che termina il processo prima che V8 possa loggare.
- Per crash non catturabili: il watcher di dev (`concurrently`) muore con SIGTERM. Per la build packaged: l'utente vede l'app sparire.
- **Mitigazione UX:** detect crash nel renderer (perdita di IPC) e mostrare "Errore motore vocale — riavvia HandControl". Già parzialmente coperto.

### Step 6 — Hash pinning + post-crash

- Verificare hash modello scaricato vs pinned (3.D).
- Aggiornare `docs/memory/CHANGELOG.md`.

## 5. Acceptance criteria

| ID | Criterio | Misura |
|----|----------|--------|
| AC-1 | Una sessione di 10 dettature consecutive da 5-10 secondi con modello base completata senza crash. | manual test |
| AC-2 | Se crash residuo: il main process non muore (catturato da worker.on('error')). Toast utente "Errore vocale, riprova". | unit test mock worker error |
| AC-3 | I 513 test esistenti restano verdi. | `npm test` |
| AC-4 | `npm run typecheck`, `npm run lint` puliti. | CI |
| AC-5 | `electron-rebuild` configurato in `package.json` postinstall (defense-in-depth ABI). | commit + readme |

## 6. Rischi & mitigazioni

| Rischio | P | Impatto | Mitigazione |
|---------|---|---------|-------------|
| Worker thread aggiunge ~200ms latenza al primo transcribe | Alta | Bassa | Pre-create worker su `STTService.init`, non per-dettatura. |
| smart-whisper non funziona dentro Worker (load native con conflict ABI) | Media | Alta | Pattern noto, smart-whisper docs lo coprono. Fallback: rimanere su main + fix /STACK linker. |
| Modello tiny ha qualità insufficiente per italiano | Media | Media | Manteniamo base come default, tiny come fallback opzionale (settings UI). |
| Crash è in driver audio / pre-transcribe | Bassa | Alta | Step 1-2 lo escludono prima di andare al refactor pesante. |
| Fix richiede tempo > sprint | Media | Alta | Steps incrementali: ogni step è un commit a sé. Step 1 (rebuild) è 10 min e potrebbe già risolvere. |

## 7. Verifica post-merge

1. **Repro pre-fix:** dettare per 5 secondi, rilasciare il pugno → crash exit 3221226505.
2. **Post step 1 (rebuild):** stessa procedura → no crash o crash diverso (sintomo cambia se ABI era il problema).
3. **Post step 4 (worker):** crash di `whisper.transcribe` → main sopravvive, toast appare.
4. **10 dettature consecutive:** nessun crash su almeno 10 prove.
5. **Lingua mista IT/EN:** la qualità del transcript resta buona.
6. **Modello `small`:** caricare `ggml-small.bin` (488 MB) e dettare → no crash.

## 8. Indagine ausiliaria — `util._extend` deprecation warning

```
(node:43532) [DEP0060] DeprecationWarning: The `util._extend` API is deprecated.
                       Please use Object.assign() instead.
```

**Non è correlato al crash** (è solo warning, non termina il processo). Probabilmente arriva da una dipendenza interna di `smart-whisper`, `node-gyp-build`, `concurrently`, o `wait-on`.

Per localizzare:
```bash
node --trace-deprecation node_modules/.bin/electron dist/main/index.js
```

oppure aggiungere flag in `package.json` script:
```json
"dev": "electron --trace-deprecation ..."
```

Se proviene da `smart-whisper` o `node-gyp-build`, ignorabile (warning di deprecation di una dep transitiva).
Se proviene da codice nostro: rimpiazzare `util._extend(a, b)` con `Object.assign(a, b)`.

Step opzionale, basso valore. Da fare come cleanup separato.

## 9. Logging strumentale (durante il test)

Gating su `process.env.HANDCONTROL_LOG_LEVEL === 'debug'`. **CRITICO:** zero logging di transcript / PCM / audio (privacy MUST-S-04).

### 9.1 STTService lifecycle

In `src/main/stt/STTService.ts`:

`init()`:
```ts
if (DEBUG) {
  console.info(`[bug03-stt] init: model=${this.opts.model} path=${path.basename(modelPath)} hash=${hash.slice(0,8)}`);
}
```
**MAI** loggare `modelPath` completo (può rivelare username Windows).

`start()`:
```ts
if (DEBUG) console.info(`[bug03-stt] start: bufferReset, modelReady=${this.modelReady}`);
```

`pushChunk()`:
```ts
if (DEBUG && this.chunkCount % 50 === 0) {
  // Loggare ogni 50 chunk (~1 sec a 50ms cadence) — non ogni chunk
  console.info(`[bug03-stt] pushChunk #${this.chunkCount} bufBytes=${this.totalBytes}`);
}
this.chunkCount = (this.chunkCount ?? 0) + 1;
```
**MAI** loggare `pcm.byteLength` al posto di `totalBytes`? Va bene byteLength: è solo metadata di dimensione.

`stop()`:
```ts
if (DEBUG) console.info(`[bug03-stt] stop: durationMs=${durationMs} samples=${samples} float32Bytes=${float.byteLength}`);
```

Subito prima di `await this.whisper.transcribe(float, opts)`:
```ts
if (DEBUG) {
  console.warn(`[bug03-stt] →transcribe begin opts=${JSON.stringify(opts)} samples=${samples}`);
  // Stack info
  console.warn(`[bug03-stt] →stack: thread=${process.pid} memRSS=${(process.memoryUsage().rss/1024/1024).toFixed(1)}MB`);
}
```

Subito dopo:
```ts
if (DEBUG) console.info(`[bug03-stt] ←transcribe done segments=${task.length} elapsedMs=${Date.now()-t0}`);
```
**MAI** loggare il contenuto dei segments (`.text`).

### 9.2 Crash detection

In `src/main/AppShell.ts`, prima del `process.on('uncaughtException')` esistente:
```ts
process.on('exit', (code) => {
  console.error(`[bug03-process] exit code=${code} pid=${process.pid}`);
});
process.on('SIGTERM', () => {
  console.error(`[bug03-process] SIGTERM received`);
});
process.on('SIGINT', () => {
  console.error(`[bug03-process] SIGINT received`);
});
```

Questi NON servono per il fix — servono per capire se il crash arriva via signal o via exit nativo (0xC0000409 dovrebbe essere exit nativo, non passare per uncaughtException).

### 9.3 Worker mode (Step 4 del piano)

Se si implementa il Worker thread:
```ts
// In whisper-worker.ts entry
if (DEBUG) console.info(`[bug03-worker] booted pid=${process.pid} stackSizeMb=${workerData?.stackSizeMb}`);
this.worker.on('error', (e) => {
  console.error(`[bug03-worker] error: ${e.message}`);
  // Non kill main — toast user
});
this.worker.on('exit', (code) => {
  console.error(`[bug03-worker] exit code=${code}`);
  if (code !== 0 && DEBUG) {
    console.error('[bug03-worker] CRASH — falling back to "transcribe_failed"');
  }
});
```

### 9.4 Trace deprecation

Per il `util._extend` warning (§8): aggiungere flag al lancio dev:
```json
// package.json scripts
"dev": "concurrently -k -p '[{name}]' -n main,vite,electron \"...\" \"...\" \"electron --trace-deprecation dist/main/index.js\""
```

### 9.5 Cosa cercare durante il test

- `[bug03-stt] →transcribe begin samples=N` seguito da `[bug03-process] exit code=3221226505` → **crash dentro whisper.transcribe confermato**.
- `[bug03-stt] →stack` riporta memRSS poco prima del crash → cresce molto = stack overflow probabile (3.A).
- `[bug03-worker] error` invece di crash main process → fix step 4 funziona.
- `[bug03-stt] ←transcribe done` senza crash + segments=N → dettatura completata.

### 9.6 Privacy verification (MUST-S-04)

Dopo aver aggiunto i log:
```bash
grep -nE "(transcript|pcm|audio.*data|samples\.\.|\.text)" src/main/stt/STTService.ts
```
Verificare che nessun log printi questi campi. Aspettato: 0 violazioni (i log sopra usano solo metadata).

### 9.7 Filtro

```bash
grep "\[bug03-" devlog.txt > bug03-evidence.txt
```

## 10. Out of scope

- Bug #1 (flip spurio mouse) — `BUG-01-spurious-mouse-flip.md`.
- Bug #2 (gate MOUSE incompleto) — `BUG-02-mouse-mode-gate.md`.
- UI di download/swap modelli whisper (già in PRD §4.x come P1).
- Refactor STT per supportare streaming transcribe (whisper non lo supporta nativamente — out of scope MVP).
