import { describe, expect, test } from '@jest/globals';
import { changeStreamRetryDelayMs } from '../public/scripts/change-stream-backoff.js';

describe('changeStreamRetryDelayMs', () => {
    test('doubles the delay from 1 s after each failed try, up to 60 s', () => {
        expect([0, 1, 2, 3, 4, 5, 6, 7, 20].map(changeStreamRetryDelayMs)).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
    });
});
