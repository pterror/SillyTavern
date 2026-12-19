import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { danglingPublicImports, unusedPublicExports } from '../scripts/public-exports.mjs';

describe('scripts/public-exports.mjs on public/', () => {
    test('unusedPublicExports finds none', () => {
        expect(unusedPublicExports(path.resolve(process.cwd(), '..'))).toEqual([]);
    });

    test('danglingPublicImports finds none', () => {
        expect(danglingPublicImports(path.resolve(process.cwd(), '..'))).toEqual([]);
    });
});
