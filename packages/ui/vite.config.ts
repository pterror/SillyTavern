/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';

export default defineConfig({
    base: '/ui/',
    plugins: [solid()],
    resolve: { conditions: ['browser'] },
    test: {
        name: 'ui',
        environment: 'happy-dom',
        setupFiles: [path.resolve(import.meta.dirname, 'test/popovers.ts')],
        dir: path.resolve(import.meta.dirname, '..'),
        include: ['{ui,page}/{src,test}/**/*.test.{ts,tsx}', 'features/*/page/**/*.test.{ts,tsx}'],
        server: { deps: { inline: [/solid-js/, /@solidjs\//, /@pterror\/interact-(core|solid)/] } },
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        manifest: true,
        rolldownOptions: { input: 'src/main.tsx', preserveEntrySignatures: 'strict' },
    },
});
