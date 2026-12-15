import { setting } from '../settings/setting.js';

// The Backgrounds page's settings, which its place shows in this order.

export const BACKGROUND_NAME = setting('background/name', { page: ['background.name'], subject: 'background' });
// The Backgrounds page's options; their values are @st/backgrounds' FITTINGS, SORT_ORDERS and TILE_SIZE.
export const BACKGROUND_FITTING = setting('background/fitting', {
    page: ['background.fitting'],
    subject: 'background',
    default: 'classic',
    label: 'Fitting',
    kind: 'select',
    element: 'setting_background_fitting',
    options: [
        { value: 'classic', label: 'Classic' },
        { value: 'cover', label: 'Cover' },
        { value: 'contain', label: 'Contain' },
        { value: 'stretch', label: 'Stretch' },
        { value: 'center', label: 'Center' },
    ],
});
export const BACKGROUND_ANIMATED_THUMBNAILS = setting('background/animated_thumbnails', {
    page: ['background.animatedThumbnails'],
    subject: 'background',
    default: true,
    label: 'Animated thumbnails',
    kind: 'checkbox',
    element: 'setting_background_animated_thumbnails',
});
export const BACKGROUND_SORT_ORDER = setting('background/sort_order', {
    page: ['background.sortOrder'],
    subject: 'background',
    default: 'az',
    label: 'Sort order',
    kind: 'select',
    element: 'setting_background_sort_order',
    options: [
        { value: 'az', label: 'A-Z' },
        { value: 'za', label: 'Z-A' },
        { value: 'newest', label: 'Newest' },
        { value: 'oldest', label: 'Oldest' },
    ],
});
// None: the page's own width.
export const BACKGROUND_TILE_SIZE = setting('background/tile_size', {
    page: ['background.tileSize'],
    subject: 'background',
    label: 'Tile size (px)',
    kind: 'number',
    element: 'setting_background_tile_size',
    min: 60,
    max: 480,
    step: 1,
    whole: true,
});
