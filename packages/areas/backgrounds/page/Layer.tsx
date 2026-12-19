import { createEffect, createMemo } from 'solid-js';
import type { Accessor } from 'solid-js';
import { VIEW, SHOWN_VIEW, FITTINGS } from '../protocol.ts';
import type { BackgroundsView, ShownView } from '../protocol.ts';
import type { Client } from '@st/page/client';
import { useUi } from '@st/page/context';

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

export function AnimationOption() {
    const { client, t } = useUi();
    const view = client.view<BackgroundsView>(VIEW);
    return (
        <label
            for="animated_thumbnails"
            class="checkbox_label"
            title={t('Animate characters, personas and backgrounds in lists. Off shows the first frame.')}
        >
            <input
                id="animated_thumbnails"
                type="checkbox"
                checked={view()?.options.animatedThumbnails ?? true}
                onChange={(event) => {
                    const box = event.currentTarget;
                    void client
                        .send('backgrounds.options', { animatedThumbnails: box.checked })
                        .then((result) => result.ok || (box.checked = view()?.options.animatedThumbnails ?? true));
                }}
            />
            <small>{t('Animated thumbnails')}</small>
        </label>
    );
}
