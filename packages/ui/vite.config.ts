/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig } from 'vite';
import { kit } from '@st/kit/vite';

export default defineConfig({
    base: '/ui/',
    // `app` lists the packages on the kit's JSX: none yet (each switches in its own change).
    plugins: [kit({ app: [], wire: [/\/packages\/page\/src\/client\.ts$/] })],
    resolve: { conditions: ['browser'] },
    test: {
        name: 'ui',
        environment: 'happy-dom',
        setupFiles: [path.resolve(import.meta.dirname, 'test/popovers.ts')],
        dir: path.resolve(import.meta.dirname, '..'),
        include: [
            '{ui,page}/{src,test}/**/*.test.{ts,tsx}',
            'features/*/page/**/*.test.{ts,tsx}',
            'kit/test/*.test.tsx',
        ],
        server: { deps: { inline: [/solid-js/, /@solidjs\//, /@pterror\/interact-(core|solid)/] } },
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        manifest: true,
        rolldownOptions: { input: 'src/main.tsx', preserveEntrySignatures: 'strict' },
    },
});
