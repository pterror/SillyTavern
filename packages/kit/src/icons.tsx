import type { JSX } from '@solidjs/web';
import type { IconName } from './api.ts';

// The icons the kit draws, by name: app code names one of these, never a font class.
const ICONS = {
    add: 'fa-plus',
    back: 'fa-arrow-left',
    backgrounds: 'fa-panorama',
    busy: 'fa-spinner',
    character: 'fa-user-pen',
    characters: 'fa-address-card',
    chat: 'fa-comments',
    check: 'fa-check',
    clear: 'fa-xmark',
    close: 'fa-xmark',
    copy: 'fa-copy',
    crop: 'fa-crop-simple',
    delete: 'fa-trash-can',
    down: 'fa-chevron-down',
    drag: 'fa-grip-vertical',
    earlier: 'fa-arrow-left',
    edit: 'fa-pen',
    error: 'fa-circle-exclamation',
    favorite: 'fa-star',
    help: 'fa-circle-question',
    history: 'fa-clock-rotate-left',
    image: 'fa-image',
    info: 'fa-circle-info',
    later: 'fa-arrow-right',
    layout: 'fa-table-cells-large',
    look: 'fa-palette',
    menu: 'fa-bars',
    more: 'fa-ellipsis',
    next: 'fa-chevron-right',
    ok: 'fa-circle-check',
    page: 'fa-file',
    personal: 'fa-lock',
    personas: 'fa-face-smile',
    pin: 'fa-thumbtack',
    presets: 'fa-sliders',
    previous: 'fa-chevron-left',
    public: 'fa-earth-americas',
    redo: 'fa-rotate-right',
    refresh: 'fa-rotate',
    reset: 'fa-rotate-left',
    save: 'fa-floppy-disk',
    search: 'fa-magnifying-glass',
    settings: 'fa-gear',
    start: 'fa-compass',
    stats: 'fa-ranking-star',
    styles: 'fa-wand-magic-sparkles',
    tags: 'fa-tags',
    undo: 'fa-rotate-left',
    warning: 'fa-triangle-exclamation',
    world: 'fa-globe',
    worlds: 'fa-book-atlas',
} as const satisfies Record<IconName, string>;

export type { IconName };

export const Icon = (props: { name: IconName }): JSX.Element => (
    <span data-part="icon" data-icon={props.name} class={`fa-solid ${ICONS[props.name]}`} aria-hidden="true" />
);

/** An icon's font class, for old code that draws icons by class (the rail, the command registry). */
export const iconClass = (name: IconName): string => ICONS[name];
