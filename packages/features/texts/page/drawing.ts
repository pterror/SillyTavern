import type { Parser } from '@lezer/common';
import { GFM, parser as markdownParser } from '@lezer/markdown';
import type { Rules, Widget } from '@pterror/interact-text/rules';
import { viewer } from '@pterror/interact-text/viewer';
import type { Overlay, Viewer } from '@pterror/interact-text/viewer';
import type { UserTextReader } from '@st/kit/host';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { sameValue, voiceOf } from '@st/protocol/voice';
import type { TextVoice, Voice } from '@st/protocol/voice';
import { dialect } from './dialect.ts';
import type { DialectOptions } from './dialect.ts';
import { EMOJIS } from './emojis.ts';
import { entryNames } from './entry-names.ts';
import { fadeIn } from './fade-in.ts';
import { codeHighlighting } from './highlight.ts';
import { htmlInText } from './html-in-text.ts';
import { look, textWidget } from './look.ts';
import type { Drawn } from './look.ts';
import { macrosInCode } from './macros-in-literal.ts';
import { namesOf } from './names.ts';
import type { NameMacro, Named, Names } from './names.ts';
import type { Pills } from './pills.ts';
import { OUTSIDE } from './policy.ts';
import { positionPressed } from './pressed.ts';
import type { Showing } from './settings.ts';
import { triggerMarks } from './trigger-marks.ts';

const TEXT_CLASS = 'chat-text message-text';

/** How a text without a voice reads: as a message that nobody in particular wrote. */
const UNSAID: TextVoice = { reads: 'message' };
export const spokenIn = (voice: Voice | undefined): TextVoice => (voice === undefined ? UNSAID : voiceOf(voice));

const NOTES: DialectOptions = {};
const LITERAL: DialectOptions = { encodeTags: true };

export const parserFor = (options: DialectOptions): Parser =>
    markdownParser.configure([
        GFM,
        macrosInCode,
        ...(options.encodeTags === true ? [] : [htmlInText]),
        ...dialect({ ...options, emojis: EMOJIS }),
    ]);

/** Whether a model wrote any of `[from, to)`, in a text of `voice`: a name there isn't filled in when sent either. */
export const isGenerated = ({ reads, generated = [] }: TextVoice, from: number, to: number): boolean =>
    reads === 'reasoning' || generated.some(([start, end]) => start < to && from < (end ?? Infinity));

/** The offset where two texts first differ. */
function firstChange(before: string, after: string): number {
    let at = 0;
    while (at < before.length && at < after.length && before[at] === after[at]) at++;
    return at;
}

