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
import type { Declaration, NameStyleState } from '@st/protocol/name-styles';
import { TextView } from './text.tsx';
import type { NameSampleProps, StyleSampleProps } from './api.ts';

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

// Sets `declarations` as the inline style of the element given to the returned ref, replacing the previous ones.
function inlineStyle(declarations: () => readonly Declaration[]): (element: HTMLElement) => void {
    let target: HTMLElement | undefined;
    createEffect(declarations, (now) => {
        if (!target) return;
        target.style.cssText = '';
        for (const each of now) target.style.setProperty(each.property, each.value);
    });
    return (element) => (target = element);
}

/** A Text drawn in `declarations`: what a style does, shown on its own. */
export function StyleSample(props: StyleSampleProps): JSX.Element {
    return (
        <span data-kit="style-sample" ref={inlineStyle(() => props.declarations)}>
            <TextView text={props.text} />
        </span>
    );
}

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
    const name = inlineStyle(() => props.declarations ?? []);
    return (
        <span data-kit="name-sample" data-state={state()} class={`${NAME_STYLE_SCOPE_CLASS} ${forced(state())}`}>
            <span class={`${NAME_BOX_CLASS} ${nameStyleBoxClass(props.thing)}`}>
                <Picture side="before" />
                <span
                    class={nameClass({ thing: props.thing, labelKind: 'name' })}
                    data-thing={props.thing}
                    {...{ [NAME_STYLE_SELECTED_ATTRIBUTE]: state() === 'selected' ? '' : undefined }}
                    ref={name}
                >
                    {props.name}
                </span>
                <Picture side="after" />
            </span>
        </span>
    );
}
