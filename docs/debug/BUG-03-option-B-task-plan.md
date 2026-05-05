# Task Plan — BUG-03 Round 9: STT engine swap to whisper.cpp via child_process.spawn

**Data apertura:** 2026-05-06
**Predecessor:** [BUG-03-task-plan.md](BUG-03-task-plan.md) (Round 8 — UtilityProcess refactor) chiuso come "incompatibilità libreria smart-whisper".

**Obiettivo:** sostituire `smart-whisper` (incompatibile su Windows+Electron30) con un'invocazione di `whisper.exe` (binario whisper.cpp pre-compilato) via `child_process.spawn`. Il binario è un OS process completamente isolato, non condivide ABI con Electron, e i suoi crash interni non possono propagarsi al main process. Output via stdout (testo trascritto) → letto, parsato, e iniettato come transcript.

---

## Perché Option B (e non A o C)

| Opzione | Pro | Contro | Stima |
|---|---|---|---|
| A — `@xenova/transformers` | Zero deps native, multi-platform | Bundle size +50MB, latenza ONNX, ridondanza JS | 4-6 h |
| **B — whisper.cpp via spawn** ✅ | Riusa modello già scaricato, qualità intatta, processo OS isolato, ABI-irrelevante | Distribuiamo `whisper.exe` (~10MB), Windows-only spawn config | **3 h** |
| C — Windows Speech API (WinRT) | Zero deps, nativo OS | Italiano dipende da pacchetto lingua, API meno controllabile | 5 h |

Option B è la via di costo minore con stato dei lavori esistente massimo riuso (modelli già pinnati, infrastruttura UtilityProcess riutilizzabile come isolatore aggiuntivo, gesture pipeline intatta).

---

## Vincoli e invarianti

1. **Privacy MUST-S-04 / MUST-S-05 / DEC-016**: il transcript NON deve mai essere loggato; viene letto da stdout, iniettato via `pasteWithClipboardRestore`, poi nullificato.
2. **Hash check SHA-256** del modello whisper resta nel main process prima dello spawn.
3. **Lazy init**: nessun spawn allo startup; binario whisper viene invocato solo al `DICTATE_STOP` con audio buffer pronto.
4. **Eslint firewall**: smart-whisper sarà DISMESSO. Rimuovo da deps. La nuova logica STTService usa solo `child_process` di Node.
5. **Privacy filesystem**: l'audio temporaneo (file WAV passato a whisper.exe) viene scritto in `app.getPath('userData')/tmp/`, eliminato subito dopo il transcribe (success o fallimento).
6. **Compatibilità packaged build**: `whisper.exe` deve essere in `asarUnpack` (binari non eseguibili da dentro asar). Modello già unpacked.
7. **Test 716/716**: minimi cambi ai test esistenti — il fake utility/worker viene sostituito da un fake `spawn`.

---

## Acceptance criteria

| ID | Criterio | Misura |
|----|----------|--------|
| AC-1 | Una dettatura italiana di 5-10 secondi produce un transcript incollato al focus, **senza crashare il main**. | dogfood manuale |
| AC-2 | Se `whisper.exe` crasha durante una dettatura, il main sopravvive (stdout/stderr drained, exit code letto, `transcribe_failed` emesso). | unit test |
| AC-3 | Nessun PCM, audio raw, transcript, path completo loggato. | grep + audit |
| AC-4 | I file WAV temporanei vengono cancellati dopo ogni dettatura (success O fail). | unit test fs.access |
| AC-5 | Hash check del modello resta active. Il modello pinned (`ggml-tiny.bin`) è verificato prima del primo spawn. | unit test |
| AC-6 | Re-enable `dictationEnabled: true` di default. | settings v2 default |
| AC-7 | 716/716 test esistenti restano verdi. Nuovi test sull'STTService spawn-based. | `npm test` |
| AC-8 | `tsc --noEmit` clean, `eslint` clean. | CI |
| AC-9 | Packaged `.exe` build include `whisper.exe` in `asarUnpack`. | `npm run package` + manuale |

