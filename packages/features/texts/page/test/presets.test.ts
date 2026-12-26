import { textString } from '@st/protocol/text';
import { expect, test } from 'vite-plus/test';
import { cleanups, removeItalics, typographyToAscii } from '../presets.ts';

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
])('italics are removed: %s', (source, expected) => {
    expect(removeItalics(source)).toBe(expected);
});

test('typography becomes plain characters outside code and addresses', () => {
    expect(typographyToAscii('“Hi” ‘there’ — «a» 「b」 『c』 ＂d＂ wait… `“code”` https://x.com/a—b')).toBe(
        '"Hi" \'there\' - "a" "b" "c" "d" wait... `“code”` https://x.com/a—b',
    );
});

const run = (name: string, source: string, characterName?: string) =>
    cleanups(textString)
        .find((each) => each.name === name)
        ?.run(source, { characterName });

test.each([
    ['Replace Smart Quotes', 'it’s “x” ‘y’ «z»', 'it\'s "x" \'y\' "z"'],
    ['Remove W++', '[Personality("kind" + "brave")]', 'Personality: kind, brave'],
    ['Strip Empty Lines', 'a\n\nb', 'a\nb'],
    ['Remove Horizontal Rules', 'a\n---\nb', 'a\nb'],
    ['Replace Name With {{char}}', 'Anna likes Annabel and anna.', '{{char}} likes Annabel and {{char}}.'],
    [
        'Clean up character definitions (all of the below, in order)',
        '  [Character("Anna")]\n{{char}}\'s_hair_color: red;\n\n\n\nspecies: human\nShe says “hi” — often.  ',
        'Name: {{char}}\nHair color: Red\n\nShe says "hi" - often.',
    ],
])('%s', (name, source, expected) => {
    expect(run(name, source, 'Anna')).toBe(expected);
});

test('each cleanup has its own id, which lists of presets keep', () => {
    const ids = cleanups(textString).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith('builtin:'))).toBe(true);
});
