import type { Thumbnail } from '@st/protocol';
import type { PersonAbout } from '@st/protocol/voice';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { NameMacro, Named } from './names.ts';

const DESCRIPTIONS: Readonly<Record<NameMacro, Text>> = {
    user: text`Your current Persona username.`,
    char: text`The character's name.`,
    group: text`Comma-separated list of group member names (including muted) or the character name outside a group.`,
};

/** In characters. */
const LABEL_LENGTH = 24;
const NOTE_LENGTH = 200;
const ABOUT_LENGTH = 600;
const MAX_COLUMNS = 3;

/** A macro of a text: `named` undefined where it isn't known what it stands for. */
export type Macro = { readonly name: NameMacro; readonly source: string; readonly named: Named | undefined };

export type PillOptions = {
    t: (text: Text) => string;
    pictureOf: (picture: Thumbnail) => string;
    /** What a person's card says of them, drawn. */
    about: (source: string) => HTMLElement;
};

const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();
const shortened = (value: string, length: number): string =>
    value.length > length ? `${value.slice(0, length - 1)}…` : value;

const withClass = (tag: string, name: string, ...children: (Node | string)[]): HTMLElement => {
    const made = document.createElement(tag);
    if (name !== '') made.className = name;
    made.append(...children);
    return made;
};

export type Pills = ReturnType<typeof createPills>;

export function createPills({ t, pictureOf, about }: PillOptions) {
    const macros = new WeakMap<Element, Macro>();

    /** `isShort`: a long value is cut, its whole in `note`. */
    const contentOf = ({ name, named }: Macro, isShort: boolean) => {
        if (named === undefined) return { kind: 'unknown', label: name, note: '' };
        const { value } = named;
        if (value === null) return { kind: 'later', label: name, note: t(text`Filled in when sent`) };
        if (value.trim() === '') return { kind: 'empty', label: name, note: t(text`Sends nothing`) };
        if (name !== 'group') return { kind: 'mention', label: value, note: '' };
        const label = isShort ? shortened(flat(value), LABEL_LENGTH) : value;
        return { kind: 'value', label, note: label === value ? '' : shortened(flat(value), NOTE_LENGTH) };
    };

    const mark = (element: HTMLElement, { name }: Macro) => {
        element.dataset['macroName'] = name;
        element.dataset['macroCategory'] = 'names';
    };

    const avatar = (picture: Thumbnail): HTMLElement => {
        const made = document.createElement('img');
        made.className = 'macro-person-avatar';
        made.src = pictureOf(picture);
        made.alt = '';
        return made;
    };
    const card = (person: PersonAbout, source: string | null): HTMLElement => {
        const told = shortened(flat(person.about), ABOUT_LENGTH);
        return withClass(
            'div',
            'macro-person-card',
            ...(person.picture === null ? [] : [avatar(person.picture)]),
            withClass(
                'div',
                'macro-person-text',
                withClass('div', 'macro-person-name', person.name),
                ...(source === null ? [] : [withClass('code', '', source)]),
                ...(told === '' ? [] : [withClass('div', 'macro-person-about', about(told))]),
            ),
        );
    };

    return {
        /** What is drawn for a macro. `isShort`: in an editor, where it doesn't wrap. */
        pill(macro: Macro, { isShort = false }: { isShort?: boolean } = {}): HTMLElement {
            const { kind, label } = contentOf(macro, isShort);
            const pill = withClass('span', `macro-pill macro-pill-${kind}`);
            mark(pill, macro);
            if (kind !== 'mention') {
                const icon = withClass('i', 'macro-pill-icon fa-solid fa-user');
                icon.ariaHidden = 'true';
                pill.append(icon);
            }
            pill.append(label);
            macros.set(pill, macro);
            return pill;
        },

        /** The macro a pill is for. */
        macroOf: (pill: Element): Macro | undefined => macros.get(pill),

        /** Fills `tooltip` with what a macro is, does, and whom it means. */
        describe(tooltip: HTMLElement, macro: Macro): void {
            mark(tooltip, macro);
            const { name, source, named } = macro;
            const description = withClass('div', 'macro-description', t(DESCRIPTIONS[name]));
            const people = named?.people ?? [];
            const [person] = people;
            if (person !== undefined && named?.isGroup === false) {
                tooltip.replaceChildren(card(person, source), description);
                return;
            }
            const code = withClass('code', '', source);
            if (people.length > 0) {
                const grid = withClass('div', 'macro-people', ...people.map((each) => card(each, null)));
                grid.style.setProperty('--macro-people-columns', String(Math.min(people.length, MAX_COLUMNS)));
                tooltip.replaceChildren(code, grid, description);
                return;
            }
            const { note, label, kind } = contentOf(macro, true);
            const said = kind === 'value' && note === '' ? label : note;
            tooltip.replaceChildren(code, description, ...(said === '' ? [] : [withClass('div', '', said)]));
        },
    };
}
