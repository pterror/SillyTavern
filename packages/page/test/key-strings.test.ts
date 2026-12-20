import { defaultStrings as bindingStrings } from '@pterror/interact-keybinds/strings';
import { defaultStrings as settingsStrings } from '@pterror/interact-keybinds-settings/strings';
import { defaultStrings as menuStrings } from '@pterror/interact-menus/strings';
import { expect, test } from 'vite-plus/test';
import { keyStrings } from '../src/key-strings.ts';

const marked = keyStrings((text) => `«${text}»`);

test('translates every string keybinds, its settings panel and the menus show', () => {
    const shown = new Set([bindingStrings, settingsStrings, menuStrings].flatMap((strings) => Object.keys(strings)));
    expect(Object.keys(marked).sort()).toEqual([...shown].sort());
    for (const [name, value] of Object.entries(marked)) {
        if (typeof value === 'string') expect(value, name).toMatch(/^«.+»$/);
    }
});

test('interpolates values into translations', () => {
    expect(marked.alreadyBound('Save')).toBe('«Already bound to "Save".»');
    expect(marked.stepsSoFar('G')).toBe('«G then…»');
    expect(marked.add('Key')).toBe('+ Key');
});
