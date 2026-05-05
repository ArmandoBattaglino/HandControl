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
    'bin/**',
    'package.json',
  ],
  asar: true,
  asarUnpack: [
    'node_modules/@nut-tree-fork/**',
    'dist/renderer/mp/**',
    'whisper-models/**',
    // BUG-03 Round 9: STT engine is now whisper-cli.exe + DLLs spawned as
    // a child process. They must live on disk (not inside app.asar) so
    // child_process.spawn can find/execute them.
    'bin/**',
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
