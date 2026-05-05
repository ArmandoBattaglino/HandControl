#!/usr/bin/env node
/* HandControl — Whisper model bootstrap (TASK #51 helper).
 *
 * Downloads the pinned ggml-base.bin (140 MB) into whisper-models/ and verifies
 * its SHA-256 against a baked-in value. Idempotent: if the file already exists
 * with the right hash, it is left alone.
 *
 * NOT wired into postinstall — the model is large and an offline install must
 * still be possible. Run manually:
 *
 *   npm run fetch-whisper
 *
 * Or, in MVP, the in-app Settings panel can trigger the download via the
 * `model:download` IPC channel (TASK #51 — wires to the same logic as this
 * script).
 *
 * Privacy + supply-chain: the model file is weights only — no user data flows
 * over the wire. Pinned hash from MUST-S-08; mismatch aborts download rather
 * than silently swap the model.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

// Default to base; override with `node scripts/fetch-whisper.mjs <name>`.
const arg = process.argv[2];
const MODEL_NAME = arg === 'tiny' || arg === 'small' || arg === 'base' ? arg : 'base';

const MODEL_URLS = {
  // BUG-03 Round 8i: tiny added — smaller model has lower stack pressure
  // inside whisper_init_state and is the recommended fallback when base
  // crashes the UtilityProcess on transcribe.
  tiny:  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin',
  base:  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
  small: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin',
};

// Canonical SHA-256 hashes for ggml-* whisper models. Mirrors
// `WHISPER_MODEL_HASHES` in `src/main/stt/STTService.ts` — both must move
// together. Until the dev runs this script once and bakes in the actual
// observed hash, both stay as `__PENDING__`.
const EXPECTED_SHA256 = {
  tiny:  'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21',
  base:  '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
  small: '__PENDING__',
};

const MIN_BYTES = {
  tiny:  50 * 1024 * 1024,    // ~75 MB; fail-safe lower bound 50 MB.
  base:  100 * 1024 * 1024,   // ~140 MB; fail-safe lower bound 100 MB.
  small: 350 * 1024 * 1024,   // ~466 MB; lower bound 350 MB.
};

const TARGET_PATH = join(REPO_ROOT, 'whisper-models', `ggml-${MODEL_NAME}.bin`);

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function downloadModel() {
  const url = MODEL_URLS[MODEL_NAME];
  console.log(`[fetch-whisper] downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `[fetch-whisper] download failed: HTTP ${res.status} ${res.statusText}`
    );
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < MIN_BYTES[MODEL_NAME]) {
    throw new Error(
      `[fetch-whisper] downloaded payload is suspiciously small (${buf.length} bytes); expected >= ${MIN_BYTES[MODEL_NAME]}`
    );
  }
  return buf;
}

async function main() {
  await mkdir(dirname(TARGET_PATH), { recursive: true });

  const expected = EXPECTED_SHA256[MODEL_NAME];

  if (await exists(TARGET_PATH)) {
    const existing = await readFile(TARGET_PATH);
    const existingHash = sha256Hex(existing);
    if (expected !== '__PENDING__' && existingHash === expected) {
      console.log(
        `[fetch-whisper] OK: ${TARGET_PATH} present, sha256=${existingHash} matches pinned value.`
      );
      return;
    }
    if (expected === '__PENDING__') {
      console.log(
        `[fetch-whisper] file present (sha256=${existingHash}) but pinned hash is __PENDING__; skipping re-download. Bake this hash into EXPECTED_SHA256[${MODEL_NAME}] (here AND in src/main/stt/STTService.ts WHISPER_MODEL_HASHES.${MODEL_NAME}) to enable verification.`
      );
      return;
    }
    console.warn(
      `[fetch-whisper] existing file hash ${existingHash} does NOT match pinned ${expected}; re-downloading.`
    );
  }

  const buf = await downloadModel();
  const hash = sha256Hex(buf);

  if (expected !== '__PENDING__' && hash !== expected) {
    throw new Error(
      `[fetch-whisper] HASH MISMATCH on fresh download.\n  expected: ${expected}\n  got:      ${hash}\nThe upstream asset may have changed. Refusing to write — investigate before updating EXPECTED_SHA256.`
    );
  }

  await writeFile(TARGET_PATH, buf);
  console.log(
    `[fetch-whisper] wrote ${TARGET_PATH} (${buf.length} bytes, sha256=${hash})`
  );

  if (expected === '__PENDING__') {
    console.log(
      `\n[fetch-whisper] FIRST RUN — bake this hash into EXPECTED_SHA256[${MODEL_NAME}] (and the matching constant in src/main/stt/STTService.ts):\n  ${hash}\n`
    );
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
