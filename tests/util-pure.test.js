import { describe, test, expect } from 'bun:test';
import { normalizeZipEntryPath, clientRelativePath, isPathUnderParent, mergeObjectWithYaml, excludeKeysByYaml } from '../src/util';

test.each([
    ['foo\\bar\\baz.txt', 'foo/bar/baz.txt'],
    ['./file.txt', 'file.txt'],
    ['/absolute/path.txt', 'absolute/path.txt'],
    ['../etc/passwd', null],
    [42, null],
    [null, null],
    ['', null],
    ['   ', null],
])('normalizeZipEntryPath turns %p into %p', (entry, expected) => {
    expect(normalizeZipEntryPath(entry)).toBe(expected);
});

test('clientRelativePath throws for a path outside the root', () => {
    expect(() => clientRelativePath('/data/user', '/other/path')).toThrow();
});

test.each([
    ['/data', '/data/users/file.txt', true],
    ['/data', '/data', true],
    ['/data', '/data/../etc/passwd', false],
    ['/data/a', '/data/b', false],
])('isPathUnderParent of %s and %s is %p', (parent, child, expected) => {
    expect(isPathUnderParent(parent, child)).toBe(expected);
});

describe('request body additions and exclusions of a custom source', () => {
    test.each([
        ['b: 2\nc: 3', { a: 1, b: 2, c: 3 }],
        ['- b: 2\n- c: 3', { a: 1, b: 2, c: 3 }],
        ['- hello\n- b: 2', { a: 1, b: 2 }],
        ['a: 99', { a: 99 }],
        ['', { a: 1 }],
        ['{{{', { a: 1 }],
    ])('mergeObjectWithYaml adds %p', (yaml, expected) => {
        const body = { a: 1 };
        mergeObjectWithYaml(body, yaml);
        expect(body).toEqual(expected);
    });

    test.each([
        ['- a\n- c', { b: 2 }],
        ['a: whatever\nb: whatever', { c: 3 }],
        ['a', { b: 2, c: 3 }],
        ['', { a: 1, b: 2, c: 3 }],
        ['{{{', { a: 1, b: 2, c: 3 }],
    ])('excludeKeysByYaml removes %p', (yaml, expected) => {
        const body = { a: 1, b: 2, c: 3 };
        excludeKeysByYaml(body, yaml);
        expect(body).toEqual(expected);
    });
});