/** Ranges that change by themselves. */
function overlayOf(ranges: Overlay['ranges']): { overlay: Overlay; changed: () => void } {
    const listeners = new Set<() => void>();
    return {
        overlay: {
            ranges,
            watch(listener) {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        changed: () => {
            for (const listener of listeners) listener();
        },
    };
}

/** A grammar and the rules its texts are drawn by. */
type Kind = { readonly grammar: Parser; readonly rules: Rules };

/**
 * What a drawn text was drawn from, besides its source: it is drawn again only when one of these changes. Null: it
 * asked for nothing of the sort.
 */
type Used = {
    readonly names: Map<NameMacro, Named | undefined>;
    generated: TextVoice['generated'] | null;
    outside: boolean | null;
    plays: boolean | null;
};

const nothingUsed = (): Used => ({ names: new Map(), generated: null, outside: null, plays: null });

export type Drawing = ReturnType<typeof createDrawing>;

/** Where texts are: they follow its settings. */
export type Place = {
    /** The dialect of messages there. */
    readonly message: () => DialectOptions;
    /** What the names stand for in a text that doesn't say. */
    readonly names: () => Names;
    readonly showing: Showing;
};

/**
 * Draws texts for reading. The rules of a kind are shared by its texts, and drawing is synchronous, so what is being
 * drawn is held here for the rules to ask.
 */
export function createDrawing({ pills, t }: { pills: () => Pills; t: (text: Text) => string }) {
    const highlighting = codeHighlighting();
    /** Addresses on other sites that the user asked for. */
    const askedFor = new Set<string>();
    let scopes = 0;

    let drawn: Drawn | null = null;
    const now = (): Drawn => {
        if (drawn === null) throw new Error('No text is being drawn');
        return drawn;
    };
    const drawing = (what: Drawn, draw: () => void) => {
        const before = drawn;
        drawn = what;
        try {
            draw();
        } finally {
            drawn = before;
        }
    };

    const kindFor = (options: DialectOptions): Kind => ({
        grammar: parserFor(options),
        rules: look({ emojis: EMOJIS, reasoningMarkers: options.reasoningMarkers, now }),
    });
    const notes = kindFor(NOTES);
    const literal = kindFor(LITERAL);
    const plain: Kind = {
        grammar: literal.grammar,
        rules: look({ emojis: EMOJIS, reasoningMarkers: undefined, now, html: () => undefined }),
    };

    const makeViewer = (kind: Kind, textClass: string, overlays: readonly Overlay[]): Viewer =>
        viewer({ ...kind, overlays: [highlighting, ...overlays], textClass });

    const asks = (addresses: readonly string[]): Record<string, string> => {
        const site = URL.parse(addresses[0] ?? '', document.location.href)?.host ?? addresses[0] ?? '';
        return {
            [OUTSIDE]: JSON.stringify(addresses),
            'aria-label': t(text`Show media from ${site as Data}`),
            title: addresses.join('\n'),
        };
    };

    const loads = ({ outside, present = [] }: TextVoice, { mediaAllowed }: Showing, address?: string): boolean =>
        outside === true || mediaAllowed(present) || (address !== undefined && askedFor.has(address));

    const newScope = () => `text-scope-${++scopes}`;
    /** The class that `<style>`s in a text of `voice` reach. */
    const scopeOf = ({ place }: TextVoice, own: string): string =>
        place === undefined ? own : `texts-of-${place.replace(/[^\w-]/g, '')}`;
    const classOf = (voice: TextVoice, scope: string): string =>
        `${TEXT_CLASS}${voice.reads === 'reasoning' ? ' reasoning-text' : ''} ${scope}`;

    const pillWidget = (name: NameMacro, source: string, named: Named | undefined): Widget => ({
        eq: () => false,
        toDOM() {
            const pill = pills().pill({ name, source, named });
            pill.classList.add('macro-value');
            return pill;
        },
    });

    /** What the rules are answered for a text; `used` is told what they asked for. */
    const answersFor = (voice: TextVoice, names: Names, showing: Showing, scope: string, used: Used): Drawn => {
        const named = (name: NameMacro) => {
            used.names.set(name, names[name]);
            return names[name];
        };
        const isLiteral = (from: number, to: number) => {
            used.generated = voice.generated;
            return isGenerated(voice, from, to);
        };
        return {
            named,
            isLiteral,
            macro: (name, source, from) =>
                isLiteral(from, from + source.length) ? textWidget(source) : pillWidget(name, source, named(name)),
            loads(address) {
                used.outside = loads(voice, showing);
                return loads(voice, showing, address);
            },
            plays() {
                used.plays = showing.autoplay();
                return used.plays;
            },
            styleScope: `.${scope} `,
            asks,
        };
    };

    /** Its names as written. */
    const drawnOnce = (kind: Kind, source: string): HTMLElement => {
        const made = makeViewer(kind, TEXT_CLASS, []);
        const showing: Showing = { mediaAllowed: () => false, autoplay: () => false, fadesIn: () => false };
        drawing(answersFor({ reads: 'reasoning' }, {}, showing, '', nothingUsed()), () => made.setText(source));
        return made.element;
    };

    return {
        /** `source` without links, images or HTML. */
        plainly: (source: string): HTMLElement => drawnOnce(plain, source),
        /** The text that `source` shows. */
        reads: (source: string): string => drawnOnce(notes, source).textContent,

        /** For texts at `place`: call `settingsChanged` when any of its settings does. */
        at({ message, names: namesHere, showing }: Place) {
            const redraws = new Set<() => void>();
            let messages: { options: DialectOptions; kind: Kind } | null = null;
            const optionsOf = ({ reads }: TextVoice): DialectOptions =>
                reads === 'notes' ? NOTES : reads === 'literal' ? LITERAL : message();
            const kindOf = (voice: TextVoice): Kind => {
                const options = optionsOf(voice);
                if (options === NOTES) return notes;
                if (options === LITERAL) return literal;
                if (messages === null || !sameValue(messages.options, options))
                    messages = { options, kind: kindFor(options) };
                return messages.kind;
            };

            const namesIn = ({ names, scope }: TextVoice): Names =>
                names !== undefined && names !== null ? namesOf(names) : scope === undefined ? namesHere() : {};

            /** Draws a text into `host`, and again only what a change of it, its voice or the settings changes. */
            const reader = (host: HTMLElement, overlays: readonly Overlay[] = []): UserTextReader => {
                const ownScope = newScope();
                let voice = UNSAID;
                let source: string | null = null;
                let marks: Parameters<UserTextReader['show']>[1] = [];
                let used = nothingUsed();
                let answers = answersFor(voice, {}, showing, '', used);
                let made: { kind: Kind; textClass: string; viewer: Viewer } | null = null;

                const marked = overlayOf(() => marks.map(({ from, to }) => ({ from, to, class: 'match' })));
                const entries = overlayOf(() => entryNames(source ?? '', voice.entries ?? []));
                const triggers = overlayOf(() => triggerMarks(source ?? '', voice.triggers ?? []));
                const fade = fadeIn();

                const isStale = (): boolean => {
                    const names = namesIn(voice);
                    return (
                        [...used.names].some(([name, named]) => !sameValue(named, names[name])) ||
                        (used.generated !== null && !sameValue(used.generated ?? [], voice.generated ?? [])) ||
                        (used.outside !== null && used.outside !== loads(voice, showing)) ||
                        (used.plays !== null && used.plays !== showing.autoplay())
                    );
                };

                const draw = (isAnew = false) => {
                    if (source === null) return;
                    const whole = source;
                    const scope = scopeOf(voice, ownScope);
                    const kind = kindOf(voice);
                    const textClass = classOf(voice, scope);
                    if (made === null || made.kind !== kind || made.textClass !== textClass) {
                        made?.viewer.stop();
                        // A mark is around the names in it, so that their looks can't take its line away.
                        const drawnOver = [...overlays, triggers.overlay, entries.overlay, marked.overlay, fade];
                        made = { kind, textClass, viewer: makeViewer(kind, textClass, drawnOver) };
                        host.replaceChildren(made.viewer.element);
                        used = nothingUsed();
                    } else if (isAnew || isStale()) {
                        const { viewer: shown } = made;
                        drawing(answers, () => shown.setText(''));
                        used = nothingUsed();
                    }
                    answers = answersFor(voice, namesIn(voice), showing, scope, used);
                    const { viewer: shown } = made;
                    drawing(answers, () => shown.setText(whole));
                };
                const redraw = () => {
                    draw();
                };
                redraws.add(redraw);

                const onClick = (event: MouseEvent) => {
                    const button = event.target instanceof Element ? event.target.closest(`button[${OUTSIDE}]`) : null;
                    if (button === null) return;
                    // `pressed` leaves out what was dealt with.
                    event.preventDefault();
                    for (const address of JSON.parse(button.getAttribute(OUTSIDE) ?? '[]') as string[])
                        askedFor.add(address);
                    draw(true);
                };
                host.addEventListener('click', onClick);

                return {
                    show(next, nextMarks, given) {
                        const before = { voice, source, marks };
                        voice = spokenIn(given);
                        source = next;
                        marks = nextMarks;
                        // What is there when the text is first drawn wasn't added to it.
                        if (before.source !== null && voice.streamed === true && showing.fadesIn())
                            fade.added(firstChange(before.source, next), next.length);
                        draw();
                        drawing(answers, () => {
                            if (!sameValue(before.voice.entries ?? [], voice.entries ?? [])) entries.changed();
                            if (!sameValue(before.voice.triggers ?? [], voice.triggers ?? [])) triggers.changed();
                            if (!sameValue(before.marks, marks)) marked.changed();
                        });
                    },
                    pressed: (event) =>
                        positionPressed(event, host, (node, offset) => made?.viewer.positionAt(node, offset)),
                    stop() {
                        redraws.delete(redraw);
                        host.removeEventListener('click', onClick);
                        made?.viewer.stop();
                    },
                };
            };

            return {
                reader,
                settingsChanged() {
                    for (const redraw of redraws) redraw();
                },
                /** How an editor of a text of `voice` draws it. `ask`: what its names stand for, and its pills. */
                editing(voice: TextVoice, ownScope: string, ask: () => Pick<Drawn, 'named' | 'isLiteral' | 'macro'>) {
                    const scope = scopeOf(voice, ownScope);
                    const options = optionsOf(voice);
                    const answers = (): Drawn => ({
                        ...ask(),
                        loads: (address) => loads(voice, showing, address),
                        plays: showing.autoplay,
                        styleScope: `.${scope} `,
                        asks: null,
                    });
                    return {
                        options,
                        grammar: kindOf(voice).grammar,
                        rules: look({
                            emojis: EMOJIS,
                            reasoningMarkers: options.reasoningMarkers,
                            now: answers,
                        }),
                        textClass: classOf(voice, scope),
                    };
                },
                /** Runs `redraw` when the settings change; returns what ends it. */
                onSettings(redraw: () => void) {
                    redraws.add(redraw);
                    return () => void redraws.delete(redraw);
                },
            };
        },
        newScope,
    };
}

export type TextsAt = ReturnType<Drawing['at']>;
