import type { JSX } from '@solidjs/web';
import type { BadgeProps, LinkProps, NoteProps } from './api.ts';
import { TextView, useTextString } from './text.tsx';

/** One line of secondary text. */
export const Note = (props: NoteProps): JSX.Element => (
    <p data-kit="note">
        <TextView text={props.text} />
    </p>
);

/** A short label on an item or field: a level name, "built-in", a count. `of` is a stable identity for tests. */
export const Badge = (props: BadgeProps): JSX.Element => (
    <span data-kit="badge" data-of={props.of}>
        <TextView text={props.text} />
    </span>
);

/** An external page, opened in a new tab. */
export function Link(props: LinkProps): JSX.Element {
    const string = useTextString();
    return (
        <a data-kit="link" href={props.url} target="_blank" rel="noopener noreferrer" title={string(props.label)}>
            <TextView text={props.label} />
        </a>
    );
}
