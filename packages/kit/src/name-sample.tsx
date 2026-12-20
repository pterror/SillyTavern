import { Show, createEffect } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
    NAME_BOX_CLASS,
    NAME_PICTURE_CLASS,
    NAME_PICTURE_PROPERTY,
    NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS,
    NAME_STYLE_FORCE_WORD_HOVER_CLASS,
    NAME_STYLE_SCOPE_CLASS,
    NAME_STYLE_SELECTED_ATTRIBUTE,
    NAME_STYLE_STATES,
    nameClass,
    namePictureClass,
    nameStyleBoxClass,
} from '@st/protocol/name-styles';
import type { NameStyleState } from '@st/protocol/name-styles';
import type { NameSampleProps } from './api.ts';

// Each forced state also shows the layers below it, as the name style sheet's selectors stack them.
const forced = (state: NameStyleState): string => {
    const at = NAME_STYLE_STATES.indexOf(state);
    return [
        at >= NAME_STYLE_STATES.indexOf('messageHover') ? NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS : '',
        at >= NAME_STYLE_STATES.indexOf('wordHover') ? NAME_STYLE_FORCE_WORD_HOVER_CLASS : '',
    ]
        .filter(Boolean)
        .join(' ');
};

/**
 * A name in its name style as it looks in `state`, whatever the pointer and focus do; `declarations` are drawn over
 * the style (a change being previewed), and `picture` beside the name on the sides the style shows it.
 */
export function NameSample(props: NameSampleProps): JSX.Element {
    const state = () => props.state ?? 'rest';
    const pictureStyle = () =>
        props.picture === undefined || props.picture === null
            ? undefined
            : `${NAME_PICTURE_PROPERTY}: url(${JSON.stringify(props.picture)})`;
    const Picture = (p: { side: 'before' | 'after' }) => (
        <Show when={pictureStyle()}>
            <span
                class={`${NAME_PICTURE_CLASS} ${namePictureClass(p.side)}`}
                style={pictureStyle()}
                aria-hidden="true"
            />
        </Show>
    );
    let name: HTMLElement | undefined;
    createEffect(
        () => props.declarations ?? [],
        (declarations) => {
            if (!name) return;
            name.style.cssText = '';
            for (const each of declarations) name.style.setProperty(each.property, each.value);
        },
    );
    return (
        <span data-kit="name-sample" data-state={state()} class={`${NAME_STYLE_SCOPE_CLASS} ${forced(state())}`}>
            <span class={`${NAME_BOX_CLASS} ${nameStyleBoxClass(props.thing)}`}>
                <Picture side="before" />
                <span
                    class={nameClass({ thing: props.thing, labelKind: 'name' })}
                    data-thing={props.thing}
                    {...{ [NAME_STYLE_SELECTED_ATTRIBUTE]: state() === 'selected' ? '' : undefined }}
                    ref={(element: HTMLElement) => (name = element)}
                >
                    {props.name}
                </span>
                <Picture side="after" />
            </span>
        </span>
    );
}
