import { expect, test } from 'bun:test';

import { sentAt } from './timestamps.js';

test('takes a message\'s date only where it can be read and can be so', () => {
    const now = Date.UTC(2026, 0, 1);
    expect(sentAt('2024-05-06T07:08:09.000Z', now)).toBe(Date.UTC(2024, 4, 6, 7, 8, 9));
    for (const date of [undefined, '', 'yesterday', 1715000000, 0, '2031-01-01T00:00:00.000Z']) expect(sentAt(date, now)).toBeNull();
});
