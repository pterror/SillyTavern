import { createEffect, createMemo } from 'solid-js';
import type { Accessor } from 'solid-js';
import { SHOWN_VIEW, FITTINGS } from '@st/backgrounds/protocol';
import type { ShownView } from '@st/backgrounds/protocol';
import type { Client } from '@st/page/client';

// Paints `client`'s tab background on `element`; keeps the previous one until the view loads.
export function BackgroundLayer(props: { element: HTMLElement; client: Accessor<Client> }) {
    const shown = createMemo(() => props.client().view<ShownView>(SHOWN_VIEW)());
    createEffect(
        () => shown()?.url,
        (url) => {
            if (url !== undefined) props.element.style.backgroundImage = `url("${url}")`;
        },
    );
    createEffect(
        () => shown()?.fitting,
        (fitting) => {
            if (fitting !== undefined)
                for (const each of FITTINGS) props.element.classList.toggle(each, each === fitting);
        },
    );
    return null;
}
