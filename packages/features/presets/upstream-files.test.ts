import { readFileSync, readdirSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import type { ImportKind } from './protocol.ts';
import { upstreamPartsOf } from './upstream-files.ts';

const CONTENT = new URL('../../../default/content/', import.meta.url);
const FOLDERS: Record<string, ImportKind> = {
    'presets/instruct': 'instruct',
    'presets/context': 'context',
    'presets/sysprompt': 'sysprompt',
    'presets/reasoning': 'reasoning',
    'presets/textgen': 'preset',
    'presets/openai': 'openai',
    'presets/novel': 'novel',
    'presets/kobold': 'kobold',
    themes: 'theme',
};

test.each(Object.entries(FOLDERS))('tells every bundled file in %s apart', (folder, kind) => {
    const at = new URL(`${folder}/`, CONTENT);
    for (const file of readdirSync(at)) {
        const parts = upstreamPartsOf(JSON.parse(readFileSync(new URL(file, at), 'utf8')), file);
        expect(
            parts.map((part) => part.kind),
            file,
        ).toEqual([kind]);
    }
});

test('names a preset by its file where the file holds no name, without what file names can’t have', () => {
    const sampling = { temp: 1, top_p: 0.9 };
    expect(upstreamPartsOf(sampling, 'Calm.json')[0]?.name).toBe('Calm');
    expect(upstreamPartsOf({ ...sampling, name: 'A/B' }, 'Calm.json')[0]?.name).toBe('A_B');
    expect(upstreamPartsOf({ story_string: '{{description}}' }, 'Old.json')).toMatchObject([
        { kind: 'context', name: 'Old' },
    ]);
});

test('finds the parts of a file holding several', () => {
    const file = {
        instruct: { name: 'I', input_sequence: 'a', output_sequence: 'b' },
        context: { name: 'C', story_string: '{{description}}' },
        preset: { temp: 1, top_p: 1 },
        srw: { value: 'x', show: true },
    };
    expect(upstreamPartsOf(file, 'All.json').map(({ kind, name }) => [kind, name])).toEqual([
        ['instruct', 'I'],
        ['context', 'C'],
        ['preset', 'All'],
    ]);
});

test('finds nothing in other files', () => {
    for (const other of [null, 3, [], {}, { name: 'Aria', description: 'A ranger.' }, { entries: {} }])
        expect(upstreamPartsOf(other, 'x.json')).toEqual([]);
});
