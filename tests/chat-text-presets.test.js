import { describe, test, expect, jest, beforeAll, mock } from 'bun:test';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.window = /** @type {any} */ (window);
globalThis.document = /** @type {any} */ (window.document);

mock.module('../public/lib.js', async () => {
    const { default: createDOMPurify } = await import('dompurify');
    const { default: css } = await import('@adobe/css-tools');
    const { default: hljs } = await import('highlight.js');
    const { viewer } = await import('@pterror/interact-text/viewer');
    const { GFM, parser: markdownParser } = await import('@lezer/markdown');
    const { parseMixed } = await import('@lezer/common');
    const { parser: htmlParser } = await import('@lezer/html');
    const { definitionOf, gfmRules, htmlRules, markdownRules } = await import('@pterror/interact-markdown/rules');
    return { DOMPurify: createDOMPurify(/** @type {any} */ (window)), css, hljs, viewer, markdownParser, GFM, htmlParser, parseMixed, markdownRules, gfmRules, htmlRules, definitionOf };
});
mock.module('../public/scripts/i18n.js', () => ({ t: (strings, ...values) => String.raw({ raw: strings }, ...values) }));

/** @type {typeof import('../public/scripts/chat-text/presets.js')} */
let presets;

beforeAll(async () => {
    presets = await import('../public/scripts/chat-text/presets.js');
});

describe('removeItalics', () => {
    test.each([
        ['*a*', 'a'],
        ['_a_', 'a'],
        ['**a**', '**a**'],
        ['***a***', '***a***'],
        ['*__a__*', '*__a__*'],
        ['___a___', '___a___'],
        ['***a** b*', '**a** b'],
        ['*a **b***', 'a **b**'],
        ['x *y* `*code*` z', 'x y `*code*` z'],
        ['see https://x.com/*a*_b_ ok', 'see https://x.com/*a*_b_ ok'],
        ['a * b * c', 'a * b * c'],
    ])('%s', (input, expected) => {
        expect(presets.removeItalics(input)).toBe(expected);
    });
});

describe('typographyToAscii', () => {
    test('replaces quotes, dashes and ellipses outside code and URLs', () => {
        expect(presets.typographyToAscii('“Hi” ‘there’ — «a» 「b」 『c』 ＂d＂ wait… `“code”` https://x.com/a—b'))
            .toBe('"Hi" \'there\' - "a" "b" "c" "d" wait... `“code”` https://x.com/a—b');
    });
});

describe('builtinPresets', () => {
    const run = (/** @type {string} */ name, /** @type {string} */ text, context = {}) => {
        const preset = presets.builtinPresets().find(p => p.name === name);
        return preset.run(text, context);
    };

    test('Replace Smart Quotes replaces all smart quotes', () => {
        expect(run('Replace Smart Quotes', 'it’s “x” ‘y’ «z»')).toBe('it\'s "x" \'y\' "z"');
    });

    test('Remove W++ turns W++ into a plain field', () => {
        expect(run('Remove W++', '[Personality("kind" + "brave")]')).toBe('Personality: kind, brave');
    });

    test('Replace Name With {{char}} replaces whole-word characterName', () => {
        expect(run('Replace Name With {{char}}', 'Anna likes Annabel and anna.', { characterName: 'Anna' })).toBe('{{char}} likes Annabel and {{char}}.');
    });

    test('Strip Empty Lines and Remove Horizontal Rules drop lines', () => {
        expect(run('Strip Empty Lines', 'a\n\nb')).toBe('a\nb');
        expect(run('Remove Horizontal Rules', 'a\n---\nb')).toBe('a\nb');
    });

    test('Clean up character definitions runs every processor in order', () => {
        const text = '  [Character("Anna")]\n{{char}}\'s_hair_color: red;\n\n\n\nspecies: human\nShe says “hi” — often.  ';
        expect(run('Clean up character definitions (all of the below, in order)', text, { characterName: 'Anna' }))
            .toBe('Name: {{char}}\nHair color: Red\n\nShe says "hi" - often.');
    });

    test('gives every built-in a unique id', () => {
        const ids = presets.builtinPresets().map(p => p.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.every(id => id.startsWith('builtin:'))).toBe(true);
    });
});
