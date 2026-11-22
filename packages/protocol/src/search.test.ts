import { expect, test } from 'vite-plus/test';
import { searchClauses, searchTokens, typedToken } from './search.ts';

const LABELS = { title: [2], text: [4] };

test('parses labels, negation, quotes and plain words', () => {
    expect(searchClauses('lamp title:lamp -text:"old oil" when:now', LABELS)).toEqual([
        { text: 'lamp', negate: false, quoted: false },
        { text: 'lamp', negate: false, quoted: false, fields: [2] },
        { text: 'old oil', negate: true, quoted: true, fields: [4] },
        { text: 'when:now', negate: false, quoted: false },
    ]);
    expect(searchClauses('"open quote', LABELS)).toEqual([{ text: 'open quote', negate: false, quoted: false }]);
    expect(searchClauses('  title:  ""', LABELS)).toEqual([{ text: 'title:', negate: false, quoted: false }]);
});

test('round-trips a typed token', () => {
    for (const token of searchTokens('lamp TITLE:lamp -text:"old oil" "two words"', LABELS)) {
        expect(searchTokens(typedToken(token), LABELS)).toEqual([token]);
    }
    expect(typedToken({ label: 'title', text: 'old oil', negate: true, quoted: false })).toBe('-title:"old oil"');
});
