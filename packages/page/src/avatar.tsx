import { For, Show } from 'solid-js';
import type { Avatar, Thumbnail } from '@st/protocol';

// Uses `still` when animated thumbnails are off; mirrors `public/scripts/displayed-thumbnail.js`.
export const shownThumbnail = (thumbnail: Thumbnail, animated: boolean): string =>
    !animated && thumbnail.still !== null ? thumbnail.still : thumbnail.url;

// Character or group avatar, using the character list's markup; `class` is added to the outer element.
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
