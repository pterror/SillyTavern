import { expect, test } from 'vite-plus/test';
import { type Data, holesOf, isText, keyOf, segmentsOf, text, textString } from './text.js';
import { fromWire } from './text-wire.js';

const model = 'GPT' as Data;

test('the key is the template with holes numbered', () => {
    const made = text`Connected: ${model} (${3} tokens)`;
    expect(keyOf(made)).toBe('Connected: ${0} (${1} tokens)');
    expect(holesOf(made)).toEqual(['GPT', 3]);
    expect(isText(made)).toBe(true);
    expect(Object.isFrozen(made)).toBe(true);
});

test('only a tagged template makes a Text', () => {
    expect(() => text(['Save'] as unknown as TemplateStringsArray)).toThrow(TypeError);
    expect(() => text(Object.freeze(['Save']) as unknown as TemplateStringsArray)).toThrow(TypeError);
    expect(() => text`${{} as unknown as Data}`).toThrow(TypeError);
    expect(isText('Save')).toBe(false);
    expect(isText({ key: 'Save' })).toBe(false);
});

test('textString translates by key, fills holes and drops marks', () => {
    const inner = text`*${model}*`;
    const outer = text`Use ${inner} with [keys:chat.send], or \`/send\``;
    expect(textString(outer)).toBe('Use GPT with , or /send');
    const translated = textString(outer, {
        translate: (key) =>
            key === 'Use ${0} with [keys:chat.send], or `/send`' ? 'Nimm ${0} mit [keys:chat.send]' : undefined,
        keys: (command) => (command === 'chat.send' ? 'Ctrl+Enter' : '?'),
    });
    expect(translated).toBe('Nimm GPT mit Ctrl+Enter');
    expect(textString(text`${1234.5} items`, { number: (n) => n.toLocaleString('de-DE') })).toBe('1.234,5 items');
});

test('segmentsOf reads marks only where they are well formed', () => {
    expect(segmentsOf('a * b * c')).toEqual([{ plain: 'a * b * c' }]);
    expect(segmentsOf('**')).toEqual([{ plain: '**' }]);
    expect(segmentsOf('see *this ${0}* now')).toEqual([
        { plain: 'see ' },
        { emphasis: [{ plain: 'this ' }, { hole: 0 }] },
        { plain: ' now' },
    ]);
    expect(segmentsOf('`x` [keys:a.b]')).toEqual([{ code: [{ plain: 'x' }] }, { plain: ' ' }, { keys: 'a.b' }]);
    expect(segmentsOf('`` ```text``` `` and `` `x` ``')).toEqual([
        { code: [{ plain: '```text```' }] },
        { plain: ' and ' },
        { code: [{ plain: '`x`' }] },
    ]);
});

test('a Text travels as { text, holes } and comes back the same', () => {
    const made = text`Already bound to "${text`Save ${2}`}".`;
    const json = JSON.parse(JSON.stringify(made)) as unknown;
    expect(json).toEqual({ text: 'Already bound to "${0}".', holes: [{ text: 'Save ${0}', holes: [2] }] });
    const back = fromWire(json);
    expect(keyOf(back)).toBe(keyOf(made));
    expect(textString(back)).toBe('Already bound to "Save 2".');
    expect(() => fromWire({ text: 'a ${1}', holes: [1] })).toThrow(TypeError);
    expect(() => fromWire({ text: 'a ${0}', holes: [] })).toThrow(TypeError);
    expect(() => fromWire('a')).toThrow(TypeError);
});
