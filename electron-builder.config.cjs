/* electron-builder config — portable Win-x64 .exe (DEC-018, ARCHITECTURE.md §packaging).
 *
 * asarUnpack is mandatory for native bindings (.node files cannot be dlopen'd
 * from inside app.asar) and for MediaPipe wasm + whisper models (streaming
 * compile / model file reads need a real on-disk path).
 */
module.exports = {
  appId: 'com.handcontrol.app',
  productName: 'HandControl',
  directories: {
    output: 'release',
  },
  files: [
    'dist/**',
    'package.json',
  ],
  asar: true,
  asarUnpack: [
    'node_modules/@nut-tree-fork/**',
    'node_modules/smart-whisper/**',
    'dist/renderer/mp/**',
    'whisper-models/**',
    // BUG-03 (Step 4): the whisper Worker thread entry point must live on
    // disk — node:worker_threads cannot load a script from inside app.asar.
    'dist/main/whisper-worker.js',
    'dist/main/whisper-worker.js.map',
  ],
  win: {
    target: [
      { target: 'portable', arch: ['x64'] },
    ],
    artifactName: 'HandControl-${version}-portable.exe',
  },
  portable: {
    artifactName: 'HandControl-${version}-portable.exe',
  },
};
