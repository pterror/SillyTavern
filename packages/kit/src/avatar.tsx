import { For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Thumbnail } from '@st/protocol';
import { Icon } from './icons.tsx';
import { useTextString } from './text.tsx';
import type { AvatarProps } from './api.ts';

// The images a collage shares its box among, at most (style.css lays out two to four).
const COLLAGE = 4;

// Its still frame while animated thumbnails are off.
const shown = (thumbnail: Thumbnail, animated: boolean): string =>
    !animated && thumbnail.still !== null ? thumbnail.still : thumbnail.url;

/**
 * A character's or group's picture, named by its label: its image, a group's collage of its members' images, or, with
 * neither, an icon. The images are thumbnails the server crops already.
 */
export function Avatar(props: AvatarProps): JSX.Element {
    const string = useTextString();
    const images = () => (props.of.collage ? props.of.images.slice(0, COLLAGE) : props.of.images.slice(0, 1));
    return (
        <span
            data-kit="avatar"
            class={props.cssName}
            role={props.onPress ? 'button' : 'img'}
            tabindex={props.onPress ? 0 : undefined}
            onClick={() => props.onPress?.()}
            onKeyDown={(event: KeyboardEvent) => {
                if ((event.key !== 'Enter' && event.key !== ' ') || !props.onPress) return;
                event.preventDefault();
                props.onPress();
            }}
            aria-label={string(props.label)}
            data-collage={props.of.collage && images().length > 0 ? images().length : undefined}
        >
            <Show when={images().length > 0} fallback={<Icon name="no-picture" />}>
                <For each={images()}>
                    {(image) => <img data-part="image" src={shown(image, props.animated)} alt="" loading="lazy" />}
                </For>
            </Show>
        </span>
    );
}
