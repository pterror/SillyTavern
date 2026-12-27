import { defineConfig } from 'vite-plus';
import { FIXTURES, lintConfig } from './packages/lint/config.ts';

// App code that must fail the type check or the build (packages/kit/test/checks.test.ts).
const KIT_FIXTURES = 'packages/kit/test/fixtures/**';

// Static checks for the packages (`vp check packages`): the old code keeps its own eslint/tsc setup until it's gone.
export default defineConfig({
    lint: { ...lintConfig, ignorePatterns: [...lintConfig.ignorePatterns, FIXTURES, KIT_FIXTURES] },
    fmt: { singleQuote: true, tabWidth: 4, printWidth: 120, ignorePatterns: [FIXTURES, KIT_FIXTURES] },
    test: {
        globalSetup: ['tests/util/vitest-run-root.js'],
        projects: [
            'packages/ui/vite.config.ts',
            {
                extends: false,
                test: {
                    name: 'node',
                    include: ['packages/**/*.test.ts'],
                    exclude: [
                        'packages/{ui,page}/**',
                        'packages/features/*/{page,page-kit,world-info}/**',
                        '**/node_modules/**',
                    ],
                },
            },
        ],
    },
});
