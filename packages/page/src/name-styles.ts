import {
    NAME_BOX_CLASS,
    NAME_INLINE_CLASS,
    NAME_PICTURE_CLASS,
    NAME_PICTURE_PROPERTY,
    NAME_STYLE_STILL_CLASS,
    fontFaceCss,
    markCss,
    markVisible,
    thingCss,
} from '@st/protocol/name-styles';
import type { NameStyles, ResolvedNameStyle, ResolvedMark } from '@st/protocol/name-styles';

// Keyframes `name-style-<name>`, referenced by styles. Each animates only properties no effect sets and nothing that
// affects layout, so any motion combines with any effect without moving surrounding text. shimmer and drift animate a
// mask; breathe and flicker animate opacity; float animates `top` on a relatively positioned span.
const MOTIONS_CSS = [
    `@keyframes name-style-shimmer { from { -webkit-mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); -webkit-mask-size: 250% 100%; mask-size: 250% 100%; -webkit-mask-position: 100% 0; mask-position: 100% 0; } to { -webkit-mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); mask-image: linear-gradient(100deg, #000 40%, rgb(0 0 0 / 45%) 50%, #000 60%); -webkit-mask-size: 250% 100%; mask-size: 250% 100%; -webkit-mask-position: 0% 0; mask-position: 0% 0; } }`,
    `@keyframes name-style-drift { from { -webkit-mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); -webkit-mask-size: 200% 100%; mask-size: 200% 100%; -webkit-mask-position: 0% 0; mask-position: 0% 0; } to { -webkit-mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); mask-image: linear-gradient(90deg, #000, rgb(0 0 0 / 55%), #000); -webkit-mask-size: 200% 100%; mask-size: 200% 100%; -webkit-mask-position: 200% 0; mask-position: 200% 0; } }`,
    '@keyframes name-style-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }',
    '@keyframes name-style-flicker { 0%, 100% { opacity: 1; } 8% { opacity: 0.8; } 12% { opacity: 1; } 40% { opacity: 0.92; } 44% { opacity: 0.7; } 48% { opacity: 1; } 72% { opacity: 0.85; } }',
    '@keyframes name-style-float { 0%, 100% { top: 0; } 50% { top: -0.08em; } }',
    `.${NAME_STYLE_STILL_CLASS} .named { animation: none; }`,
    '@media (prefers-reduced-motion: reduce) { .name-box .named { animation: none; } }',
];

// The note (`::after`) is absolutely positioned so it takes no line space. Picture slots are hidden until a thing's
// style enables a side; they show the thing's picture unless the style crops or replaces it.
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
    // True until a view supplies the mark setting.
    markVisible: () => boolean;
    onMarkVisible: (listener: (visible: boolean) => void) => () => void;
};

// An id follows from its style's content, so what keeps its id keeps its look.
type Look = { id: string; style: ResolvedNameStyle };
type Scope = { at: number; things: Map<string, Look> };

// A thing's rules come from the most recently set scope containing it, and are removed when no scope does. A change costs
// what the scope holds, and writes only if a look changed.
export function createNameStyleSheet(write: (css: string) => void): NameStyleSheet {
    const byScope = new Map<string, Scope>();
    const drawn = new Map<string, string>();
    // Of the drawn things that have any.
    const rules = new Map<string, { css: string; fonts: ResolvedNameStyle['fonts'] }>();
    let mark: ResolvedMark | null = null;
    const markListeners = new Set<(visible: boolean) => void>();
    let sequence = 0;
    let written: string | null = null;
    let queued = false;

    const css = (): string => {
        const faces = new Map<string, string>();
        const own: string[] = [];
        for (const [, rule] of [...rules].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            for (const face of rule.fonts) faces.set(`${face.family}\n${face.url}`, fontFaceCss(face));
            if (rule.css !== '') own.push(rule.css);
        }
        return [NAME_BASE_CSS, ...faces.values(), ...own, ...(mark ? [markCss(mark)] : [])].join('\n');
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

    const draw = (thing: string, { id, style }: Look) => {
        if (drawn.get(thing) === id) return;
        drawn.set(thing, id);
        const rule = { css: thingCss(thing, style), fonts: style.fonts };
        if (rule.css !== '' || rule.fonts.length > 0) rules.set(thing, rule);
        else if (!rules.delete(thing)) return;
        changed();
    };

    // For a thing its newest scope let go of.
    const drawFromRest = (thing: string) => {
        let newest: Scope | undefined;
        for (const scope of byScope.values())
            if (scope.things.has(thing) && (newest === undefined || newest.at < scope.at)) newest = scope;
        const look = newest?.things.get(thing);
        if (look) {
            draw(thing, look);
            return;
        }
        drawn.delete(thing);
        if (rules.delete(thing)) changed();
    };

    const take = (scope: string, { styles, things: carried }: NameStyles, things: Map<string, Look>) => {
        const looks = new Map(Object.entries(styles).map(([id, style]) => [id, { id, style }]));
        for (const [thing, id] of Object.entries(carried)) {
            const look = looks.get(id);
            if (look) things.set(thing, look);
        }
        const before = byScope.get(scope)?.things;
        byScope.set(scope, { at: ++sequence, things });
        for (const [thing, look] of things) draw(thing, look);
        if (before) for (const thing of before.keys()) if (!things.has(thing)) drawFromRest(thing);
    };

    const takeMark = (nameStyles: NameStyles) => {
        if (!nameStyles.mark) return;
        const was = mark ? markVisible(mark) : true;
        mark = nameStyles.mark;
        changed();
        const visible = markVisible(mark);
        if (visible !== was) for (const listener of markListeners) listener(visible);
    };

    return {
        set(scope, nameStyles) {
            take(scope, nameStyles, new Map());
            takeMark(nameStyles);
        },
        add(scope, nameStyles) {
            take(scope, nameStyles, new Map(byScope.get(scope)?.things));
            takeMark(nameStyles);
        },
        drop(scope) {
            const things = byScope.get(scope)?.things;
            if (!things) return;
            byScope.delete(scope);
            for (const thing of things.keys()) drawFromRest(thing);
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
