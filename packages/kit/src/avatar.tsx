import { createEffect, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useKit, useTextString } from './text.tsx';
import type { AvatarDrawer } from './text.tsx';
import type { AvatarProps } from './api.ts';

/** A character's or group's picture, drawn by the root's avatar drawer (`Kit.avatar`), named by its label. */
export function Avatar(props: AvatarProps): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    let drawn: AvatarDrawer | undefined;
    createEffect(
        () => [props.of, props.animated] as const,
        ([of, animated]) => {
            drawn?.show(of, animated);
        },
    );
    onCleanup(() => drawn?.stop());
    return (
        <span
            data-kit="avatar"
            role="img"
            aria-label={string(props.label)}
            ref={(host: HTMLElement) => {
                if (kit.avatar !== undefined) drawn = kit.avatar(host);
            }}
        />
    );
}
