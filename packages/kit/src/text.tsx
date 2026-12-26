import { For, createContext, createMemo, useContext } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { drawnOf, holesOf, isPiece, keyOf, segmentsOf, textString } from '@st/protocol/text';
import type { Segment, Text, TextEnv } from '@st/protocol/text';
import type { Voice } from '@st/protocol/voice';
import type { DocumentEdits, TextDocument, TextMark } from './api.ts';
import type { IconName } from './icons.tsx';

/** What the kit asks of the app to draw text: read on each draw, so a change redraws without a reload. */
export type Kit = {
    /** The locale's template for a key; undefined: the key itself, in English. */
    readonly translate: (key: string) => string | undefined;
    /** A BCP 47 tag, for numbers. */
    readonly locale: string;
    /** A command's current binding, formatted (`[keys:command-id]` marks). */
    readonly keys: (command: string) => string | undefined;
    /** A registered command, for `Button command`. */
    readonly command: (command: string) => KitCommand | undefined;
    /**
     * Draws user text (markdown) into `host` as chat draws a message spoken in `voice`; without it, `UserText` draws
     * the source.
     */
    readonly userText?: ((host: HTMLElement, voice: Voice | undefined) => UserTextReader) | undefined;
    /** Draws an editor of a shared document into `host`, as chat edits a message; without it, a plain text area. */
    readonly userTextEditor?: ((host: HTMLElement, editing: UserTextEditing) => UserTextEditorDrawn) | undefined;
    /**
     * Binds the user's keys for finishing and canceling a field (`focus.confirm`, `focus.cancel`) while focus is in
     * `element`; returns what unbinds them. A handler returns false to leave the key alone.
     */
    readonly editKeys?: ((element: HTMLElement, keys: EditKeys) => () => void) | undefined;
    /** A date as the user's date format words it (a message's date); without it, the locale's medium date and time. */
    readonly date?: ((at: number | string) => string) | undefined;
    /** The user's icons-only setting: each tab shows its icon or picture alone, its label as its tooltip. */
    readonly iconsOnly?: (() => boolean) | undefined;
};

export type EditKeys = {
    readonly confirm: (event: Event) => boolean | void;
    readonly cancel: (event: Event) => boolean | void;
};

/**
 * `show`: draws `source` with `marks` marked (none for no marks). `pressed`: the offset in the source a click was at,
 * or null where the click was the drawn text's own (a link, a control, a selection made).
 */
export type UserTextReader = {
    readonly show: (source: string, marks: readonly TextMark[]) => void;
    readonly pressed: (event: MouseEvent) => number | null;
    readonly stop: () => void;
};
/** The label and placeholder are worded already: the root's editor takes strings. */
export type UserTextEditing = {
    readonly document: TextDocument;
    /** Focused once drawn, the caret at this offset, where given. */
    readonly at: number | undefined;
    readonly voice: Voice | undefined;
    readonly label: string;
    readonly placeholder: string;
    readonly find: boolean;
};
export type UserTextEditorDrawn = DocumentEdits & { readonly stop: () => void };

export type KitCommand = {
    readonly label: Text;
    readonly icon?: IconName | undefined;
    readonly run: () => PromiseLike<unknown> | void;
};

const ENGLISH: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const KitContext = createContext<Kit>(ENGLISH);

export const KitProvider = KitContext;

export const useKit = (): Kit => useContext(KitContext);

function envOf(kit: Kit): TextEnv {
    const numbers = new Intl.NumberFormat(kit.locale);
    return {
        translate: (key) => kit.translate(key),
        number: (value) => numbers.format(value),
        keys: (command) => kit.keys(command) ?? '',
    };
}

/** A Text as a plain string, for what can't hold markup: accessible names, option labels. */
export function useTextString(): (text: Text) => string {
    const kit = useKit();
    return (text) => textString(text, envOf(kit));
}

/** A Text drawn with its marks: emphasis, code, a command's keys, and its pieces. */
export function TextView(props: { text: Text }): JSX.Element {
    const kit = useKit();
    const env = createMemo(() => envOf(kit));
    const segments = createMemo(() => segmentsOf(env().translate?.(keyOf(props.text)) ?? keyOf(props.text)));
    const draw = (segment: Segment): JSX.Element => {
        if ('plain' in segment) return segment.plain;
        if ('keys' in segment) return <kbd data-part="keys">{env().keys?.(segment.keys)}</kbd>;
        if ('emphasis' in segment) return <em>{segment.emphasis.map(draw)}</em>;
        if ('code' in segment) return <code>{segment.code.map(draw)}</code>;
        const hole = holesOf(props.text).at(segment.hole);
        if (hole === undefined) return null;
        if (typeof hole === 'number') return env().number?.(hole);
        if (typeof hole === 'string') return hole;
        // `piece` (index.ts) holds what it draws already drawn.
        if (isPiece(hole)) return drawnOf(hole) as JSX.Element;
        return <TextView text={hole} />;
    };
    return <For each={segments()}>{(segment) => draw(segment)}</For>;
}
