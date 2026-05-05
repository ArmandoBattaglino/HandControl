# Debug — bug attivi tracciati

Cartella dedicata ai piani di debug per bug aperti su HandControl. Ogni file `BUG-NN-*.md` è un piano autoconclusivo: sintomo, diagnosi, fix proposta, acceptance criteria, step di implementazione, rischi, verifica post-merge.

## Indice (2026-05-05)

| Bug | File | Severità | Stato |
|-----|------|----------|-------|
| #1 — Flip spurio HAND→MOUSE durante uso | [BUG-01-spurious-mouse-flip.md](BUG-01-spurious-mouse-flip.md) | Alta | **Temporaneamente risolto · 2026-05-05** |
| #2 — Mano controlla cursore/click in MOUSE mode | [BUG-02-mouse-mode-gate.md](BUG-02-mouse-mode-gate.md) | Alta (correttezza+sicurezza) | **Temporaneamente risolto · 2026-05-05** |
| #3 — Crash STT durante dettatura (`STATUS_STACK_BUFFER_OVERRUN`) | [BUG-03-stt-stack-overrun.md](BUG-03-stt-stack-overrun.md) + [task plan v1](BUG-03-task-plan.md) + [task plan v2 (Round 9)](BUG-03-option-B-task-plan.md) | Alta (rompe dictation) | **In test (Round 9 — whisper-cli.exe via spawn) · 2026-05-06.** Sostituita smart-whisper con subprocess. Feature riabilitata; in attesa di dogfood. |
| Pausa disabilitata (richiesta utente) | — | Modifica temporanea | **Attiva · 2026-05-05** |

### Stato "Temporaneamente risolto"

Significa: la fix è in produzione, l'utente conferma il sintomo principale risolto, i test passano. Però restano:
- finezze di tuning da osservare nel medio periodo (qualche flip residuo in casi limite, latenza streak 500 ms, conferme sul comportamento dopo dettature lunghe);
- estensioni di UI mai implementate (es. esporre `requiredStreak` / `bootSettleMs` in F2 → Mouse Detect);
- decisioni di product UX da rifinire (toast persistente in ghost mode, gesto reclaim alternativo).

I file di piano restano in `docs/debug/` finché non si decide formalmente di chiuderli (spostamento in `docs/debug/closed/`).

### Modifiche temporanee in produzione

| Modifica | Trigger | Reverter quando |
|---|---|---|
| `PAUSE_TOGGLE` no-op | richiesta utente 2026-05-05 ("eliminare la pausa al momento") | quando si decide di reintrodurre la pausa con un trigger più affidabile (es. solo dal tray, niente gesto both-palms) |

## Come procedere quando emerge un nuovo bug

