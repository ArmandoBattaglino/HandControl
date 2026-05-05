#!/usr/bin/env node
/* HandControl — whisper-cli.exe bootstrap (BUG-03 Round 9).
 *
 * Downloads the official whisper.cpp Windows x64 release zip, extracts the
 * 5 files we need (whisper-cli.exe + 4 DLLs), pins their location at
 * ./bin/. Verifies SHA-256 of whisper-cli.exe against the pinned value.
 *
 * Uses PowerShell's Expand-Archive (built-in on Windows; this is a Windows-
 * only feature so the platform check is fine). NOT wired into postinstall.
 *
 *   npm run fetch-whisper-bin
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, access, rm, copyFile, readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TARGET_DIR = join(REPO_ROOT, 'bin');

const RELEASE_TAG = 'v1.8.4';
const ASSET = 'whisper-bin-x64.zip';
const URL = `https://github.com/ggerganov/whisper.cpp/releases/download/${RELEASE_TAG}/${ASSET}`;

const NEEDED_FILES = [
  'whisper-cli.exe',
  'whisper.dll',
  'ggml.dll',
  'ggml-base.dll',
  'ggml-cpu.dll',
];

const EXPECTED_BIN_SHA256 = 'd4c598cf97de103f888d1a53b8abddc85bf27ab752f785ca69318cedc8a2cf64';

function sha256Hex(buf) { return createHash('sha256').update(buf).digest('hex'); }

async function exists(p) { try { await access(p); return true; } catch { return false; } }

async function powershellExpandArchive(zipPath, dstDir) {
  return new Promise((res, rej) => {
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${dstDir}' -Force`,
    ], { stdio: 'inherit' });
    ps.on('exit', (code) => code === 0 ? res() : rej(new Error('powershell exit ' + code)));
    ps.on('error', rej);
  });
}

async function findFileRecursive(dir, filename) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const found = await findFileRecursive(p, filename);
      if (found) return found;
    } else if (e.name === filename) {
      return p;
    }
  }
  return null;
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('[fetch-whisper-bin] this script supports Windows only (matches HandControl Windows-only target).');
  }
  await mkdir(TARGET_DIR, { recursive: true });

  const cliPath = join(TARGET_DIR, 'whisper-cli.exe');
  if (await exists(cliPath)) {
    const cur = await readFile(cliPath);
    const curHash = sha256Hex(cur);
    if (EXPECTED_BIN_SHA256 !== '__PENDING__' && curHash === EXPECTED_BIN_SHA256) {
      console.log(`[fetch-whisper-bin] OK: ${cliPath} present, sha256 matches.`);
      return;
    }
    console.warn(`[fetch-whisper-bin] existing whisper-cli.exe sha256=${curHash} does NOT match pinned ${EXPECTED_BIN_SHA256}; re-downloading.`);
  }

  console.log(`[fetch-whisper-bin] downloading ${URL}`);
  const res = await fetch(URL);
  if (!res.ok) {
    throw new Error(`[fetch-whisper-bin] download failed: HTTP ${res.status} ${res.statusText}`);
  }
  const zipBytes = Buffer.from(await res.arrayBuffer());
  console.log(`[fetch-whisper-bin] downloaded ${zipBytes.length} bytes`);

  const tmpZip = join(tmpdir(), `handcontrol-whisper-${Date.now()}.zip`);
  const tmpExtract = join(tmpdir(), `handcontrol-whisper-extract-${Date.now()}`);
  await writeFile(tmpZip, zipBytes);
  await mkdir(tmpExtract, { recursive: true });
  await powershellExpandArchive(tmpZip, tmpExtract);

  let extracted = 0;
  for (const want of NEEDED_FILES) {
    const src = await findFileRecursive(tmpExtract, want);
    if (!src) {
      throw new Error(`[fetch-whisper-bin] expected file ${want} not found in extracted zip`);
    }
    await copyFile(src, join(TARGET_DIR, want));
    extracted++;
  }
  await rm(tmpZip, { force: true });
  await rm(tmpExtract, { recursive: true, force: true });

  const cliBytes = await readFile(cliPath);
  const cliHash = sha256Hex(cliBytes);
  if (EXPECTED_BIN_SHA256 !== '__PENDING__' && cliHash !== EXPECTED_BIN_SHA256) {
    await rm(cliPath, { force: true });
    throw new Error(`[fetch-whisper-bin] HASH MISMATCH. expected ${EXPECTED_BIN_SHA256}, got ${cliHash}.`);
  }
  console.log(`[fetch-whisper-bin] extracted ${extracted} files into ${TARGET_DIR}`);
  console.log(`[fetch-whisper-bin] whisper-cli.exe sha256=${cliHash}`);
  if (EXPECTED_BIN_SHA256 === '__PENDING__') {
    console.log(`\n[fetch-whisper-bin] FIRST RUN — bake this hash into EXPECTED_BIN_SHA256 + WHISPER_BIN_HASH in src/main/stt/STTService.ts:\n  ${cliHash}\n`);
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
