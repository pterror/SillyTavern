import path from 'node:path';
import ts from 'typescript';
import { build } from 'vite';
import { describe, expect, test } from 'vite-plus/test';
import { kit } from '../src/vite.ts';

// §10 of the kit's design: each forbidden case in app code fails the type check or the build. Fixtures are in
// fixtures/app, compiled as an app package is (tsconfig.app.json, the kit's Vite plugins).

const APP = path.join(import.meta.dirname, 'fixtures/app');

// Per fixture file, and the program's other files: the kit's own sources must not be compiled as app code.
function diagnostics(): { found: Map<string, string[]>; elsewhere: string[] } {
    const config = ts.getParsedCommandLineOfConfigFile(
        path.join(APP, 'tsconfig.json'),
        {},
        {
            ...ts.sys,
            onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
                throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
            },
        },
    )!;
    const program = ts.createProgram(config.fileNames, config.options);
    const found = new Map<string, string[]>();
    for (const file of config.fileNames) {
        const source = program.getSourceFile(file)!;
        const all = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        found.set(
            path.basename(file),
            all.map((diagnostic) => `TS${diagnostic.code}`),
        );
    }
    const elsewhere = program
        .getSourceFiles()
        .filter((source) => !config.fileNames.includes(source.fileName) && !source.isDeclarationFile)
        .flatMap((source) => program.getSemanticDiagnostics(source))
        .map((diagnostic) => `${path.relative(APP, diagnostic.file?.fileName ?? '')}: TS${diagnostic.code}`);
    return { found, elsewhere };
}

describe('types', () => {
    const { found, elsewhere } = diagnostics();
    test.each([
        ['element.tsx', 'TS2339'],
        ['string-child.tsx', 'TS2747'],
        ['string-label.tsx', 'TS2322'],
        ['class.tsx', 'TS2322'],
        ['ref.tsx', 'TS2322'],
        ['document.ts', 'TS2584'],
        ['renderer.tsx', 'TS2305'],
        ['text-wire.ts', 'TS2305'],
        ['untranslated-hole.ts', 'TS2345'],
    ])('%s fails with %s', (file, code) => {
        expect(found.get(file)).toContain(code);
    });
    test('good.tsx type-checks', () => {
        expect(found.get('good.tsx')).toEqual([]);
    });
    test('no-pragma.tsx type-checks: its tsconfig names the JSX; only the build asks for the pragma', () => {
        expect(found.get('no-pragma.tsx')).toEqual([]);
    });
    test('the kit reaches app code only through its DOM-free declarations', () => {
        expect(elsewhere).toEqual([]);
    });
});

async function built(file: string): Promise<string | null> {
    try {
        await build({
            configFile: false,
            logLevel: 'silent',
            root: APP,
            plugins: [kit({ app: [/\/test\/fixtures\/app\//] })],
            build: { write: false, rolldownOptions: { input: path.join(APP, file) } },
        });
        return null;
    } catch (error) {
        return String(error);
    }
}

describe('build', () => {
    test.each([
        ['element.tsx', '"template" is not exported'],
        ['ref.tsx', '"applyRef" is not exported'],
        ['renderer.tsx', 'app code draws with @st/kit, not @solidjs/web'],
        ['text-wire.ts', 'only the wire modules may import @st/protocol/text-wire'],
        ['no-pragma.tsx', 'an app module starts with /** @jsxImportSource @st/kit */'],
    ])('%s fails: %s', async (file, message) => {
        expect(await built(file)).toContain(message);
    });
    test('good.tsx builds', async () => {
        expect(await built('good.tsx')).toBeNull();
    });
});
