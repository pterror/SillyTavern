import { newUi } from './new-ui-page.js';

/**
 * @param {string | null | undefined} thumbnail
 * @param {string | null | undefined} still
 * @returns {string | null | undefined}
 */
export function displayedThumbnail(thumbnail, still) {
    if (!still) return thumbnail;
    let animated = true;
    try {
        animated = newUi().backgrounds.background_settings.animatedThumbnails !== false;
    } catch {
        animated = true;
    }
    return animated ? thumbnail : still;
}
