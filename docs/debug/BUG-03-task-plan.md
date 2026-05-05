# Task Plan — BUG-03 Round 8: Refactor a `Electron.UtilityProcess`

**Data apertura:** 2026-05-05
**Obiettivo:** isolare smart-whisper / whisper.cpp in un processo OS separato (`Electron.UtilityProcess`) così che `STATUS_STACK_BUFFER_OVERRUN` dentro `whisper_init_state` / `whisper_full` **non possa più uccidere il main process Electron**. Una volta stabile, riabilitare la dettatura di default (`dictationEnabled = true`).

**Stato attuale:**
- Dettatura disabilitata di default (`SettingsV2.dictationEnabled = false`).
- Worker thread Node implementato (Round 4) ma INSUFFICIENTE: i thread condividono il processo, un crash native termina tutto.
- 720/720 test verdi.

**Riferimenti:**
- `docs/debug/BUG-03-stt-stack-overrun.md` (analisi completa)
- Electron docs: https://www.electronjs.org/docs/latest/api/utility-process
- Pattern: utilityProcess.fork(modulePath, args?, options?) + MessageChannelMain per IPC strutturato.

---

## Perché UtilityProcess e non child_process

| Caratteristica | `node:worker_threads` (round 4) | `child_process.fork` | `Electron.UtilityProcess` ✅ |
|---|---|---|---|
| Tipo isolamento | Thread (stesso processo) | Processo OS separato | Processo OS separato (Chromium child) |
| Crash native isola main | ❌ no | ✅ sì | ✅ sì |
| Esegue codice Node | ✅ sì | ✅ sì | ✅ sì |
| API IPC integrata | postMessage | IPC via stdin/stdout | postMessage + MessageChannelMain |
| Lifecycle gestito da Electron | ❌ no | ❌ no (manuale) | ✅ sì (kill on app quit) |
| Supporto sandbox/permission | parziale | manuale | nativo (Chromium-style) |
| Native modules ABI | stesso del main | richiede npm rebuild matching Node | stesso del main (Electron) |

`UtilityProcess` è la scelta giusta. È esattamente l'API pensata per questo caso (Electron 22+).

---

## Vincoli e invarianti da preservare

1. **Privacy MUST-S-04 / MUST-S-05 / DEC-016**: il transcript NON deve mai essere loggato; viene posted al main come `[{text: '...'}]` ed iniettato via `pasteWithClipboardRestore`, poi nullificato.
2. **Hash check SHA-256** del modello whisper resta nel main process (prima di passare il path al child). MUST-S-08.
3. **Lazy init**: niente caricamento di smart-whisper al boot; solo al primo `DICTATE_START`. Pattern già esistente in `STTService.init()` chiamato da `ensureSttReady`.
4. **Eslint firewall**: `smart-whisper` resta importabile SOLO da `STTService.ts` e dalla nuova entry point del UtilityProcess. Aggiornare `.eslintrc.cjs` di conseguenza.
5. **Test 720/720**: nessuna regressione. I test esistenti del worker (mock `WorkerHandle`) vanno generalizzati a `UtilityProcessHandle`.
6. **Compatibilità packaged build**: `dist/main/whisper-utility.js` deve essere in `asarUnpack` (UtilityProcess non legge da dentro asar).
7. **Re-spawn automatico**: dopo crash del UtilityProcess, la prossima dettatura deve automaticamente respawnare un fresh process. Già gestito dalla logica esistente in `STTService.spawnWorker`/`worker.on('exit')`.

---

## Acceptance criteria

| ID | Criterio | Misura |
|----|----------|--------|
| AC-1 | Quando `whisper_init_state` o `whisper_full` triggera STATUS_STACK_BUFFER_OVERRUN, il main Electron NON muore. | manuale: 5 dettature consecutive con audio variabile, app sempre viva |
| AC-2 | Il toast "Errore vocale, riprova" appare quando il UtilityProcess crasha mid-transcribe. | manuale + unit test |
| AC-3 | La PROSSIMA dettatura dopo un crash riesce a respawnare un fresh process e tentare di nuovo. | manuale |
| AC-4 | Il transcript viene incollato correttamente quando il transcribe ha successo. | manuale |
| AC-5 | Privacy: nessun `console.*` con il contenuto del transcript, audio, PCM. | grep automatico + audit manuale |
| AC-6 | `dictationEnabled` può essere settato a `true` di default (rimosso il workaround del round 7). | settings v2 default flippato |
| AC-7 | 720+ test esistenti restano verdi. Nuovi test per UtilityProcess crash recovery. | `npm test` |
| AC-8 | `tsc --noEmit` clean, `eslint` clean. | CI |
| AC-9 | Packaged `.exe` build produce e include `dist/main/whisper-utility.js` in `asarUnpack`. | `npm run package` + manuale |

