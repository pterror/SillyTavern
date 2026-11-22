import { Show } from 'solid-js';
import {
    NAME_STYLE_SELECTED_ATTRIBUTE,
    NAME_BOX_CLASS,
    NAME_INLINE_CLASS,
    NAME_PICTURE_CLASS,
    NAME_PICTURE_PROPERTY,
    nameStyleBoxClass,
    nameClass,
    namePictureClass,
} from '@st/protocol/name-styles';
import type { Named } from '@st/protocol/name-styles';

export { nameClass };
export type { Named };

// `picture`: the thing's small picture where this place draws it beside the name (its look says on which sides).
export type NameOptions = { picture?: string | null; selected?: boolean };

const boxClass = (thing: string) => `${NAME_BOX_CLASS} ${nameStyleBoxClass(thing)}`;
const pictureClass = (side: 'before' | 'after') => `${NAME_PICTURE_CLASS} ${namePictureClass(side)}`;
// The thing's own picture, which its look may crop or draw another image in place of.
const pictureStyle = (src: string) => `${NAME_PICTURE_PROPERTY}: url(${JSON.stringify(src)})`;

export function Name(props: { named: Named } & NameOptions) {
    const Picture = (p: { side: 'before' | 'after' }) => (
        <Show when={props.picture}>
            {(src) => <span class={pictureClass(p.side)} style={pictureStyle(src())} aria-hidden="true" />}
        </Show>
    );
    return (
        <span class={boxClass(props.named.thing)}>
            <Picture side="before" />
            <span
                class={nameClass(props.named)}
                data-thing={props.named.thing}
                {...{ [NAME_STYLE_SELECTED_ATTRIBUTE]: props.selected === true ? '' : undefined }}
            >
                {props.named.text}
            </span>
            <Picture side="after" />
        </span>
    );
}

export function nameElement(named: Named, options: NameOptions = {}, document = globalThis.document): HTMLElement {
    const box = document.createElement('span');
    box.className = boxClass(named.thing);
    const picture = (side: 'before' | 'after') => {
        const pictureBox = document.createElement('span');
        pictureBox.className = pictureClass(side);
        pictureBox.style.cssText = pictureStyle(options.picture ?? '');
        pictureBox.setAttribute('aria-hidden', 'true');
        return pictureBox;
    };
    const name = document.createElement('span');
    name.className = nameClass(named);
    name.dataset['thing'] = named.thing;
    if (options.selected === true) name.setAttribute(NAME_STYLE_SELECTED_ATTRIBUTE, '');
    name.textContent = named.text;
    if (options.picture !== undefined && options.picture !== null && options.picture !== '')
        box.append(picture('before'), name, picture('after'));
    else box.append(name);
    return box;
}

export type Wrap = { class: string; attributes: Record<string, string> };

// The two spans a name written in a text is wrapped in, outermost first, for a reader that draws ranges of the text it
// already holds: the box (its small pictures and note) and the name's own span. `picture`: the thing's own picture.
export function inlineName(thing: string, picture: string | null): [Wrap, Wrap] {
    const box = {
        class: `${boxClass(thing)} ${NAME_INLINE_CLASS}`,
        attributes: picture === null ? {} : { style: pictureStyle(picture) },
    };
    return [box, { class: nameClass({ thing, labelKind: 'name' }), attributes: { 'data-thing': thing } }];
}
