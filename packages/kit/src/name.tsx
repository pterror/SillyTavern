import type { JSX } from '@solidjs/web';
import { NAME_BOX_CLASS, nameClass, nameStyleBoxClass } from '@st/protocol/name-styles';
import type { NameProps } from './api.ts';
import { whereOf } from './where.ts';

/**
 * Draws `children` (a name) in the name style of `thing`, the classes the page's name style sheet styles
 * (`@st/protocol/name-styles`), as the page core's `Name` does.
 */
export function Look(props: { thing: string; children: JSX.Element }): JSX.Element {
    return (
        <span class={`${NAME_BOX_CLASS} ${nameStyleBoxClass(props.thing)}`}>
            <span class={nameClass({ thing: props.thing, labelKind: 'name' })} data-thing={props.thing}>
                {props.children}
            </span>
        </span>
    );
}

/** An entity's name, in its name style. */
export const Name = (props: NameProps): JSX.Element => (
    <span
        data-kit="name"
        class={props.cssName}
        role={props.onOpen ? 'link' : undefined}
        tabindex={props.onOpen ? 0 : undefined}
        onClick={(event: MouseEvent) => props.onOpen?.(whereOf(event))}
        onAuxClick={(event: MouseEvent) => {
            if (event.button !== 1 || !props.onOpen) return;
            event.preventDefault();
            props.onOpen('newTab');
        }}
        onKeyDown={(event: KeyboardEvent) => {
            if (event.key !== 'Enter' || !props.onOpen) return;
            event.preventDefault();
            props.onOpen(whereOf(event));
        }}
    >
        <Look thing={props.thing}>{props.name}</Look>
    </span>
);