---

## Step-by-step

Ogni step ha durata stimata e produce un singolo commit chirurgico.

### Step 1 — Creare l'entry point del UtilityProcess (45 min)

File: `src/main/stt/whisper-utility.ts` (nuovo)

Differenze dal `whisper-worker.ts` esistente:
- Niente `parentPort` di `node:worker_threads` — usa `process.parentPort` di UtilityProcess.
- Stesso wire protocol: `init` / `transcribe` / `shutdown` da parent → utility; `ready` / `init-error` / `result` / `transcribe-error` da utility → parent.
- Stesso privacy invariant: solo `.text` dei segmenti viene posted indietro.

Firma:
```ts
import { Whisper } from 'smart-whisper';
const port = process.parentPort;  // Electron UtilityProcess
port.on('message', (e: Electron.MessageEvent) => { ... });
```

Esbuild config: aggiungere come quarto entry point alongside `whisper-worker.ts` (per ora teniamo entrambi così rollback è banale). In Step 5 rimuoveremo il worker thread.

### Step 2 — Bundle in esbuild (10 min)

File: `esbuild.main.mjs`
- Aggiungere `whisperUtilityOpts` con `entryPoints: ['src/main/stt/whisper-utility.ts']` → `dist/main/whisper-utility.js`.
- Aggiungere allo Promise.all di build/watch.
- Verificare con `npm run build:main` che `dist/main/whisper-utility.js` venga prodotto.

### Step 3 — Refactor `STTService` (1h 30min)

File: `src/main/stt/STTService.ts`

Sostituire l'uso di `Worker` con `Electron.utilityProcess.fork`:

```ts
import { utilityProcess } from 'electron';
import type { UtilityProcess } from 'electron';

export interface UtilityProcessHandle {
  postMessage(msg: unknown): void;
  on(event: 'message', listener: (msg: unknown) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  // utilityProcess emette anche 'spawn' ma non lo usiamo
  kill(): boolean;
}

export type UtilityProcessFactory = (modulePath: string) => UtilityProcessHandle;

const defaultUtilityFactory: UtilityProcessFactory = (modulePath) =>
  utilityProcess.fork(modulePath, [], {
    serviceName: 'handcontrol-whisper',
    stdio: 'ignore',
  }) as unknown as UtilityProcessHandle;
```

Cambi:
- `private worker: WorkerHandle | null` → `private utility: UtilityProcessHandle | null`.
- `defaultWorkerFactory` → `defaultUtilityFactory`.
- `spawnWorker(modelPath)` → `spawnUtility(modelPath)`. Stessa logica di message handling.
- `resolveWorkerPath()` → `resolveUtilityPath()` che ritorna `dist/main/whisper-utility.js`.
- `worker.terminate()` → `utility.kill()`.
- I tipi del costruttore devono rimanere backward-compatible per i test esistenti (override factory).

Note tecniche UtilityProcess:
- `utilityProcess.fork()` ritorna un `UtilityProcess` (non un Worker). API simile ma non identica.
- `'message'`, `'exit'`, `'spawn'` events.
- `postMessage` accetta solo strutturedClone-able payloads (no transferList esplicito come Worker — ma gli ArrayBuffer vengono trasferiti automaticamente).
- L'Electron App spegne automaticamente i UtilityProcess registrati al `before-quit`.

### Step 4 — Aggiornare i test STT (30 min)

File: `src/main/__tests__/STTService.test.ts`

Cambi minimi:
- Rinomina `WorkerFactory` → `UtilityProcessFactory` (mantenendo il fake già scritto).
- Verifica che il fake non usi proprietà specifiche di Worker (`terminate` → `kill`).
- Aggiunge un test `BUG-03 round 8: utility process crash on init does NOT throw — main survives`.

### Step 5 — Rimuovere `whisper-worker.ts` (10 min)

