import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { BadgeProps, LinkProps, NoteProps } from './api.ts';
import { Icon } from './icons.tsx';
import { anchorOf } from './popover.tsx';
import { TextView, useTextString } from './text.tsx';
import { showTips } from './tooltip.ts';

/** One line of secondary text. */
export const Note = (props: NoteProps): JSX.Element => (
    <p data-kit="note">
        <TextView text={props.text} />
    </p>
);

/**
 * A short label on an item or field: a level name, "built-in", a count. `of` is a stable identity for tests. One that
 * can be pressed takes the same room.
 */
export function Badge(props: BadgeProps): JSX.Element {
    const string = useTextString();
    return (
        <Show
            when={props.press}
            fallback={
                <span data-kit="badge" data-of={props.of} class={props.cssName}>
                    <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
                    <TextView text={props.text} />
                </span>
            }
        >
            {(press) => {
                showTips();
                return (
                    <button
                        type="button"
                        data-kit="badge"
                        data-of={props.of}
                        data-tip=""
                        class={props.cssName}
                        aria-label={string(press().label)}
                        onClick={(event) => press().onPress(anchorOf(event.currentTarget))}
                    >
                        <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
                        <span>
                            <TextView text={props.text} />
                        </span>
                    </button>
                );
            }}
        </Show>
    );
}

/** An external page, opened in a new tab. */
export function Link(props: LinkProps): JSX.Element {
    const string = useTextString();
    return (
        <a data-kit="link" href={props.url} target="_blank" rel="noopener noreferrer" title={string(props.label)}>
            <TextView text={props.label} />
        </a>
    );
}
