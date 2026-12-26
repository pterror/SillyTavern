import type { Thumbnail } from '@st/protocol';
import type { NameValues, PersonAbout } from '@st/protocol/voice';

/** The macros a text can have; every other `{{…}}` is text. */
export type NameMacro = 'user' | 'char' | 'group';

const NAME = String.raw`\{\{\s*(char|user|group)\s*\}\}`;

/** At the start of a string. */
export const NAME_MACRO_HERE = new RegExp(`^${NAME}`, 'i');

const ALL = new RegExp(NAME, 'gi');

/** The name macros of `text`; `to` is exclusive. */
export const nameMacrosIn = (text: string): { from: number; to: number; name: NameMacro }[] =>
    [...text.matchAll(ALL)].map((match) => ({
        from: match.index,
        to: match.index + match[0].length,
        name: (match[1] ?? '').toLowerCase() as NameMacro,
    }));

/** `{{ User }}`: `user`. Null for anything else. */
export const nameMacroOf = (source: string): NameMacro | null => {
    const [first] = nameMacrosIn(source);
    return first !== undefined && first.from === 0 && first.to === source.length ? first.name : null;
};

/** `value`: null where only sending says. `people`: whom it means, where that is known; `isGroup`: as one of several. */
export type Named = {
    readonly value: string | null;
    readonly people: readonly PersonAbout[];
    readonly isGroup: boolean;
};

/** Left out: not known. */
export type Names = Readonly<Partial<Record<NameMacro, Named>>>;

const known = new WeakMap<NameValues, Names>();

const isMention = (name: NameMacro): name is 'user' | 'char' => name !== 'group';

function namedBy(name: NameMacro, value: string | null, about: NameValues['about']): Named {
    const told = about?.[name];
    if (typeof told === 'object') return { value, people: told, isGroup: true };
    if (!isMention(name) || value === null || value.trim() === '') return { value, people: [], isGroup: false };
    const picture: Thumbnail | null = about?.pictures?.[name] ?? null;
    return { value, people: [{ name: value, picture, about: told ?? '' }], isGroup: false };
}

/** The names by macro, whichever way each was written. */
export function namesOf(given: NameValues | null | undefined): Names {
    if (given === null || given === undefined) return {};
    const before = known.get(given);
    if (before !== undefined) return before;
    const names: Partial<Record<NameMacro, Named>> = {};
    for (const [source, value] of Object.entries(given.values)) {
        const name = nameMacroOf(source);
        if (name !== null) names[name] = namedBy(name, value, given.about);
    }
    known.set(given, names);
    return names;
}

/** `text` with the names that are known filled in. */
export function withNames(text: string, names: Names): string {
    let out = '';
    let at = 0;
    for (const { from, to, name } of nameMacrosIn(text)) {
        out += text.slice(at, from) + (names[name]?.value ?? text.slice(from, to));
        at = to;
    }
    return out + text.slice(at);
}
