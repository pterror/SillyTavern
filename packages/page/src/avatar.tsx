import { For, Show } from 'solid-js';
import type { Avatar, Thumbnail } from '@st/protocol';

// The thumbnail's URL as drawn: its still when animated thumbnails are off (`public/scripts/displayed-thumbnail.js`).
export const shownThumbnail = (thumbnail: Thumbnail, animated: boolean): string =>
    !animated && thumbnail.still !== null ? thumbnail.still : thumbnail.url;

// A character's or group's image, drawn as the character list draws it; `class` is added to its box.
export function AvatarImage(props: { avatar: Avatar; animated: boolean; title: string; class?: string }) {
    const count = () => props.avatar.images.length;
    return (
        <Show
            when={count() > 0}
            fallback={
                <div
                    class={['missing-avatar fa-solid fa-user-slash', props.class]}
                    title={props.title}
                    aria-hidden="true"
                />
            }
        >
            <div
                class={[props.avatar.collage ? `avatar avatar_collage collage_${count()}` : 'avatar', props.class]}
                title={props.title}
            >
                <For each={props.avatar.images}>
                    {(image, index) => (
                        <img
                            class={props.avatar.collage ? `img_${index() + 1}` : undefined}
                            src={shownThumbnail(image, props.animated)}
                            alt={props.title}
                            loading="lazy"
                        />
                    )}
                </For>
            </div>
        </Show>
    );
}
