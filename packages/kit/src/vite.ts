import solid from '@solidjs/vite-plugin';
import type { Plugin } from 'vite';

// The build's half of the restricted JSX. App modules (`app`) compile with `moduleName: '@st/kit/compiled'`, which
// exports only what a tree of components compiles to, so a native element is a missing export; every other JSX module
// (the kit, old pages, tests) compiles as before. App modules may not import the renderer, nor interact's drawing
// packages; only `wire` may import @st/protocol/text-wire. An app `.tsx` names its JSX with JSX_PRAGMA, so a program
// holding both kinds of module (the composition root's) types each with its own JSX.

const RENDERERS = [
    /^@solidjs\/web(\/|$)/,
    /^solid-js\/web(\/|$)/,
    /^@pterror\/interact-(dom|solid|text|markdown|menus)(\/|$)/,
];
const TEXT_WIRE = /^@st\/protocol\/text-wire$/;

export const JSX_PRAGMA = '/** @jsxImportSource @st/kit */';

export type KitOptions = {
    /** App modules: compiled to kit components only. */
    readonly app: readonly RegExp[];
    /** The modules that may turn a wire Text back into a Text. */
    readonly wire?: readonly RegExp[];
};

const matches = (patterns: readonly RegExp[], id: string) => patterns.some((pattern) => pattern.test(id));

export function kitImports(options: KitOptions): Plugin {
    return {
        name: 'st:kit-imports',
        enforce: 'pre',
        resolveId(source, importer) {
            if (importer === undefined) return null;
            const file = importer.split('?')[0] ?? importer;
            if (TEXT_WIRE.test(source) && !matches(options.wire ?? [], file))
                this.error(`${file}: only the wire modules may import ${source}`);
            if (matches(options.app, file) && matches(RENDERERS, source))
                this.error(`${file}: app code draws with @st/kit, not ${source}`);
            return null;
        },
        transform(code, id) {
            const file = id.split('?')[0] ?? id;
            if (file.endsWith('.tsx') && matches(options.app, file) && !code.startsWith(JSX_PRAGMA))
                this.error(`${file}: an app module starts with ${JSX_PRAGMA}`);
            return null;
        },
    };
}

/** Solid's compiler for both kinds of module, and the import checks. */
export function kit(options: KitOptions): Plugin[] {
    const app = [...options.app];
    return [
        kitImports(options),
        ...solid({ exclude: app }),
        ...(app.length === 0 ? [] : solid({ include: app, solid: { moduleName: '@st/kit/compiled' } })),
    ];
}