---

## Step-by-step

### Step 1 — Distribuire `whisper.exe` (30 min)

- Scaricare il binario ufficiale precompilato di whisper.cpp per Windows x64 da `https://github.com/ggerganov/whisper.cpp/releases` (target: `whisper-cpp-X.X.X-x64.zip` o equivalente).
- Estrarre `main.exe` (a volte chiamato `whisper.exe` o `whisper-cli.exe`).
- Salvare in `bin/whisper.exe` (cartella nuova del repo).
- Pinnare la SHA-256 del binario in una nuova costante `WHISPER_BIN_HASH` in STTService.
- Aggiungere `bin/**` a `electron-builder.config.cjs` files + asarUnpack.
- Aggiornare `.gitignore` per non committare la cartella `bin/` (~10 MB) ma documentare il path di download in README.
- Script `npm run fetch-whisper-bin` analogo al `fetch-whisper-tiny`.

### Step 2 — Refactor `STTService.ts` (1h 30min)

Rimpiazzo dell'API:
- Costruttore accetta una `WhisperBinaryRunner` (factory iniettabile per i test).
- `init()` verifica esistenza modello + binario, calcola SHA-256 di entrambi, confronta con valori pinned.
- `start()` arma il buffer (invariato).
- `pushChunk()` continua a serializzare Int16 (invariato).
- `stop()`:
  1. Concatena Int16 → WAV (16 kHz mono, header WAV minimale 44 byte + samples).
  2. Scrive WAV in `app.getPath('userData')/tmp/handcontrol-<timestamp>.wav`.
  3. `child_process.spawn('whisper.exe', ['-m', modelPath, '-f', wavPath, '-l', lang, '--no-timestamps', '-otxt', '-of', outBase])` — con `stdio: ['ignore', 'pipe', 'pipe']`.
  4. Attende exit. Su exit code 0: legge `outBase.txt`, restituisce transcript. Su altro: `transcribe_failed`.
  5. Cancella sia il WAV che il txt indipendentemente dal risultato.
- `dispose()`: kill di eventuale spawn pendente, cancellazione cartella tmp.

Il binding `node:child_process` è built-in di Node, non c'è ABI da gestire — questo è il punto chiave.

### Step 3 — Privacy hardening (30 min)

- Logger: `[bug03-spawn] starting whisper.exe pid=N argsHash=N` (mai i path completi).
- `tmp/` viene listato e pulito da file vecchi al boot dell'app (defensive cleanup).
- `outBase.txt` letto come `utf8`, nullificato immediatamente dopo `injectText`.
- stdout/stderr di whisper.exe drained ma non loggati (whisper stampa il transcript anche su stdout in modalità verbose — assicuriamoci di usare `-otxt` + `-of` per avere il transcript SOLO nel file e ignorare lo stdout).

### Step 4 — Test unit (45 min)

Mock `child_process.spawn`:
```ts
const fakeSpawn: SpawnFn = vi.fn((cmd, args) => {
  return {
    on: (event, cb) => { if (event === 'exit') queueMicrotask(() => cb(0)); },
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    kill: vi.fn(),
  };
});
```
- Test "binary missing → init fails with model_load_failed".
- Test "binary present, model present → transcribe success → injectText called with text".
- Test "spawn exits with code != 0 → transcribe_failed, no injectText".
- Test "spawn crashes mid-transcribe (signal) → transcribe_failed, main survives".
- Test "tmp file is deleted after success AND failure".
- Test PRIVACY: nessun console.log con il transcript, no file path completo, no stderr content.

### Step 5 — Wiring + cleanup (20 min)

