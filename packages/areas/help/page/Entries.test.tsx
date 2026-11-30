import { expect, test } from 'vite-plus/test';
import { matchingEntries } from './Entries.tsx';
import type { HelpEntry } from './Entries.tsx';
import { formattingLines, matchingLines } from './content.tsx';

const entry: HelpEntry = {
    id: 'example',
    signature: '{{example}}',
    description: 'Writes a message',
    category: 'Chat',
    order: 0,
    aliasOf: null,
    args: [
        {
            name: 'mode',
            description: 'Choose output',
            types: ['string'],
            optional: true,
            multiple: false,
            defaultValue: 'quiet',
        },
    ],
    aliases: [{ name: '{{demo}}', hidden: false }],
    returns: 'text',
    examples: [],
};
test('searches registry data by phrases, fuzzy terms, arguments and aliases', () => {
    for (const query of ['exmp', '"writes a message"', 'demo', 'mode', 'choose output', '{{example}}'])
        expect(matchingEntries([entry], query)).toEqual([entry]);
    expect(matchingEntries([entry], '"no phrase"')).toEqual([]);
    expect(matchingEntries([entry], 'mode missing')).toEqual([]);
});
test('searches translated formatting lines without rendering them', () => {
    const lines = formattingLines((text) => text);
    const selected = matchingLines(lines, 'italics');
    expect(selected).toHaveLength(2);
    expect(matchingLines(lines, 'no-such-text')).toEqual([]);
    expect(matchingLines(lines, '')).toHaveLength(lines.length);
});
