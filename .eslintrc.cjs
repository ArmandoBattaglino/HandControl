/* HandControl ESLint config.
 *
 * Enforces two architectural firewalls (per ARCHITECTURE.md §8.1, §8.2):
 *   - Only src/main/os/OSController.ts may import @nut-tree-fork/nut-js.
 *   - Only src/main/stt/STTService.ts may import smart-whisper.
 * Plus a privacy guard (per CLAUDE.md / MUST-S-05): never console.log identifiers
 * named `transcript`, `pcm`, or `audio`.
 */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    project: false,
  },
  plugins: ['@typescript-eslint'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
  ],
  env: {
    node: true,
    browser: true,
    es2022: true,
  },
  ignorePatterns: ['dist/', 'release/', 'node_modules/', '*.cjs', '*.mjs'],
  rules: {
    'no-restricted-imports': ['error', {
      paths: [
        {
          name: '@nut-tree-fork/nut-js',
          message: 'Only OSController may import nut-js. Use OSController API instead.',
        },
        {
          name: 'smart-whisper',
          message: 'Only STTService may import smart-whisper. Use STTService API instead.',
        },
        {
          name: 'electron',
          importNames: ['ipcRenderer'],
          message: 'ipcRenderer may only be imported in src/preload/**. Use window.handcontrol.* in renderer code.',
        },
      ],
    }],
    'no-restricted-syntax': ['error',
      {
        selector: "CallExpression[callee.object.name='console'][callee.property.name='log'] Identifier[name='transcript']",
        message: 'Do not console.log `transcript` (privacy: MUST-S-05).',
      },
      {
        selector: "CallExpression[callee.object.name='console'][callee.property.name='log'] Identifier[name='pcm']",
        message: 'Do not console.log `pcm` (privacy: MUST-S-05).',
      },
      {
        selector: "CallExpression[callee.object.name='console'][callee.property.name='log'] Identifier[name='audio']",
        message: 'Do not console.log `audio` (privacy: MUST-S-05).',
      },
    ],
    '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    '@typescript-eslint/no-explicit-any': 'warn',
  },
  overrides: [
    {
      files: ['src/main/os/OSController.ts'],
      rules: {
        'no-restricted-imports': ['error', {
          paths: [
            {
              name: 'smart-whisper',
              message: 'Only STTService may import smart-whisper.',
            },
            {
              name: 'electron',
              importNames: ['ipcRenderer'],
              message: 'ipcRenderer may only be imported in src/preload/**.',
            },
          ],
        }],
      },
    },
    {
      files: ['src/main/stt/STTService.ts'],
      rules: {
        'no-restricted-imports': ['error', {
          paths: [
            {
              name: '@nut-tree-fork/nut-js',
              message: 'Only OSController may import nut-js.',
            },
            {
              name: 'electron',
              importNames: ['ipcRenderer'],
              message: 'ipcRenderer may only be imported in src/preload/**.',
            },
          ],
        }],
      },
    },
    {
      // Preload is the sole legitimate `ipcRenderer` consumer (MUST-S-03).
      // Keep the nut-js + smart-whisper firewalls active here too — only the
      // ipcRenderer restriction is lifted.
      files: ['src/preload/**/*.ts'],
      rules: {
        'no-restricted-imports': ['error', {
          paths: [
            {
              name: '@nut-tree-fork/nut-js',
              message: 'Only OSController may import nut-js.',
            },
            {
              name: 'smart-whisper',
              message: 'Only STTService may import smart-whisper.',
            },
          ],
        }],
      },
    },
  ],
};
