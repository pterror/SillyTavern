import { describe, test, expect } from 'bun:test';
import * as hashUtils from '../public/scripts/hash-utils.js';

const MISSING = Symbol('missing');

const FAV_CASES = [
    ['true', true, true],
    ['false', false, false],
    ['"true"', 'true', true],
    ['"false"', 'false', false],
    ['1', 1, true],
    ['0', 0, false],
    ['null', null, false],
    ['missing', MISSING, false],
    ['"yes"', 'yes', false],
];

describe('normalizeFav', () => {
    test.each(FAV_CASES)('%s', (_label, value, expected) => {
        expect(typeof hashUtils.normalizeFav).toBe('function');
        expect(hashUtils.normalizeFav(value === MISSING ? undefined : value)).toBe(expected);
    });

});
