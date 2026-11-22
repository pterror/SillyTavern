import { describe, test, expect } from '@jest/globals';
import moment from 'moment';
import { substituteParams } from '../src/macro-substitution.js';

describe('time macros', () => {
    test('use the given time zone offset', () => {
        const utcOffset = moment().utcOffset() + 13 * 60 > 14 * 60 ? moment().utcOffset() - 13 * 60 : moment().utcOffset() + 13 * 60;
        const theirs = moment().utcOffset(utcOffset);
        const timeText = substituteParams('{{isotime}} {{isodate}} {{datetimeformat::Z}}', { utcOffset });
        expect(timeText).toBe(`${theirs.format('HH:mm')} ${theirs.format('YYYY-MM-DD')} ${theirs.format('Z')}`);
        expect(timeText.slice(0, 2)).not.toBe(moment().format('HH'));
    });

    test('use the local offset without one', () => {
        expect(substituteParams('{{datetimeformat::Z}}')).toBe(moment().format('Z'));
    });
});