- Rimuovere `whisper-utility.ts` (non più necessario senza smart-whisper).
- Rimuovere entry esbuild per il worker.
- Rimuovere asarUnpack di `whisper-utility.js`.
- Rimuovere import Electron `utilityProcess`.
- Rimuovere `@electron/rebuild` se è stato aggiunto solo per smart-whisper (verificare).
- Rimuovere `smart-whisper` da package.json deps.
- Aggiornare `.eslintrc.cjs` rimuovendo le restrizioni smart-whisper.
- `dictationEnabled: true` di nuovo come default in `settings-v2.ts`.

### Step 6 — Verifica end-to-end (45 min)

1. `npm test` → 716+ verdi.
2. `npm run typecheck` clean.
3. `npm run lint` clean.
4. `npm run build:main` produce `dist/main/index.js` senza più `whisper-utility.js`.
5. **Smoke test dev**: 5-10 dettature italiane di varia lunghezza. ZERO crash. Transcript incollato in ogni caso.
6. **Privacy audit**: `grep -nrE "(transcript|pcm|\.text|wav)" src/main/stt/` → zero log di contenuto.
7. **Stale tmp cleanup**: lascia un finto WAV in `userData/tmp/`, riavvia app, verifica eliminazione.
8. **Packaged build sanity** (opzionale): `npm run package`; lo unpacked deve contenere `app.asar.unpacked/bin/whisper.exe` + `whisper-models/ggml-tiny.bin`.

---

## Rischi e mitigazioni

| Rischio | P | Impatto | Mitigazione |
|---|---|---|---|
| Il binario whisper.exe ha bug equivalenti su questo sistema | Bassa | Alto | Whisper.cpp è widely tested, milioni di download; il bug di smart-whisper era nel binding N-API, non in whisper.cpp stesso. |
| Il binario whisper.cpp non parla italiano per default | Bassa | Medio | Argomento `-l it` / `-l auto`. Modello multilingual già scelto (tiny). |
| Latenza maggiore (file I/O extra) | Media | Basso | WAV+lettura ~10ms; whisper-tiny ~500-1500ms su CPU; totale comparabile a smart-whisper. |
| Permessi spawn in app packaged firmata | Bassa | Medio | electron-builder asarUnpack già supportato. |
| Antivirus/Defender flagga whisper.exe | Media | Medio | È un binario open-source ben noto; falsi positivi rari. Mitigare con code-signing in fase 2 (P2 PRD). |
| `child_process.spawn` ha race condition con file write/read | Bassa | Medio | Aspettiamo `await fs.writeFile` prima dello spawn; lettura del .txt dopo `'exit'` event. |
| Tmp file leak su crash app | Media | Basso | Cleanup defensive al boot (`fs.readdir tmp/` e cancellazione di file più vecchi di 5 min). |

---

## Verifica post-merge

1. **Repro pre-fix:** `dictationEnabled: true` con smart-whisper → main muore o transcribe_failed.
2. **Post-fix:** stesso scenario → transcript incollato.
3. **10 dettature consecutive di varia lunghezza** (1s, 5s, 10s, italiano + inglese): zero crash, transcript ragionevole in ogni caso.
4. **Privacy audit completo.**
5. **Packaged smoke** sul .exe portable.

---

## Esecuzione: tracking

| Step | Stato | Commit | Note |
|------|-------|--------|------|
| 1 — distribuire whisper.exe | ✅ done | (pending) | `bin/whisper-cli.exe` v1.8.4 + 4 DLLs. SHA pinned. Smoke test OK. |
| 2 — refactor STTService | ✅ done | (pending) | Spawn-based engine. WAV write + spawn + read .txt. |
| 3 — privacy hardening | ✅ done | (pending) | Tmp cleanup at boot + per-call. Nessun transcript loggato. |
| 4 — test unit | ✅ done | (pending) | 14 STT test, 714/714 totale. Fake spawn factory. |
| 5 — wiring + cleanup | ✅ done | (pending) | smart-whisper rimosso da deps. whisper-utility.ts + bundle eliminati. @electron/rebuild rimosso. |
| 6 — verifica e2e | ⏳ in attesa di dogfood | — | **Task per l'utente**: 5-10 dettature consecutive con dictationEnabled=true. |
