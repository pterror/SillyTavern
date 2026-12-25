import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vite-plus/test';
import { TOKENS, tokensCss } from '../src/tokens.ts';

test('tokens.css is current with tokens.ts (bun packages/kit/scripts/write-tokens-css.ts)', () => {
    const written = fs.readFileSync(path.join(import.meta.dirname, '../src/tokens.css'), 'utf8');
    expect(written).toBe(tokensCss(TOKENS));
});
