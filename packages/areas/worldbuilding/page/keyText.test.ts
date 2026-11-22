import { expect, test } from 'vite-plus/test';
import { isPattern, splitKeys } from './keyText.ts';

test('splits keys on commas or lines, trimmed and deduplicated', () => {
    expect(splitKeys('a, b, c')).toEqual(['a', 'b', 'c']);
    expect(splitKeys(' a ,\n\nb\r\nc,, a')).toEqual(['a', 'b', 'c']);
    expect(splitKeys('  ')).toEqual([]);
    expect(splitKeys('the innkeeper')).toEqual(['the innkeeper']);
});

test('keeps commas inside patterns and treats an unclosed pattern as words', () => {
    expect(splitKeys('a, /b{1,2}/i, c')).toEqual(['a', '/b{1,2}/i', 'c']);
    expect(splitKeys('/lamp(s|ed)?/, /x/')).toEqual(['/lamp(s|ed)?/', '/x/']);
    expect(splitKeys('/open, a')).toEqual(['/open', 'a']);
    expect(splitKeys('a/b, c')).toEqual(['a/b', 'c']);
});

test('parses a key as the engine does', () => {
    expect(isPattern('/ilse+/i')).toBe(true);
    expect(isPattern('/ilse')).toBe(false);
    expect(isPattern('/a/b/')).toBe(false);
    expect(isPattern('/(/')).toBe(false);
    expect(isPattern('ilse')).toBe(false);
});
