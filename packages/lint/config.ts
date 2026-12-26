import path from 'node:path';
import type { OxlintConfig } from 'vite-plus/lint';

const PAGE_BANNED_GLOBALS = [
    { name: '$', message: 'No jQuery in packages/.' },
    { name: 'jQuery', message: 'No jQuery in packages/.' },
    { name: 'fetch', message: 'Only the connection talks to the server; send an action.' },
    { name: 'EventSource', message: 'Only the connection talks to the server.' },
    { name: 'XMLHttpRequest', message: 'Only the connection talks to the server.' },
    { name: 'WebSocket', message: 'Only the connection talks to the server.' },
    { name: 'setTimeout', message: "No timers; wait for the server's answer or push." },
    { name: 'setInterval', message: "No timers; wait for the server's answer or push." },
    { name: 'localStorage', message: 'Keep state on the server, device state included.' },
    { name: 'sessionStorage', message: 'Keep state on the server.' },
];

const STORAGE_AND_JQUERY = new Set(['$', 'jQuery', 'localStorage', 'sessionStorage']);

export const lintConfig = {
    plugins: ['typescript', 'import'],
    jsPlugins: [path.join(import.meta.dirname, 'index.ts')],
    ignorePatterns: ['**/dist/**'],
    options: { typeAware: true, typeCheck: true },
    rules: {
        'st/declared-imports': 'error',
        'import/no-cycle': 'error',
        'typescript/strict-boolean-expressions': [
            'error',
            { allowString: false, allowNumber: false, allowNullableObject: true },
        ],
        'typescript/no-unnecessary-condition': 'error',
        'typescript/switch-exhaustiveness-check': 'error',
        'typescript/restrict-template-expressions': 'error',
        'typescript/no-floating-promises': 'error',
        'typescript/no-misused-promises': 'error',
        'typescript/no-confusing-void-expression': ['error', { ignoreVoidReturningFunctions: true }],
        'typescript/consistent-type-imports': 'error',
        eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
    overrides: [
        {
            files: [
                'packages/ui/**',
                'packages/page/**',
                'packages/features/*/page/**',
                'packages/lint/fixtures/page/**',
            ],
            rules: {
                'st/props-read-in-place': 'error',
                'st/no-html-strings': 'error',
                'st/no-module-state': 'error',
                'no-restricted-globals': ['error', ...PAGE_BANNED_GLOBALS],
            },
        },
        {
            files: ['packages/ui/test/**', 'packages/page/test/**', 'packages/features/*/page/**/*.test.{ts,tsx}'],
            rules: { 'no-restricted-globals': 'off' },
        },
        // The page loads these unbundled, by repository path. settings-index.js imports every `settings.js`; each
        // `settings.js` imports only setting.js (checked by scripts/settings-index.mjs), which imports only
        // @st/protocol's text.js.
        {
            files: [
                'packages/features/settings/settings-index.js',
                'packages/features/settings/setting.js',
                'packages/features/*/settings.js',
            ],
            rules: { 'st/declared-imports': 'off' },
        },
        // The page's start: requests, and what the browser keeps for the tab and the device, before the connection.
        {
            files: ['packages/page/src/{session,device,translation}.ts'],
            rules: { 'no-restricted-globals': 'off' },
        },
        {
            files: ['packages/page/src/{connection,connection-notices,quiet}.ts'],
            rules: {
                'no-restricted-globals': [
                    'error',
                    ...PAGE_BANNED_GLOBALS.filter((ban) => STORAGE_AND_JQUERY.has(ban.name)),
                ],
            },
        },
    ],
} satisfies OxlintConfig;

export const FIXTURES = 'packages/lint/fixtures/**';