Solo dopo che gli AC-1 e AC-2 sono confermati in dogfood:
- Cancellare `src/main/stt/whisper-worker.ts`.
- Rimuovere l'entry point dal `esbuild.main.mjs`.
- Aggiornare `.eslintrc.cjs` (rimuovere `whisper-worker.ts` dalla whitelist, sostituire con `whisper-utility.ts`).
- Rimuovere `dist/main/whisper-worker.js` da `electron-builder.config.cjs.asarUnpack`, aggiungere `whisper-utility.js`.

### Step 6 — Riabilitare la dettatura di default (5 min)

File: `src/shared/settings-v2.ts`
- `dictationEnabled: z.boolean().default(false)` → `default(true)`.
- Aggiornare il commento per indicare la fix.
- Migration: gli utenti che hanno esplicitamente messo `false` lo conservano; chi era ancora al default `false` viene aggiornato a `true`.

Test da aggiornare in `settings-v2.test.ts`:
- `expect(s.dictationEnabled).toBe(true)`.

### Step 7 — Aggiornare la documentazione (15 min)

- `docs/debug/BUG-03-stt-stack-overrun.md`: stato → "Risolto · 2026-05-XX (round 8)".
- `docs/debug/README.md`: indice → "Risolto".
- Spostare il file in `docs/debug/closed/` solo dopo dogfood positivo (10 dettature consecutive senza crash).

### Step 8 — Verifica end-to-end (45 min)

1. `npm test` → 720+ verdi.
2. `npm run typecheck` clean.
3. `npm run lint` clean.
4. `npm run build:main` produce `dist/main/whisper-utility.js`.
5. **Smoke test dev:** 10 dettature di lunghezza variabile (2 sec, 5 sec, 10 sec, frasi italiane e inglesi). Nessuna deve killare il main. Anche se una delle 10 fallisce con `transcribe_failed` (whisper.cpp internal crash), l'app deve restare viva e la 11esima deve respawnare.
6. **Privacy audit:** `grep -nrE "(transcript|pcm|\.text)" src/main/stt/` per verificare zero log di contenuto.
7. **Packaged build sanity** (opzionale): `npm run package` deve completare senza errori; lo unpacked deve contenere `app.asar.unpacked/dist/main/whisper-utility.js`.

---

## Rischi e mitigazioni

| Rischio | P | Impatto | Mitigazione |
|---|---|---|---|
| `utilityProcess.fork` non disponibile (Electron < 22) | Bassa | Alto | package.json richiede Electron 30+; non un problema. |
| smart-whisper non si carica nel UtilityProcess (ABI matching) | Media | Alto | UtilityProcess usa la stessa Node Electron-embedded del main → ABI dovrebbe matchare. Se non match, `electron-rebuild` (script già presente). |
| `process.parentPort` non disponibile o API diversa | Bassa | Medio | Documentato in https://www.electronjs.org/docs/latest/api/utility-process; verifico al primo run. |
| Crash native uccide comunque il main per qualche motivo non previsto | Bassa | Critico | Step 8 è proprio per scoprirlo; se succede, fallback al child_process.fork standalone. |
| Toast "Errore vocale" non appare (regressione UX) | Media | Basso | unit test mocka `bridge.emitToast` e verifica chiamata. |
| Latenza di spawn del UtilityProcess > Worker (cold start) | Media | Basso | Pre-spawn in `init()` lazy; latenza paga al primo PTT, non al boot. |
| Cancellazione di `whisper-worker.ts` lascia riferimenti rotti | Bassa | Basso | Step 5 fatto solo dopo Step 8 verde. `tsc` cattura riferimenti dangling. |

---

## Verifica post-merge

1. **Repro pre-fix:** disattivare temporaneamente `dictationEnabled = true`, lanciare `npm run dev`, dettare → main muore con exit code 3221226505.
2. **Post-fix:** stesso flusso → main resta vivo, transcript incollato (se transcribe success) o toast errore (se crash interno UtilityProcess).
3. **10 dettature consecutive:** zero crash main.
4. **Privacy audit superato.**
5. **Stato BUG-03 → "Risolto"** in `docs/debug/README.md`.

---

## Esecuzione: tracking

Aggiorna questa tabella man mano che eseguiamo gli step.

