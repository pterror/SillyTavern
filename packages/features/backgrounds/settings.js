import { choice, option, pick, setting, text, toggle } from '../settings/setting.js';

// Backgrounds page settings, in display order.

export const BACKGROUND_NAME = setting('background/name', {
    label: text`Background`,
    control: pick('backgrounds'),
    tags: ['backgrounds'],
});
// Values must match FITTINGS and SORT_ORDERS in @st/backgrounds.
export const BACKGROUND_FITTING = setting('background/fitting', {
    label: text`Background Fitting`,
    control: choice([
        option('classic', text`Classic`),
        option('cover', text`Cover`),
        option('contain', text`Contain`),
        option('stretch', text`Stretch`),
        option('center', text`Center`),
    ]),
    tags: ['backgrounds'],
    default: 'classic',
});
export const BACKGROUND_ANIMATED_THUMBNAILS = setting('background/animated_thumbnails', {
    label: text`Animated thumbnails`,
    control: toggle(),
    tags: ['backgrounds'],
    default: true,
});
export const BACKGROUND_SORT_ORDER = setting('background/sort_order', {
    label: text`Sort order`,
    control: choice([
        option('az', text`A to Z`),
        option('za', text`Z to A`),
        option('newest', text`Newest`),
        option('oldest', text`Oldest`),
    ]),
    tags: ['backgrounds'],
    default: 'az',
});
