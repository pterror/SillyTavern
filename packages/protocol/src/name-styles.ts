// Lowest first: each property comes from the highest active state that sets it, else from `rest`.
export const NAME_STYLE_STATES = ['rest', 'messageHover', 'wordHover', 'selected'] as const;

export type NameStyleState = (typeof NAME_STYLE_STATES)[number];

export type Declaration = { property: string; value: string };

export type FontFace = { family: string; url: string; format: string };

// Visible part of the picture in a small picture, as fractions of the picture's width and height.
export type PictureCrop = { x: number; y: number; width: number; height: number };

// `layers` declarations are already sanitized and emitted verbatim. `picture.image`: URL drawn instead of the thing's
// own picture; `picture.crop`: the part of it shown.
export type ResolvedNameStyle = {
    layers: Partial<Record<NameStyleState, Declaration[]>>;
    picture: { before: boolean; after: boolean; crop: PictureCrop | null; image: string | null };
    note: string | null;
    fonts: FontFace[];
};

// Marks have no selected state. `earlierReply`: rest state of a mark whose entry was triggered in a reply other than
// the chat's latest; hover states draw it like a mark in the latest reply.
export const MARK_STATES = ['rest', 'earlierReply', 'messageHover', 'wordHover'] as const;
export type MarkState = (typeof MARK_STATES)[number];
export const MARK_STYLES = ['dotted', 'dashed', 'large-dots', 'none'] as const;
export type MarkStyle = (typeof MARK_STYLES)[number];
// `color`: sanitized CSS color. `opacity` (0 to 1) fades the mark only, never the text.
export type MarkLayer = { style: MarkStyle; color: string; opacity: number };
export type ResolvedMark = Record<MarkState, MarkLayer>;

export const TRIGGER_MARK_CLASS = 'trigger-mark';
// Added next to TRIGGER_MARK_CLASS on marks in replies other than the chat's latest.
export const TRIGGER_MARK_EARLIER_CLASS = 'trigger-mark-earlier';

// Style ids derive from content, so an id always means the same look. `things` maps the drawn things that have a look to
// its id, and those that lost theirs to NO_NAME_STYLE_ID: a part merged into a view can't take a thing out of it. Other
// drawn things are left out, as a view may draw thousands.
export type NameStyles = {
    styles: Record<string, ResolvedNameStyle>;
    things: Record<string, string>;
    mark?: ResolvedMark;
};

export const NO_NAME_STYLE_ID = 'none';

// Name renderer input. `thing`: entity id (or `bookmark-<id>`); `labelKind`: what `text` is.
export type Named = { thing: string; text: string; labelKind: 'name' | 'title' | 'excerpt' };

export const EMPTY_NAME_STYLES: NameStyles = { styles: {}, things: {} };

// Styles of everything a tab draws, with each style's edit. Every tab keeps this view open.
export const RENDERED_VIEW = 'nameStyles.rendered';

// Ancestor whose hover/focus triggers the `messageHover` state: a chat message, a card, a row.
export const NAME_STYLE_SCOPE_CLASS = 'name-style-scope';
// Set on a name's element while its thing is selected.
export const NAME_STYLE_SELECTED_ATTRIBUTE = 'data-selected';
// On an ancestor of names, forces `messageHover` / `wordHover` (used by the Look screen's scenes and state preview).
export const NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS = 'name-style-force-message-hover';
export const NAME_STYLE_FORCE_WORD_HOVER_CLASS = 'name-style-force-word-hover';
// On an ancestor of names, stops their motion, as `prefers-reduced-motion` does.
export const NAME_STYLE_STILL_CLASS = 'name-style-still';

export const nameStyleClass = (thing: string): string => `name-style-${thing}`;

// Wrapper around a name's span; holds its pictures and carries its note.
export const NAME_BOX_CLASS = 'name-box';
export const nameStyleBoxClass = (thing: string): string => `name-style-box-${thing}`;
export const NAME_PICTURE_CLASS = 'name-picture';
// Custom property set on a small picture's box to the thing's own picture.
export const NAME_PICTURE_PROPERTY = '--name-picture';
export const namePictureClass = (side: 'before' | 'after'): string => `${NAME_PICTURE_CLASS}-${side}`;
// Name box wrapped around existing text (a link in a message), which can't contain picture elements: its pictures are
// the box's ::before and the name's ::after.
export const NAME_INLINE_CLASS = 'name-inline';

// Name box of a name in a message's text.
export const NAME_IN_MESSAGE_CLASS = 'chat-name';
// On an ancestor of messages: `off` draws the names in their texts as plain text.
export const MESSAGE_NAME_LOOKS_ATTRIBUTE = 'data-name-looks';
const plainName = `[${MESSAGE_NAME_LOOKS_ATTRIBUTE}="off"] .${NAME_IN_MESSAGE_CLASS}`;
/** Ends the selector of what a look draws, adding no specificity: names drawn as plain text have no look. */
export const HAS_LOOK = `:where(:not(${plainName}, ${plainName} *))`;

export const nameClass = (named: Pick<Named, 'thing' | 'labelKind'>): string =>
    `named named-${named.labelKind} ${nameStyleClass(named.thing)}`;