| Step | Stato | Commit | Note |
|------|-------|--------|------|
| 1 — whisper-utility.ts | ✅ done | (pending commit) | Entry point creato. |
| 2 — esbuild bundle | ✅ done | (pending commit) | `dist/main/whisper-utility.js` prodotto. |
| 3 — STTService refactor | ✅ done | (pending commit) | `Worker` → `utilityProcess.fork`. |
| 4 — test update | ✅ done | (pending commit) | 720/720 verdi. Fake worker → FakeUtility. |
| 5 — rimozione worker | ✅ done | (pending commit) | `whisper-worker.ts` cancellato. |
| 6 — dictationEnabled = true | ✅ done | (pending commit) | Default flippato. |
| 7 — doc update | ✅ done | (pending commit) | Questo file + BUG-03 doc + README. |
| 8 — verifica e2e | ❌ **fallita** | — | App sopravvive al crash ✅. **Ma transcribe crasha SEMPRE**, anche con tiny + electron-rebuild pulito. Vedi sezione "Conclusione" in fondo. |
| 9 — recovery dopo crash | ✅ done | (pending) | `ensureSttReady` consulta `stt.isReady()`; cache invalidata se utility morta. |
| 10 — mic level meter | ✅ done | (pending) | Barra sotto il banner Dictating, RMS log-mappato. Privacy preservata. |
| 11 — toggle double-fist | ✅ done | (pending) | DICTATE_START via doppio-fist (entrambe le mani sx). Stop via doppio-fist O doppio-pinch. Cursore frozen by mode_invariant (FSMReducer rifiuta MOVE_CURSOR/CLICK in DICTATING, e in MOUSE rifiuta tutto). |
| 8k — re-disable feature | ✅ done | (pending) | `dictationEnabled` default → false. La feature è inutilizzabile finché smart-whisper non viene sostituita. |

---

## Conclusione finale (2026-05-06)

**Smart-whisper è incompatibile con questo ambiente** (Windows + Electron 30 + smart-whisper 0.8.1). Ogni `whisper.transcribe()` termina il processo che la chiama con `STATUS_STACK_BUFFER_OVERRUN` (exit 0xC0000409).

Tentativi falliti:
1. ✗ ABI rebuild (`electron-rebuild -f -w smart-whisper`) — eseguito due volte, anche dopo `rm -rf` del build dir.
2. ✗ Worker thread con stack 16 MB — i worker_threads sono thread, il crash uccide il main.
3. ✗ UtilityProcess (process OS isolato) — il MAIN sopravvive, ma il transcribe termina ugualmente l'utility e nessun output viene prodotto.
4. ✗ Modello `tiny` (~75 MB, buffer più piccoli) — crasha lo stesso, anche con audio < 1 secondo.

Cosa funziona perfettamente:
- Tutti i gesti gestuali del PTT (entry, exit via fist-hold, open-palm, double-fist, double-pinch).
- F8 hard-exit.
- Mic capture + level meter (audio fluisce, rilevato e mostrato).
- UtilityProcess isolation: il main Electron sopravvive sempre.
- Privacy invariants intatti.

L'unico anello rotto è la libreria native smart-whisper. **Non è recuperabile con i mezzi disponibili in questo task plan.**

## Piano di follow-up — sostituzione STT engine (BUG-03 successor)

Quando si vorrà riattivare la dettatura, le opzioni in ordine di costo:

### Opzione A — `@xenova/transformers` (whisper-tiny ONNX, pure JS/WASM)
Pro: zero native binding, gira nel renderer, multi-piattaforma di default.
Contro: ~4-6 ore di refactor, latenza maggiore (ONNX su CPU JS), bundle size aumenta.
Stima fattibilità: alta.

### Opzione B — Whisper.cpp via `child_process.spawn` di un binario pre-compilato
Pro: usa il vero whisper.cpp (qualità migliore di ONNX), processo isolato, niente binding.
Contro: ~3 ore di refactor, devi distribuire il binario `whisper.exe` (~10 MB extra), platform-specific.
Stima fattibilità: alta.

### Opzione C — Windows Speech Recognition API nativa (WinRT)
Pro: zero deps, gira in user-space dell'OS, qualità decente.
Contro: solo Windows, italiano dipende dal pacchetto lingua installato dall'utente, ~5 ore.
Stima fattibilità: media (la PRD specifica Windows-only quindi ok).

Raccomandazione: **Opzione B** (whisper.cpp via spawn) come primo tentativo — riusa il modello ggml-tiny.bin già scaricato e l'utente conserva la qualità whisper.
