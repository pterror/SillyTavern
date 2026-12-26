import { createEffect, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { isText } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useKit, useTextString } from './text.tsx';
import type { UserTextReader } from './text.tsx';
import type { Markdown, UserTextProps } from './api.ts';

export type { Markdown } from './api.ts';

const MARKDOWN = Symbol.for('st.markdown');

type Written = { readonly [MARKDOWN]: true; readonly strings: readonly string[]; readonly holes: readonly Hole[] };
type Hole = Text | Data | number;

// Markdown's punctuation, escaped so a word reads as itself (CommonMark: any ASCII punctuation may be escaped).
const PUNCTUATION = /[!-/:-@[-`{-~]/g;
const escaped = (word: string): string => word.replaceAll(PUNCTUATION, '\\$&');

/** Markdown written in code; each hole is escaped where it is drawn. */
export function markdown(strings: TemplateStringsArray, ...holes: readonly Hole[]): Markdown {
    const written: Written = { [MARKDOWN]: true, strings: [...strings], holes: [...holes] };
    return Object.freeze(written) as unknown as Markdown;
}

const isWritten = (source: unknown): source is Written =>
    typeof source === 'object' && source !== null && Reflect.get(source, MARKDOWN) === true;

// Code (a span or a fence) shows a backslash as itself, so a hole inside one is left as it is: it is inside when the
// static parts before it open more runs of backticks than they close (each part counted alone, as a hole parts runs).
const runs = (part: string): number => part.match(/`+/g)?.length ?? 0;

/** The markdown source of `source`, its holes worded by `word`. */
export function sourceOf(source: Data | Markdown, word: (hole: Text | number) => string): string {
    if (!isWritten(source)) return source as Data;
    let out = source.strings[0] ?? '';
    let opened = runs(out);
    for (const [at, part] of source.strings.slice(1).entries()) {
        const hole = source.holes[at];
        const shown = hole === undefined ? '' : typeof hole === 'string' ? hole : word(hole);
        out += `${opened % 2 === 1 ? shown : escaped(shown)}${part}`;
        opened += runs(part);
    }
    return out;
}

/**
 * Markdown drawn for reading, as chat draws a message: by the root's reader (`Kit.userText`), so chat's grammar,
 * rules and HTML policy apply; without one, the source as it is. A new voice, or a change of `Kit.userTextBy`, draws it with a new reader; a new source
 * or new marks reuse the reader.
 */
export function UserText(props: UserTextProps): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    const numbers = () => new Intl.NumberFormat(kit.locale);
    const source = () => sourceOf(props.source, (hole) => (isText(hole) ? string(hole) : numbers().format(hole)));
    const reader = kit.userText;
    if (reader === undefined)
        return (
            <div data-kit="user-text" class={props.cssName} data-plain="" onClick={() => props.onPress?.(0)}>
                {source()}
            </div>
        );
    let host: HTMLElement | undefined;
    let drawn: UserTextReader | undefined;
    const shown = () => ({ source: source(), marks: props.marks ?? [] });
    createEffect(
        () => ({ voice: props.voice, by: kit.userTextBy?.() }),
        ({ voice }) => {
            if (host === undefined) return;
            drawn?.stop();
            host.replaceChildren();
            drawn = reader(host, voice);
            const now = untrack(shown);
            drawn.show(now.source, now.marks);
        },
        { defer: true },
    );
    createEffect(shown, (now) => {
        drawn?.show(now.source, now.marks);
    });
    onCleanup(() => drawn?.stop());
    return (
        <div
            data-kit="user-text"
            class={props.cssName}
            onClick={(event: MouseEvent) => {
                if (props.onPress === undefined) return;
                const at = drawn?.pressed(event) ?? null;
                if (at !== null) props.onPress(at);
            }}
            ref={(element) => {
                host = element;
                drawn = reader(
                    element,
                    untrack(() => props.voice),
                );
            }}
        />
    );
}
