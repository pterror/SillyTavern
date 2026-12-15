import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { INDEX, settingsIndex } from '../scripts/settings-index.mjs';

const root = path.resolve(import.meta.dir, '..');

test('settings-index.js is as the declaration modules make it', () => {
    const { text, problems } = settingsIndex(root);
    expect(problems).toEqual([]);
    expect(fs.readFileSync(path.join(root, INDEX), 'utf8')).toBe(text);
});
