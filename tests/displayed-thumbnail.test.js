import { describe, expect, jest, test } from '@jest/globals';

/** @type {any} */
let backgroundSettings = {};
jest.unstable_mockModule('../public/scripts/new-ui-page.js', () => ({ newUi: () => ({ backgrounds: { background_settings: backgroundSettings } }) }));
const { displayedThumbnail } = await import('../public/scripts/displayed-thumbnail.js');

describe('displayedThumbnail', () => {
    test('shows the animated thumbnail unless animated thumbnails are off', () => {
        backgroundSettings = {};
        expect(displayedThumbnail('/thumbnail/animated', '/thumbnail/still')).toBe('/thumbnail/animated');
        backgroundSettings = { animatedThumbnails: false };
        expect(displayedThumbnail('/thumbnail/animated', '/thumbnail/still')).toBe('/thumbnail/still');
        backgroundSettings = { animatedThumbnails: true };
        expect(displayedThumbnail('/thumbnail/animated', '/thumbnail/still')).toBe('/thumbnail/animated');
    });

    test('shows the thumbnail of an image without a still', () => {
        backgroundSettings = { animatedThumbnails: false };
        expect(displayedThumbnail('/thumbnail/plain', null)).toBe('/thumbnail/plain');
    });
});
