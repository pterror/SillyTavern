import { expect, test } from 'vite-plus/test';
import { matchingEntries } from './Entries.tsx';
import type { HelpEntry } from './Entries.tsx';
import { formattingLines, matchingLines } from './content.tsx';

const entry: HelpEntry = {
    id: 'example',
    signature: '/example',
    description: 'Writes a message',
    html: null,
    category: 'Chat',
    order: 0,
    aliasOf: null,
    rawQuotes: false,
    args: [
        {
            name: 'mode',
            description: 'Choose output',
            html: null,
            types: ['string'],
            values: ['quiet'],
            optional: true,
            multiple: false,
            defaultValue: 'quiet',
        },
    ],
    aliases: [{ name: '/demo', hidden: false }],
    returns: 'text',
    examples: [],
};
test('registry search uses data, supports quoted phrases and fuzzy terms, and searches arguments and aliases', () => {
    for (const query of ['exmp', '"writes a message"', 'demo', 'quiet', 'choose output', '{{example}}'])
        expect(matchingEntries([entry], query)).toEqual([entry]);
    expect(matchingEntries([entry], '"no phrase"')).toEqual([]);
    expect(matchingEntries([entry], 'quiet missing')).toEqual([]);
});
test('translated formatting lines are searched without rendering or removing elements', () => {
    const lines = formattingLines((text) => text);
    const selected = matchingLines(lines, 'italics');
    expect(selected).toHaveLength(2);
    expect(matchingLines(lines, 'no-such-text')).toEqual([]);
    expect(matchingLines(lines, '')).toHaveLength(lines.length);
});
