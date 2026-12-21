import type { JSX } from '@solidjs/web';
import type { IconName } from './api.ts';

// The icons the kit draws, by name: app code names one of these, never a font class.
const ICONS = {
    add: 'fa-plus',
    back: 'fa-arrow-left',
    busy: 'fa-spinner',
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
    image: 'fa-image',
    info: 'fa-circle-info',
    later: 'fa-arrow-right',
    look: 'fa-palette',
    menu: 'fa-bars',
    more: 'fa-ellipsis',
    next: 'fa-chevron-right',
    ok: 'fa-circle-check',
    personal: 'fa-lock',
    pin: 'fa-thumbtack',
    previous: 'fa-chevron-left',
    public: 'fa-earth-americas',
    redo: 'fa-rotate-right',
    refresh: 'fa-rotate',
    reset: 'fa-rotate-left',
    save: 'fa-floppy-disk',
    search: 'fa-magnifying-glass',
    settings: 'fa-gear',
    stats: 'fa-ranking-star',
    undo: 'fa-rotate-left',
    warning: 'fa-triangle-exclamation',
    world: 'fa-globe',
} as const satisfies Record<IconName, string>;

export type { IconName };

export const Icon = (props: { name: IconName }): JSX.Element => (
    <span data-part="icon" data-icon={props.name} class={`fa-solid ${ICONS[props.name]}`} aria-hidden="true" />
);
