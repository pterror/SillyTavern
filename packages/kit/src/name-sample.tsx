import { Show, createEffect } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Button as InteractButton } from '@pterror/interact-solid/2/button';
import {
    NAME_BOX_CLASS,
    NAME_PICTURE_CLASS,
    NAME_PICTURE_PROPERTY,
    NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS,
    NAME_STYLE_FORCE_WORD_HOVER_CLASS,
    NAME_STYLE_SCOPE_CLASS,
    NAME_STYLE_SELECTED_ATTRIBUTE,
    NAME_STYLE_STATES,
    NAME_STYLE_STILL_CLASS,
    TRIGGER_MARK_CLASS,
    nameClass,
    namePictureClass,
    nameStyleBoxClass,
} from '@st/protocol/name-styles';
import type { Declaration, NameStyleState } from '@st/protocol/name-styles';
import { idOf } from './reference.ts';
import { TextView } from './text.tsx';
import { drawChild } from './view.ts';
import { whereOf } from './where.ts';
import type { CardProps, KeyHighlightProps, NameSampleProps, StyleSampleProps } from './api.ts';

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

const moves = (declaration: Declaration) => declaration.property.startsWith('animation');

/**
 * A name in its name style as it looks in `state`, whatever the pointer and focus do; `declarations` are drawn over
 * the style (a change being previewed), and `picture` beside the name on the sides the style shows it. `still`: its
 * motion stopped, as reduced motion shows it. `onOpen`: a link, its box the link as in chat.
 */
export function NameSample(props: NameSampleProps): JSX.Element {
    const state = () => props.state ?? 'rest';
    const classes = () =>
        [NAME_STYLE_SCOPE_CLASS, forced(state()), props.still === true ? NAME_STYLE_STILL_CLASS : '']
            .filter(Boolean)
            .join(' ');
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
    const name = inlineStyle(() => (props.declarations ?? []).filter((each) => props.still !== true || !moves(each)));
    return (
        <span
            data-kit="name-sample"
            data-state={state()}
            data-still={props.still === true ? '' : undefined}
            class={classes()}
        >
            <span
                class={`${NAME_BOX_CLASS} ${nameStyleBoxClass(props.thing)}`}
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

/** What chat draws as a matched key: `children` in the key highlight, as the user styles it; a button given `onPress`. */
export const KeyHighlight = (props: KeyHighlightProps): JSX.Element => (
    <Show
        when={props.onPress}
        fallback={
            <span data-kit="key-highlight" class={TRIGGER_MARK_CLASS}>
                {drawChild(props.children)}
            </span>
        }
    >
        {(onPress) => (
            <span
                data-kit="key-highlight"
                class={TRIGGER_MARK_CLASS}
                ref={disclosureOn(() => ({ expanded: props.expanded, controls: idOf(props.controls) }))}
            >
                <InteractButton
                    {...{
                        label: null,
                        onPress: () => {
                            onPress()();
                        },
                    }}
                >
                    {drawChild(props.children)}
                </InteractButton>
            </span>
        )}
    </Show>
);

// Sets the aria-expanded and aria-controls of the button interact draws inside the element given to the returned ref,
// which interact draws without them; undefined leaves one off.
function disclosureOn(
    state: () => { expanded: boolean | undefined; controls: string | undefined },
): (element: HTMLElement) => void {
    let host: HTMLElement | undefined;
    createEffect(state, (now) => {
        const button = host?.querySelector('button');
        if (!button) return;
        for (const [name, value] of [
            ['aria-expanded', now.expanded === undefined ? undefined : String(now.expanded)],
            ['aria-controls', now.controls],
        ] as const) {
            if (value === undefined) button.removeAttribute(name);
            else button.setAttribute(name, value);
        }
    });
    return (element) => (host = element);
}

/** A card as the character list draws one: its picture, its title (a name in its look), and a line under it. */
export const Card = (props: CardProps): JSX.Element => (
    <span data-kit="card" class={NAME_STYLE_SCOPE_CLASS}>
        <span
            data-part="picture"
            style={props.picture === null ? undefined : { 'background-image': `url(${JSON.stringify(props.picture)})` }}
            aria-hidden="true"
        />
        <span data-part="text">
            <span data-part="title">{drawChild(props.title)}</span>
            <Show when={props.meta}>
                {(meta) => (
                    <span data-part="meta">
                        <TextView text={meta()} />
                    </span>
                )}
            </Show>
        </span>
    </span>
);
