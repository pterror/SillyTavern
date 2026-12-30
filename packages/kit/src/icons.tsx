import type { JSX } from '@solidjs/web';
import type { IconName } from './api.ts';

// The icons the kit draws, by name: app code names one of these, never a font class. Each is Font Awesome's (6, solid):
// its class, for old code that draws icons by class, and its code point in the font, which the kit draws itself
// (style.css, `[data-part='icon']`) so that no old stylesheet's rule reaches it. `bookmark-empty` is the one drawn
// from the regular font, as an outline (style.css); by its class alone old code draws it solid.
const ICONS = {
    add: ['fa-plus', 0x2b],
    back: ['fa-arrow-left', 0xf060],
    backgrounds: ['fa-panorama', 0xe209],
    bookmark: ['fa-bookmark', 0xf02e],
    'bookmark-empty': ['fa-bookmark', 0xf02e],
    branch: ['fa-code-branch', 0xf126],
    busy: ['fa-spinner', 0xf110],
    character: ['fa-user-pen', 0xf4ff],
    characters: ['fa-address-card', 0xf2bb],
    chat: ['fa-comments', 0xf086],
    check: ['fa-check', 0xf00c],
    clear: ['fa-xmark', 0xf00d],
    close: ['fa-xmark', 0xf00d],
    connection: ['fa-plug', 0xf1e6],
    copy: ['fa-copy', 0xf0c5],
    crop: ['fa-crop-simple', 0xf565],
    delete: ['fa-trash-can', 0xf2ed],
    down: ['fa-chevron-down', 0xf078],
    drag: ['fa-grip-vertical', 0xf58e],
    earlier: ['fa-arrow-left', 0xf060],
    edit: ['fa-pen', 0xf304],
    error: ['fa-circle-exclamation', 0xf06a],
    favorite: ['fa-star', 0xf005],
    formatting: ['fa-font', 0xf031],
    help: ['fa-circle-question', 0xf059],
    history: ['fa-clock-rotate-left', 0xf1da],
    image: ['fa-image', 0xf03e],
    keys: ['fa-keyboard', 0xf11c],
    info: ['fa-circle-info', 0xf05a],
    later: ['fa-arrow-right', 0xf061],
    layout: ['fa-table-cells-large', 0xf009],
    look: ['fa-palette', 0xf53f],
    menu: ['fa-bars', 0xf0c9],
    more: ['fa-ellipsis', 0xf141],
    next: ['fa-chevron-right', 0xf054],
    'no-picture': ['fa-user-slash', 0xf506],
    ok: ['fa-circle-check', 0xf058],
    page: ['fa-file', 0xf15b],
    personal: ['fa-lock', 0xf023],
    personas: ['fa-face-smile', 0xf118],
    pin: ['fa-thumbtack', 0xf08d],
    presets: ['fa-sliders', 0xf1de],
    previous: ['fa-chevron-left', 0xf053],
    prompts: ['fa-list-ol', 0xf0cb],
    public: ['fa-earth-americas', 0xf57d],
    redo: ['fa-rotate-right', 0xf2f9],
    refresh: ['fa-rotate', 0xf2f1],
    reset: ['fa-rotate-left', 0xf2ea],
    response: ['fa-temperature-half', 0xf2c9],
    save: ['fa-floppy-disk', 0xf0c7],
    search: ['fa-magnifying-glass', 0xf002],
    send: ['fa-paper-plane', 0xf1d8],
    settings: ['fa-gear', 0xf013],
    start: ['fa-compass', 0xf14e],
    stats: ['fa-ranking-star', 0xe561],
    stop: ['fa-stop', 0xf04d],
    styles: ['fa-wand-magic-sparkles', 0xe2ca],
    tags: ['fa-tags', 0xf02c],
    undo: ['fa-rotate-left', 0xf2ea],
    warning: ['fa-triangle-exclamation', 0xf071],
    world: ['fa-globe', 0xf0ac],
    worlds: ['fa-book-atlas', 0xf558],
} as const satisfies Record<IconName, readonly [string, number]>;

export type { IconName };

export const Icon = (props: { name: IconName }): JSX.Element => (
    <span
        data-part="icon"
        data-icon={props.name}
        style={{ '--kit-glyph': `"${String.fromCodePoint(ICONS[props.name][1])}"` }}
        aria-hidden="true"
    />
);

/** An icon's font class, for old code that draws icons by class (the rail, the command registry). */
export const iconClass = (name: IconName): string => ICONS[name][0];

export const ICON_NAMES = Object.keys(ICONS) as readonly IconName[];
