import {
    NAME_BOX_CLASS,
    NAME_INLINE_CLASS,
    NAME_PICTURE_CLASS,
    NAME_PICTURE_PROPERTY,
    fontFaceCss,
    markCss,
    markVisible,
    thingCss,
} from '@st/protocol/name-styles';
import type { NameStyles, ResolvedNameStyle, ResolvedMark } from '@st/protocol/name-styles';

// Inside it, every name is drawn still: the frame a motion shows readers whose device asks for less motion.
export const NAME_STYLE_STILL_CLASS = 'name-style-still';

// The app's motions (a look names them, `name-style-<name>`): each moves only what no effect sets and nothing that takes
// room, so a motion goes with every effect and moves nothing around the name. A glint passing (shimmer) and a slow
// light (drift) are a mask over the letters; breathe and flicker fade; float lifts the name without moving the line.
const MOTIONS_CSS = [
    `@keyframes name-style-shimmer { from { -webkit-mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); -webkit-mask-size: 250% 100%; mask-size: 250% 100%; -webkit-mask-position: 100% 0; mask-position: 100% 0; } to { -webkit-mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); -webkit-mask-size: 250% 100%; mask-size: 250% 100%; -webkit-mask-position: 0% 0; mask-position: 0% 0; } }`,
    `@keyframes name-style-drift { from { -webkit-mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); -webkit-mask-size: 200% 100%; mask-size: 200% 100%; -webkit-mask-position: 0% 0; mask-position: 0% 0; } to { -webkit-mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); -webkit-mask-size: 200% 100%; mask-size: 200% 100%; -webkit-mask-position: 200% 0; mask-position: 200% 0; } }`,
    '@keyframes name-style-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }',
    '@keyframes name-style-flicker { 0%, 100% { opacity: 1; } 8% { opacity: 0.8; } 12% { opacity: 1; } 40% { opacity: 0.92; } 44% { opacity: 0.7; } 48% { opacity: 1; } 72% { opacity: 0.85; } }',
    '@keyframes name-style-float { 0%, 100% { top: 0; } 50% { top: -0.08em; } }',
    `.${NAME_STYLE_STILL_CLASS} .named { animation: none; }`,
    '@media (prefers-reduced-motion: reduce) { .name-box .named { animation: none; } }',
];

// The note takes no room in the line; a picture side shows only when its thing's look turns it on, and shows the
// thing's own picture unless its look crops it or draws another image.
export const NAME_BASE_CSS = [
    `.${NAME_BOX_CLASS} { position: relative; }`,
    '.named { position: relative; }',
    `.${NAME_BOX_CLASS}::after { position: absolute; left: 50%; bottom: calc(100% - 0.3em); transform: translateX(-50%); font-size: 0.6em; line-height: 1; white-space: nowrap; font-weight: 400; font-style: normal; letter-spacing: normal; opacity: 0.75; pointer-events: none; }`,
    `.${NAME_PICTURE_CLASS}, .${NAME_INLINE_CLASS}::before, .${NAME_INLINE_CLASS} > .named::after { display: none; width: 1.05em; height: 1.05em; border-radius: 50%; vertical-align: -0.16em; margin: 0 0.2em; background: var(${NAME_PICTURE_PROPERTY}) center / cover no-repeat; }`,
    `.${NAME_INLINE_CLASS}::before, .${NAME_INLINE_CLASS} > .named::after { content: ''; }`,
    ...MOTIONS_CSS,
].join('\n');

export type NameStyleSheet = {
    set: (scope: string, nameStyles: NameStyles) => void;
    add: (scope: string, nameStyles: NameStyles) => void;
    drop: (scope: string) => void;
    css: () => string;
    // Whether the trigger mark is drawn at all; true until a view brings it.
    markVisible: () => boolean;
    onMarkVisible: (listener: (visible: boolean) => void) => () => void;
};

type ScopeEntry = { at: number; things: Map<string, ResolvedNameStyle> };

const nameStyleOfThing = (nameStyles: NameStyles, thing: string): ResolvedNameStyle | undefined => {
    const style = nameStyles.things[thing];
    return style === undefined ? undefined : nameStyles.styles[style];
};

// A thing's rules come from the newest scope that draws it, and go when none does.
export function createNameStyleSheet(write: (css: string) => void): NameStyleSheet {
    const byScope = new Map<string, ScopeEntry>();
    let mark: ResolvedMark | null = null;
    const markListeners = new Set<(visible: boolean) => void>();
    let sequence = 0;
    let written: string | null = null;
    let queued = false;

    const css = (): string => {
        const newest = new Map<string, { at: number; nameStyle: ResolvedNameStyle }>();
        for (const { at, things } of byScope.values()) {
            for (const [thing, nameStyle] of things) {
                const known = newest.get(thing);
                if (!known || known.at < at) newest.set(thing, { at, nameStyle });
            }
        }
        const faces = new Map<string, string>();
        const rules: string[] = [];
        for (const [thing, { nameStyle }] of [...newest].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            for (const face of nameStyle.fonts) faces.set(`${face.family}\n${face.url}`, fontFaceCss(face));
            const own = thingCss(thing, nameStyle);
            if (own !== '') rules.push(own);
        }
        return [NAME_BASE_CSS, ...faces.values(), ...rules, ...(mark ? [markCss(mark)] : [])].join('\n');
    };

    const changed = () => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
            queued = false;
            const next = css();
            if (next === written) return;
            written = next;
            write(next);
        });
    };

    const thingsOf = (nameStyles: NameStyles, into = new Map<string, ResolvedNameStyle>()) => {
        for (const thing of Object.keys(nameStyles.things)) {
            const nameStyle = nameStyleOfThing(nameStyles, thing);
            if (nameStyle) into.set(thing, nameStyle);
        }
        return into;
    };

    const takeMark = (nameStyles: NameStyles) => {
        if (!nameStyles.mark) return;
        const was = mark ? markVisible(mark) : true;
        mark = nameStyles.mark;
        const visible = markVisible(mark);
        if (visible !== was) for (const listener of markListeners) listener(visible);
    };

    return {
        set(scope, nameStyles) {
            byScope.set(scope, { at: ++sequence, things: thingsOf(nameStyles) });
            takeMark(nameStyles);
            changed();
        },
        add(scope, nameStyles) {
            byScope.set(scope, { at: ++sequence, things: thingsOf(nameStyles, byScope.get(scope)?.things) });
            takeMark(nameStyles);
            changed();
        },
        drop(scope) {
            if (byScope.delete(scope)) changed();
        },
        css,
        markVisible: () => (mark ? markVisible(mark) : true),
        onMarkVisible(listener) {
            markListeners.add(listener);
            return () => markListeners.delete(listener);
        },
    };
}

export function documentNameStyleSheet(document: Document): NameStyleSheet {
    const style = document.createElement('style');
    style.dataset['nameStyles'] = '';
    document.head.append(style);
    return createNameStyleSheet((css) => {
        style.textContent = css;
    });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

export const isNameStyles = (value: unknown): value is NameStyles =>
    isRecord(value) && isRecord(value['styles']) && isRecord(value['things']);