Segui sempre lo stesso flusso, in modo che ogni bug abbia un piano omogeneo, autoconclusivo, e riproducibile da qualsiasi sviluppatore (incluso un'agente che entra a freddo nella sessione).

### Step 0 — Crea il file
- Naming: `BUG-NN-short-slug.md` (NN = prossimo numero progressivo, slug in inglese, kebab-case).
- Esempio: `BUG-04-camera-permission-denial-loop.md`.
- Aggiungi una riga nell'indice in cima a questo README e setta lo stato a "Pianificato".

### Step 1 — Sintomo (sezione `## 1. Sintomo`)
- Citazione testuale dell'utente quando possibile.
- Cosa il sistema FA vs cosa l'utente SI ASPETTA.
- Frequenza ("ogni avvio", "ogni tanto", "una volta finora") e contesto ("solo in background mode", "solo con monitor esterno", ecc.).

### Step 2 — Ambiente di riferimento (sezione `## 2. Ambiente di riferimento`)
- Risoluzione + scala display, OS version, eventuali periferiche/software di terze parti rilevanti.
- Esclusioni: cause sospettate ed eliminate con motivazione (es. "Snap-to-default-button → 0, escluso").

### Step 3 — Root cause (sezione `## 3. Root cause`)
- Riferimenti a file:riga del codice colpevole.
- Causa primaria + contributive in ordine di importanza.
- Quando il bug è composto, indicare quali Bug-NN già aperti potrebbero amplificarlo o esserne amplificati.

### Step 4 — Fix proposta (sezione `## 4. Fix proposta`)
- Decisioni di design dichiarate (cita la decisione utente con data).
- Snippet di codice esempio per i punti chiave (non l'intera patch).
- Discriminare "fix obbligatorio" da "miglioramento opzionale".

### Step 5 — Acceptance criteria (sezione `## 5. Acceptance criteria`)
- Tabella `| ID | Criterio | Misura |`.
- 90%+ dei criteri devono essere testabili (unit test, integrazione, smoke manuale con metrica).
- Includi sempre AC che richiedono `npm test` verde, `tsc` clean, `eslint` clean.

### Step 6 — Implementazione step-by-step (sezione `## 6. Implementazione step-by-step`)
- Step numerati, durata stimata, file:riga toccati per ognuno.
- Ogni step si committa indipendentemente quando possibile (commit chirurgici).
- Includi sempre uno step finale di "Verifica end-to-end" con `npm test` + smoke manuale.

### Step 7 — Rischi & mitigazioni (sezione `## 7. Rischi & mitigazioni`)
- Tabella `| Rischio | P | Impatto | Mitigazione |`.
- Considera regressioni su feature correlate.

### Step 8 — Verifica post-merge (sezione `## 8. Verifica post-merge`)
- Procedura riproducibile per validare il fix.
- Pre-fix: ripro deve fallire. Post-fix: ripro deve passare.

### Step 9 — Logging strumentale (sezione `## 9. Logging strumentale`) **OBBLIGATORIO**
Tutti i piani DEVONO avere questa sezione. Convenzioni:

- **Gating:** `const DEBUG = process.env.HANDCONTROL_LOG_LEVEL === 'debug';` ad inizio file. Mai log incondizionati.
- **Prefisso:** `[bugNN-component]` (es. `[bug01-monitor]`, `[bug02-fsm]`, `[bug03-stt]`). Permette `grep "\[bug01-" devlog.txt` per estrarre solo l'evidenza di un bug.
- **Privacy invariant:** mai loggare contenuto utente sensibile (transcript, audio, PCM, path completi, URL completi, password). MUST-S-04 / MUST-S-05 / DEC-016. Solo metadata: dimensioni, conteggi, hash brevi (8 char), enum kind.
- **Verbosity:** un log per evento significativo (transition, gate hit, emit). Non ogni tick. Dove serve campionatura, usare `if (n % 50 === 0)` o simili.
- **Esempi pratici** in ciascun BUG-NN per `tick()`, `setSource`, gate hit, lifecycle events. Da copiare e adattare.
- **Cosa cercare durante il test:** elencare 3-5 pattern attesi nei log che indicano comportamento corretto vs anomalo.
- **Filtro estrazione:** terminare ogni sezione 9 con il comando `grep "\[bugNN-" devlog.txt > bugNN-evidence.txt`.
- **Cleanup:** documentare nello step finale (Step 6 / Verifica end-to-end) che i log temporanei vanno rimossi prima del merge in main, o resi permanenti SE forniscono valore osservabilità a regime (rare le seconde).

### Step 10 — Out of scope (sezione `## 10. Out of scope`)
- Cosa il piano NON copre, con riferimento ai BUG-NN correlati.

### Esecuzione e chiusura
1. **Esecuzione:** un piano alla volta. Mergeare prima in branch `bugfix/NN-short-slug`. Dopo la fix, aggiornare lo stato in questo README a "Risolto" e linkare il commit/PR.
2. **Chiusura:** quando AC tutti verdi e smoke manuale ok, spostare il file in `docs/debug/closed/` (creare la cartella la prima volta) e cambiare stato in indice a "Chiuso · {data}".
3. **Crashbook:** se il bug ha rivelato pattern ripetibili (es. tutto il control flow MOUSE è fragile), creare una decision in `docs/memory/DECISIONS.md` per documentare il principio per il futuro.

## Convenzioni

- Ogni piano è ortogonale agli altri (no dipendenze cross-file).
- Ogni piano include una sezione **"Logging strumentale"** con log mirati da attivare durante il test, gating su `process.env.HANDCONTROL_LOG_LEVEL === 'debug'`, da rimuovere dopo conferma fix.
- Privacy invariant: **mai loggare** transcript, audio, PCM, path completi, URL completi (vedi MUST-S-04 / MUST-S-05 / DEC-016).
- Quando un bug è chiuso: spostare il file in `docs/debug/closed/` e aggiornare l'indice.
