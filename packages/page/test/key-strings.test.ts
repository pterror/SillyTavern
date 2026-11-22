import { defaultStrings } from '@pterror/interact-keybinds/strings';
import { expect, test } from 'vite-plus/test';
import { keyStrings } from '../src/key-strings.ts';

const marked = keyStrings((text) => `«${text}»`);

test('translates every string keybinds shows', () => {
    expect(Object.keys(marked).sort()).toEqual(Object.keys(defaultStrings).sort());
    for (const [name, value] of Object.entries(marked)) {
        if (typeof value === 'string') expect(value, name).toMatch(/^«.+»$/);
    }
});

test('interpolates values into translations', () => {
    expect(marked.alreadyBound('Save')).toBe('«Already bound to "Save".»');
    expect(marked.stepsSoFar('G')).toBe('«G then…»');
    expect(marked.add('Key')).toBe('+ Key');
});
