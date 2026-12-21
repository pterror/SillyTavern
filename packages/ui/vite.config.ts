/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig } from 'vite';
import { kit } from '@st/kit/vite';

// The modules on the kit's JSX: the settings pages and the surfaces other features moved ahead of their pages. Their
// tests (`test/`) mount them from outside, as this package does, so they stay on Solid's JSX.
const APP = [
    /\/packages\/features\/(settings\/page|presets\/page|tabs\/page-kit|usage-stats\/page|help\/page|tags\/page|activations\/page|character-editor\/page|name-styles\/page|backgrounds\/page|personas\/page|recent-history\/page)\/(?!test\/)/,
];
// The modules that turn a wire Text back into a Text: the page's client, and this package's kit context.
const WIRE = [/\/packages\/page\/src\/client\.ts$/, /\/packages\/ui\/src\/kit-root\.tsx$/];

export default defineConfig({
    base: '/ui/',
    plugins: [kit({ app: APP, wire: WIRE })],
    resolve: { conditions: ['browser'] },
    test: {
        name: 'ui',
        environment: 'happy-dom',
        setupFiles: [
            path.resolve(import.meta.dirname, 'test/popovers.ts'),
            path.resolve(import.meta.dirname, 'test/kit-classes.ts'),
        ],
        dir: path.resolve(import.meta.dirname, '..'),
        include: [
            '{ui,page}/{src,test}/**/*.test.{ts,tsx}',
            'features/*/{page,page-kit,drawer}/**/*.test.{ts,tsx}',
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