// Every state's selector has single-class specificity, so states win by order alone.
export function nameStyleSelector(thing: string, state: NameStyleState): string {
    const own = `.${nameStyleClass(thing)}${HAS_LOOK}`;
    switch (state) {
        case 'rest':
            return own;
        case 'messageHover':
            return `:where(.${NAME_STYLE_SCOPE_CLASS}:hover, .${NAME_STYLE_SCOPE_CLASS}:focus-within, .${NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS}) ${own}`;
        case 'wordHover':
            return `${own}:where(:hover, :focus-visible, .${NAME_STYLE_FORCE_WORD_HOVER_CLASS} *)`;
        case 'selected':
            return `${own}:where([${NAME_STYLE_SELECTED_ATTRIBUTE}])`;
    }
}

export function nameStyleCss(thing: string, nameStyle: ResolvedNameStyle): string {
    const rules: string[] = [];
    for (const state of NAME_STYLE_STATES) {
        const declarations = nameStyle.layers[state];
        if (!declarations || declarations.length === 0) continue;
        const body = declarations.map(({ property, value }) => `${property}: ${value};`).join(' ');
        rules.push(`${nameStyleSelector(thing, state)} { ${body} }`);
    }
    return rules.join('\n');
}

const cssString = (text: string): string =>
    `"${text.replace(/[^\w ,.:!?'()-]/gu, (c) => `\\${c.codePointAt(0)?.toString(16) ?? ''} `)}"`;

const percent = (n: number): string => `${Math.round(n * 10_000) / 100}%`;

// Background for a small picture's box: the picture scaled and offset so `crop` fills the box.
export function cropCss(crop: PictureCrop): string {
    const at = (start: number, size: number) => (size >= 1 ? '0%' : percent(start / (1 - size)));
    return `background-size: ${percent(1 / crop.width)} ${percent(1 / crop.height)}; background-position: ${at(crop.x, crop.width)} ${at(crop.y, crop.height)};`;
}

// CSS for the pictures, their image/crop, and the note. All sit around the name's span, never inside it.
export function nameStylePlacementCss(thing: string, nameStyle: ResolvedNameStyle): string {
    const box = `.${nameStyleBoxClass(thing)}${HAS_LOOK}`;
    const inline = {
        before: `${box}.${NAME_INLINE_CLASS}::before`,
        after: `${box}.${NAME_INLINE_CLASS} > .named::after`,
    };
    const rules: string[] = [];
    for (const side of ['before', 'after'] as const) {
        if (nameStyle.picture[side]) {
            rules.push(`${box} > .${namePictureClass(side)} { display: inline-block; }`);
            rules.push(`${inline[side]} { display: inline-block; }`);
        }
    }
    const shows = [
        ...(nameStyle.picture.image === null ? [] : [`background-image: url("${nameStyle.picture.image}");`]),
        ...(nameStyle.picture.crop === null ? [] : [cropCss(nameStyle.picture.crop)]),
    ];
    if (shows.length > 0) {
        rules.push(`${box} > .${NAME_PICTURE_CLASS}, ${inline.before}, ${inline.after} { ${shows.join(' ')} }`);
    }
    if (nameStyle.note !== null) rules.push(`${box}::after { content: ${cssString(nameStyle.note)}; }`);
    return rules.join('\n');
}

export const thingCss = (thing: string, nameStyle: ResolvedNameStyle): string =>
    [nameStyleCss(thing, nameStyle), nameStylePlacementCss(thing, nameStyle)].filter((css) => css !== '').join('\n');

// Zero specificity (`:where`), so custom CSS can restyle marks by class alone; states win by order.
export function markSelector(state: MarkState): string {
    const mark = `.${TRIGGER_MARK_CLASS}`;
    switch (state) {
        case 'rest':
            return `:where(${mark})`;
        case 'earlierReply':
            return `:where(${mark}.${TRIGGER_MARK_EARLIER_CLASS})`;
        case 'messageHover':
            return `:where(.${NAME_STYLE_SCOPE_CLASS}:hover, .${NAME_STYLE_SCOPE_CLASS}:focus-within, .${NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS}) :where(${mark})`;
        case 'wordHover':
            return `:where(${mark}:hover, ${mark}:focus-visible, .${NAME_STYLE_FORCE_WORD_HOVER_CLASS} ${mark})`;
    }
}

// Underline on the mark span itself, so names inside it can't remove it; opacity fades only the line.
export function markDeclarations({ style, color, opacity }: MarkLayer): string {
    if (style === 'none') return 'text-decoration-line: none;';
    const paint =
        opacity >= 1 ? color : `color-mix(in srgb, ${color} ${Math.round(opacity * 1000) / 10}%, transparent)`;
    const large = style === 'large-dots';
    return [
        'text-decoration-line: underline;',
        `text-decoration-style: ${style === 'dashed' ? 'dashed' : 'dotted'};`,
        `text-decoration-color: ${paint};`,
        `text-decoration-thickness: ${large ? '0.2em' : 'auto'};`,
        `text-underline-offset: ${large ? '0.2em' : 'auto'};`,
    ].join(' ');
}

export const markCss = (mark: ResolvedMark): string =>
    MARK_STATES.map((state) => `${markSelector(state)} { ${markDeclarations(mark[state])} }`).join('\n');

export const markVisible = (mark: ResolvedMark): boolean =>
    MARK_STATES.some((state) => mark[state].style !== 'none' && mark[state].opacity > 0);

export const fontFaceCss = (face: FontFace): string =>
    `@font-face { font-family: "${face.family}"; src: url("${face.url}") format("${face.format}"); font-display: swap; }`;
