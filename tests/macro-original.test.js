import { describe, test, expect } from '@jest/globals';
import { substituteParams } from '../src/macro-substitution.js';

describe('{{original}} macro', () => {
    test('resolves to the given original text', () => {
        expect(substituteParams('{{original}}', { original: 'hello from the original message' })).toBe('hello from the original message');
    });

    test('resolves to an empty string without original text', () => {
        expect(substituteParams('{{original}}')).toBe('');
    });
});
