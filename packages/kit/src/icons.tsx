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
    delete: 'fa-trash-can',
    down: 'fa-chevron-down',
    edit: 'fa-pen',
    error: 'fa-circle-exclamation',
    help: 'fa-circle-question',
    info: 'fa-circle-info',
    menu: 'fa-bars',
    more: 'fa-ellipsis',
    ok: 'fa-circle-check',
    refresh: 'fa-rotate',
    reset: 'fa-rotate-left',
    save: 'fa-floppy-disk',
    search: 'fa-magnifying-glass',
    settings: 'fa-gear',
    warning: 'fa-triangle-exclamation',
} as const satisfies Record<IconName, string>;

export type { IconName };

export const Icon = (props: { name: IconName }): JSX.Element => (
    <span data-part="icon" data-icon={props.name} class={`fa-solid ${ICONS[props.name]}`} aria-hidden="true" />
);
