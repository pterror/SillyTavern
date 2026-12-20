import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vite-plus/test';
import { TOKENS, propertyOf, tokensCss } from '../src/tokens.ts';

test('tokens.css is current with tokens.ts (bun packages/kit/scripts/write-tokens-css.ts)', () => {
    const written = fs.readFileSync(path.join(import.meta.dirname, '../src/tokens.css'), 'utf8');
    expect(written).toBe(tokensCss(TOKENS));
});

test('the stylesheet reads only declared or derived tokens, and no literal color', () => {
    const css = fs.readFileSync(path.join(import.meta.dirname, '../src/style.css'), 'utf8');
    const derived = new Set([...css.matchAll(/(--st-[\w-]+):/g)].map((match) => match[1]));
    const declared = new Set(TOKENS.map(propertyOf));
    const read = [...css.matchAll(/var\((--st-[\w-]+)\)/g)].map((match) => match[1]);
    expect(read.filter((name) => !declared.has(name!) && !derived.has(name))).toEqual([]);
    expect(css.match(/#[\da-f]{3,8}\b|\brgba?\(|\boklch\(/gi)).toBeNull();
});

test('every token has a distinct name and a typed initial value', () => {
    expect(new Set(TOKENS.map((token) => token.name)).size).toBe(TOKENS.length);
    for (const token of TOKENS) expect(token.initial).not.toContain('var(');
});
