import { defineConfig } from 'vite-plus';

export default defineConfig({
    test: {
        globalSetup: ['../../util/vitest-run-root.js'],
        include: ['vitest-*.fixture.js'],
        root: import.meta.dirname,
    },
});
