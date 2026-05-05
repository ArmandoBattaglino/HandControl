#!/usr/bin/env node
/* HandControl — MediaPipe asset bootstrap (TASK #7).
 *
 * Downloads the pinned `hand_landmarker.task` (float16 v1, ~7.5 MB) into
 * assets/mediapipe/ and verifies its SHA-256 against a baked-in value. Idempotent:
 * if the file already exists with the right hash, it is left alone.
 *
 * Wired into `postinstall` so a fresh `git clone && npm install` produces a
 * tree ready for `npm run build:renderer` with no manual steps.
 *
 * Privacy + supply-chain note: this is the ONLY runtime asset HandControl pulls
 * over the network and only at install time. PRD §9 MUST-S-10 forbids any
 * runtime CDN; CSP `connect-src 'self'` enforces it for the renderer.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const TARGET_PATH = join(REPO_ROOT, 'assets', 'mediapipe', 'hand_landmarker.task');

// Pinned SHA-256 of the float16/1 hand_landmarker.task asset. Subsequent runs
// verify integrity against this value; mismatch aborts the install rather than
// silently swap the model.
const EXPECTED_SHA256 =
  'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';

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
  console.log(`[fetch-mediapipe] downloading ${MODEL_URL}`);
  const res = await fetch(MODEL_URL);
  if (!res.ok) {
    throw new Error(
      `[fetch-mediapipe] download failed: HTTP ${res.status} ${res.statusText}`
    );
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1_000_000) {
    throw new Error(
      `[fetch-mediapipe] downloaded payload is suspiciously small (${buf.length} bytes); expected ~7.5 MB`
    );
  }
  return buf;
}

async function main() {
  await mkdir(dirname(TARGET_PATH), { recursive: true });

  if (await exists(TARGET_PATH)) {
    const existing = await readFile(TARGET_PATH);
    const existingHash = sha256Hex(existing);
    if (EXPECTED_SHA256 !== '__PENDING__' && existingHash === EXPECTED_SHA256) {
      console.log(
        `[fetch-mediapipe] OK: ${TARGET_PATH} present, sha256=${existingHash} matches pinned value.`
      );
      return;
    }
    if (EXPECTED_SHA256 === '__PENDING__') {
      console.log(
        `[fetch-mediapipe] file present (sha256=${existingHash}) but pinned hash is __PENDING__; skipping re-download. Bake this hash into EXPECTED_SHA256 to enable verification.`
      );
      return;
    }
    console.warn(
      `[fetch-mediapipe] existing file hash ${existingHash} does NOT match pinned ${EXPECTED_SHA256}; re-downloading.`
    );
  }

  const buf = await downloadModel();
  const hash = sha256Hex(buf);

  if (EXPECTED_SHA256 !== '__PENDING__' && hash !== EXPECTED_SHA256) {
    throw new Error(
      `[fetch-mediapipe] HASH MISMATCH on fresh download.\n  expected: ${EXPECTED_SHA256}\n  got:      ${hash}\nThe upstream asset may have changed. Refusing to write — investigate before updating EXPECTED_SHA256.`
    );
  }

  await writeFile(TARGET_PATH, buf);
  console.log(
    `[fetch-mediapipe] wrote ${TARGET_PATH} (${buf.length} bytes, sha256=${hash})`
  );

  if (EXPECTED_SHA256 === '__PENDING__') {
    console.log(
      `\n[fetch-mediapipe] FIRST RUN — bake this hash into EXPECTED_SHA256 in scripts/fetch-mediapipe.mjs:\n  ${hash}\n`
    );
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
