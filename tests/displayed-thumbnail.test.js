import { describe, expect, test, mock } from 'bun:test';

let animated = true;
mock.module('../public/scripts/new-ui-page.js', () => ({ newUi: () => ({ backgrounds: { animatedThumbnails: () => animated } }) }));
const { displayedThumbnail } = await import('../public/scripts/displayed-thumbnail.js');

describe('displayedThumbnail', () => {
    test('shows the animated thumbnail unless animated thumbnails are off', () => {
        animated = false;
        expect(displayedThumbnail('/thumbnail/animated', '/thumbnail/still')).toBe('/thumbnail/still');
        animated = true;
        expect(displayedThumbnail('/thumbnail/animated', '/thumbnail/still')).toBe('/thumbnail/animated');
    });

    test('shows the thumbnail of an image without a still', () => {
        animated = false;
        expect(displayedThumbnail('/thumbnail/plain', null)).toBe('/thumbnail/plain');
    });
});
