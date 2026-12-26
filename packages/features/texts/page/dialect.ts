import type { Input } from '@lezer/common';
import type { BlockContext, InlineContext, Line, MarkdownConfig } from '@lezer/markdown';
import { NAME_MACRO_HERE } from './names.ts';

/**
 * The markdown of the app's texts, as `@lezer/markdown` extensions: name macros, emoji shortcodes, quoted speech, image
 * sizes, escaped lines, reasoning markers, HTML blocks (opaque, or with markdown inside when they have a `markdown`
 * attribute), bare URLs, and `~~` strikethrough. A single `~` stays text, as upstream has it and roleplay uses it
 * ("sooo~").
 */

export type DialectOptions = {
    /** Emoji by shortcode name. */
    emojis?: Readonly<Record<string, string>>;
    /** Quoted speech parses as `DialogueQuote`. */
    dialogueQuotes?: boolean;
    /** HTML is text. */
    encodeTags?: boolean;
    /** Lines that, matched exactly, parse as a plain paragraph. */
    escapeLines?: readonly string[];
    /** The reasoning prefix and suffix, parsed as text. */
    reasoningMarkers?: readonly string[];
};

const urlStartRegex = /(?:(?:ftp|https?):\/\/|www\.)(?:[a-zA-Z0-9-]+\.?)+[^\s<]*/y;
const emailRegex = /[A-Za-z0-9._+-]+@[a-zA-Z0-9-_]+(?:\.[a-zA-Z0-9-_]*[a-zA-Z0-9])+(?![-_])/y;
const urlBackpedal = /(?:[^?!.,:;*'"~()&]+|\([^)]*\)|&(?![a-zA-Z0-9]+;$)|[?!.,:;*'"~)]+(?!$))+/;

const BareUrls: MarkdownConfig = {
    parseInline: [
        {
            name: 'Autolink',
            parse(cx, next, absPos) {
                if (!/[A-Za-z0-9._+-]/.test(String.fromCharCode(next))) return -1;
                const pos = absPos - cx.offset;
                urlStartRegex.lastIndex = pos;
                const url = urlStartRegex.exec(cx.text);
                if (url !== null) {
                    let text = url[0];
                    let previous: string;
                    do {
                        previous = text;
                        text = urlBackpedal.exec(text)?.[0] ?? '';
                    } while (previous !== text);
                    if (text === '') return -1;
                    return cx.addElement(cx.elt('URL', absPos, absPos + text.length));
                }
                if (pos > 0 && /[A-Za-z0-9._+-]/.test(cx.text.charAt(pos - 1))) return -1;
                emailRegex.lastIndex = pos;
                const email = emailRegex.exec(cx.text);
                if (email === null) return -1;
                return cx.addElement(cx.elt('URL', absPos, absPos + email[0].length));
            },
            before: 'Link',
        },
    ],
};

const STRIKE_PUNCTUATION = /(?!~)[\p{P}\p{S}]/u;
const Strike = { resolve: 'Strikethrough', mark: 'StrikethroughMark' };

const Strikethrough: MarkdownConfig = {
    defineNodes: ['Strikethrough', 'StrikethroughMark'],
    parseInline: [
        {
            name: 'Strikethrough',
            parse(cx, next, pos) {
                if (next !== 126) return -1;
                let end = pos;
                while (cx.char(end) === 126) end++;
                if (end - pos !== 2) return -1;
                const before = cx.slice(pos - 1, pos);
                const after = cx.slice(end, end + 1);
                const spaceBefore = before === '' || /\s/u.test(before);
                const spaceAfter = after === '' || /\s/u.test(after);
                const punctBefore = STRIKE_PUNCTUATION.test(before);
                const punctAfter = STRIKE_PUNCTUATION.test(after);
                const canOpen = !spaceAfter && after !== '~' && (!punctAfter || spaceBefore || punctBefore);
                const canClose = !spaceBefore && before !== '~' && (!punctBefore || spaceAfter || punctAfter);
                return cx.addDelimiter(Strike, pos, end, canOpen, canClose);
            },
            after: 'Emphasis',
        },
    ],
};

const HTML_BLOCK_TAGS =
    'pre div h1 h2 h3 h4 h5 h6 blockquote table dl ol ul script noscript form fieldset iframe math style section header ' +
    'footer nav article aside address audio canvas figure hgroup output video p';
const HTML_BLOCK_TAG_NAMES = `(?:${HTML_BLOCK_TAGS.split(' ').join('|')})(?=[\\s/>])`;
const htmlBlockOpenRegex = new RegExp(`^ {0,3}<(${HTML_BLOCK_TAG_NAMES})[^>]*>`, 'i');

const htmlAttributeRegex = /\s+([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The attributes of an open tag, as written; null for one without a value. */
export function* attributesIn(openTag: string): Generator<[name: string, value: string | null]> {
    const inside = openTag.replace(/^<[^\s/>]+/, '').replace(/\/?>$/, '');
    for (const [, name = '', doubleQuoted, singleQuoted, unquoted] of inside.matchAll(htmlAttributeRegex))
        yield [name.toLowerCase(), doubleQuoted ?? singleQuoted ?? unquoted ?? null];
}

type HtmlBlock = { length: number; openLength: number; closeFrom: number };

/**
 * From a block's open tag, which `src` starts with, to its balancing close tag, including blank lines, and any further
 * HTML blocks that start on the close tag's line.
 */
function matchHtmlBlock(src: string): HtmlBlock | null {
    const open = htmlBlockOpenRegex.exec(src);
    if (open === null) return null;
    const tagRegex = new RegExp(`<(/?)${open[1] ?? ''}(?=[\\s/>])[^>]*>`, 'gi');
    tagRegex.lastIndex = open[0].length;
    let depth = 1;
    let tag: RegExpExecArray | null;
    while ((tag = tagRegex.exec(src)) !== null) {
        depth += tag[1] === '/' ? -1 : 1;
        if (depth === 0) {
            const end = tagRegex.lastIndex;
            const newline = src.indexOf('\n', end);
            const lineRest = src.slice(end, newline === -1 ? undefined : newline);
            const indent = lineRest.length - lineRest.trimStart().length;
            const next = lineRest.trim() === '' ? null : matchHtmlBlock(src.slice(end + indent));
            const length =
                next === null
                    ? end + lineRest.length
                    : end + indent + Math.max(next.length, lineRest.length - indent);
            return { length, openLength: open[0].length, closeFrom: tag.index };
        }
    }
    return null;
}

/** Whether the tag has a `markdown` attribute whose value isn't "0". */
function hasMarkdownAttribute(openTag: string): boolean {
    for (const [name, value] of attributesIn(openTag.trimStart())) if (name === 'markdown') return value !== '0';
    return false;
}

/** What a block parser reads, which the published types leave out. */
export const inputOf = (cx: BlockContext): Input => (cx as unknown as { readonly input: Input }).input;

/** The input from the line's current position to the end. */
function restFromLine(cx: BlockContext, line: Line): string {
    const input = inputOf(cx);
    return input.read(cx.lineStart + line.pos, input.length);
}

/** Close tag positions of open `HTMLMarkdownBlock`s, per parse input. */
const markdownBlockCloses = new WeakMap<Input, Set<number>>();

/**
 * A block element from its open tag to the balancing close tag parses as one `HTMLBlock`. If the open tag has a
 * `markdown` attribute and both tags are on their own lines, it parses instead as an `HTMLMarkdownBlock`: two
 * `HTMLMarkdownTag` lines with markdown between them.
 */
const HtmlBlocks: MarkdownConfig = {
    defineNodes: [
        {
            name: 'HTMLMarkdownBlock',
            block: true,
            composite: (cx, _line, closeFrom) => cx.lineStart <= closeFrom,
        },
        'HTMLMarkdownTag',
    ],
    parseBlock: [
        {
            name: 'PreservedHTMLBlock',
            parse(cx, line) {
                const input = inputOf(cx);
                const from = cx.lineStart + line.pos;
                const closes = markdownBlockCloses.get(input);
                if (closes?.has(from) === true) {
                    closes.delete(from);
                    cx.addElement(cx.elt('HTMLMarkdownTag', from, cx.lineStart + line.text.length));
                    cx.nextLine();
                    return true;
                }
                if (line.next !== 60) return false;
                const src = restFromLine(cx, line);
                const block = matchHtmlBlock(src);
                if (block === null) return false;
                const openTag = src.slice(0, block.openLength);
                const openLineLength = line.text.length - line.pos;
                const closeOnOwnLine = /\n[ \t]*$/.test(src.slice(0, block.closeFrom));
                if (hasMarkdownAttribute(openTag) && block.openLength === openLineLength && closeOnOwnLine) {
                    markdownBlockCloses.set(input, (closes ?? new Set()).add(from + block.closeFrom));
                    cx.startComposite('HTMLMarkdownBlock', line.pos, from + block.closeFrom);
                    cx.addElement(cx.elt('HTMLMarkdownTag', from, from + openLineLength));
                    line.moveBase(line.text.length);
                    return null;
                }
                const end = from + block.length;
                while (cx.lineStart + line.text.length < end && cx.nextLine()) {
                    // The block's lines.
                }
                cx.addElement(cx.elt('HTMLBlock', from, Math.min(end, cx.lineStart + line.text.length)));
                cx.nextLine();
                return true;
            },
            endLeaf(cx, line) {
                return line.next === 60 && matchHtmlBlock(restFromLine(cx, line)) !== null;
            },
            before: 'HTMLBlock',
        },
    ],
};

// A unit another one starts with comes after it.
const IMAGE_SIZE_UNITS = ['rem', 'px', '%', 'em', 'vw', 'vh', 'ch', 'ex', 'pt', 'pc', 'cm', 'mm', 'in'];
const imageSizeSideRegex = new RegExp(
    `^(?:\\*|(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:${IMAGE_SIZE_UNITS.join('|')})?)`,
    'i',
);

export type ImageSize = { width?: string; height?: string };

/**
 * Parses the size after `=` in `![alt](url =WxH)`: `W`, `WxH` or `xH`. Each side is a number with an optional CSS
 * unit, or `*` for auto. Null if it isn't a size.
 */
export function parseImageSize(size: string): ImageSize | null {
    const width = imageSizeSideRegex.exec(size)?.[0] ?? '';
    let rest = size.slice(width.length);
    let height = '';
    if (rest.startsWith('x')) {
        height = imageSizeSideRegex.exec(rest.slice(1))?.[0] ?? '';
        rest = rest.slice(1 + height.length);
    }
    if (rest !== '' || (width === '' && height === '')) return null;
    const auto = (side: string) => (side === '*' ? 'auto' : side);
    return { ...(width === '' ? {} : { width: auto(width) }), ...(height === '' ? {} : { height: auto(height) }) };
}

const TITLE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^()\\])*\))`;
const DESTINATION = String.raw`(?:<(?:\\.|[^\n<>\\])*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))+?)`;
const sizedImageRegex = new RegExp(
    String.raw`!\[((?:\\[\s\S]|[^\[\]\\])*)\]\([ \t]*(${DESTINATION})( =[^\s"'()]*)(?:\s+(${TITLE}))?\s*\)`,
    'dy',
);
const sizedDefinitionRegex = new RegExp(
    String.raw`^ {0,3}\[((?:\\[\s\S]|[^\[\]\\])+)\]:[ \t]*(${DESTINATION})( =[^\s"'()]*)(?:[ \t]+(${TITLE}))?[ \t]*$`,
    'd',
);

/** Where a group of a match is, `base` added; the regex has the `d` flag. */
const groupAt = (match: RegExpExecArray, group: number, base: number): [from: number, to: number] => {
    const [from, to] = match.indices?.[group] ?? [0, 0];
    return [from + base, to + base];
};

/** Whether what matched has a size: a space, `=` and the size. */
const isSized = (match: RegExpExecArray | null): match is RegExpExecArray =>
    match !== null && parseImageSize((match[3] ?? '').slice(2)) !== null;

/** `![alt](url =WxH)` parses as an `Image` with an `ImageSize` child; link reference definitions accept the same size. */
const ImageSizes: MarkdownConfig = {
    defineNodes: ['ImageSize'],
    parseInline: [
        {
            name: 'SizedImage',
            parse(cx, next, absPos) {
                if (next !== 33 || cx.char(absPos + 1) !== 91) return -1;
                sizedImageRegex.lastIndex = absPos - cx.offset;
                const match = sizedImageRegex.exec(cx.text);
                if (!isSized(match)) return -1;
                const at = (group: number) => groupAt(match, group, cx.offset);
                const [, altTo] = at(1);
                const [sizeFrom, sizeTo] = at(3);
                const end = absPos + match[0].length;
                const children = [
                    cx.elt('LinkMark', absPos, absPos + 2),
                    cx.elt('LinkMark', altTo, altTo + 1),
                    cx.elt('LinkMark', altTo + 1, altTo + 2),
                    cx.elt('URL', ...at(2)),
                    cx.elt('ImageSize', sizeFrom + 1, sizeTo),
                    ...(match[4] === undefined ? [] : [cx.elt('LinkTitle', ...at(4))]),
                    cx.elt('LinkMark', end - 1, end),
                ];
                return cx.addElement(cx.elt('Image', absPos, end, children));
            },
            before: 'Link',
        },
    ],
    parseBlock: [
        {
            name: 'SizedLinkReference',
            parse(cx, line) {
                if (line.next !== 91 && !/^ {1,3}\[/.test(line.text)) return false;
                const match = sizedDefinitionRegex.exec(line.text);
                if (!isSized(match)) return false;
                const at = (group: number) => groupAt(match, group, cx.lineStart);
                const [labelFrom, labelTo] = at(1);
                const [sizeFrom, sizeTo] = at(3);
                const children = [
                    cx.elt('LinkLabel', labelFrom - 1, labelTo + 1),
                    cx.elt('LinkMark', labelTo + 1, labelTo + 2),
                    cx.elt('URL', ...at(2)),
                    cx.elt('ImageSize', sizeFrom + 1, sizeTo),
                    ...(match[4] === undefined ? [] : [cx.elt('LinkTitle', ...at(4))]),
                ];
                cx.addElement(
                    cx.elt('LinkReference', cx.lineStart + line.pos, cx.lineStart + line.text.length, children),
                );
                cx.nextLine();
                return true;
            },
            before: 'LinkReference',
        },
    ],
};

/** `:name:` parses as `Emoji` when `name` is in `emojis`. */
function emojiShortcodes(emojis: Readonly<Record<string, string>>): MarkdownConfig {
    const shortcodeRegex = /:([^\s:]+):/y;
    return {
        defineNodes: ['Emoji'],
        parseInline: [
            {
                name: 'Emoji',
                parse(cx, next, absPos) {
                    if (next !== 58) return -1;
                    shortcodeRegex.lastIndex = absPos - cx.offset;
                    const match = shortcodeRegex.exec(cx.text);
                    if (match === null || !Object.hasOwn(emojis, match[1] ?? '')) return -1;
                    return cx.addElement(cx.elt('Emoji', absPos, absPos + match[0].length));
                },
            },
        ],
    };
}

const QUOTE_PAIRS = new Map([
    ['"', '"'],
    ['“', '”'],
    ['«', '»'],
    ['「', '」'],
    ['『', '』'],
    ['＂', '＂'],
]);
const QuoteDelim = { resolve: 'DialogueQuote', mark: 'DialogueQuoteMark' };

/** Pending closing-quote positions, per inline context. */
const quoteCloses = new WeakMap<InlineContext, Set<number>>();

/** Quoted speech within one line (any pair in `QUOTE_PAIRS`) parses as `DialogueQuote` with `DialogueQuoteMark`s. */
const DialogueQuotes: MarkdownConfig = {
    defineNodes: ['DialogueQuote', 'DialogueQuoteMark'],
    parseInline: [
        {
            name: 'DialogueQuote',
            parse(cx, next, absPos) {
                const closes = quoteCloses.get(cx);
                if (closes?.has(absPos) === true) {
                    closes.delete(absPos);
                    return cx.addDelimiter(QuoteDelim, absPos, absPos + 1, false, true);
                }
                const close = QUOTE_PAIRS.get(String.fromCharCode(next));
                if (close === undefined) return -1;
                const pos = absPos - cx.offset;
                const lineEnd = cx.text.indexOf('\n', pos + 1);
                const closeAt = cx.text.slice(pos + 1, lineEnd === -1 ? undefined : lineEnd).indexOf(close);
                if (closeAt === -1) return -1;
                quoteCloses.set(cx, (closes ?? new Set()).add(absPos + 1 + closeAt));
                return cx.addDelimiter(QuoteDelim, absPos, absPos + 1, true, false);
            },
            before: 'Emphasis',
        },
    ],
};

/** Name macros parse as `Macro` with two `MacroMark`s; any other `{{…}}` stays text. */
export const Macros: MarkdownConfig = {
    defineNodes: ['Macro', 'MacroMark'],
    parseInline: [
        {
            name: 'Macro',
            parse(cx, next, absPos) {
                if (next !== 123 || cx.char(absPos + 1) !== 123) return -1;
                const match = NAME_MACRO_HERE.exec(cx.slice(absPos, Math.min(cx.end, absPos + 64)));
                if (match === null) return -1;
                const end = absPos + match[0].length;
                return cx.addElement(
                    cx.elt('Macro', absPos, end, [
                        cx.elt('MacroMark', absPos, absPos + 2),
                        cx.elt('MacroMark', end - 2, end),
                    ]),
                );
            },
            before: 'Escape',
        },
    ],
};

/** Each of `lines`, when matched exactly, parses as a plain paragraph. */
function escapedLines(lines: readonly string[]): MarkdownConfig {
    const escaped = new Set(lines);
    return {
        parseBlock: [
            {
                name: 'EscapedLine',
                parse(cx, line) {
                    if (line.pos !== 0 || !escaped.has(line.text)) return false;
                    cx.addElement(cx.elt('Paragraph', cx.lineStart, cx.lineStart + line.text.length));
                    cx.nextLine();
                    return true;
                },
                before: 'Blockquote',
            },
        ],
    };
}

/**
 * Markers parse as `ReasoningMarker` inline, or `ReasoningMarkerLine` when alone on a line, so a marker like `<think>` is
 * never parsed as HTML.
 */
function reasoningMarkers(markers: readonly string[]): MarkdownConfig {
    const alone = (text: string) => markers.find((marker) => text.trimEnd() === marker);
    return {
        defineNodes: ['ReasoningMarker', { name: 'ReasoningMarkerLine', block: true }],
        parseInline: [
            {
                name: 'ReasoningMarker',
                parse(cx, _next, pos) {
                    const marker = markers.find((each) => cx.slice(pos, pos + each.length) === each);
                    return marker === undefined
                        ? -1
                        : cx.addElement(cx.elt('ReasoningMarker', pos, pos + marker.length));
                },
                before: 'HTMLTag',
            },
        ],
        parseBlock: [
            {
                name: 'ReasoningMarkerLine',
                parse(cx, line) {
                    const marker = alone(line.text.slice(line.pos));
                    if (marker === undefined) return false;
                    const from = cx.lineStart + line.pos;
                    cx.addElement(cx.elt('ReasoningMarkerLine', from, from + marker.length));
                    cx.nextLine();
                    return true;
                },
                endLeaf: (_cx, line) => alone(line.text.slice(line.pos)) !== undefined,
                before: 'HTMLBlock',
            },
        ],
    };
}

/** The markers as they are looked for in a text. */
export const markersOf = (given: readonly string[] | undefined): string[] =>
    (given ?? []).map((marker) => marker.trim()).filter((marker) => marker !== '');

/** For a markdown parser that already has tables and task lists. */
export function dialect(options: DialectOptions = {}): MarkdownConfig[] {
    const markers = markersOf(options.reasoningMarkers);
    const escaped = (options.escapeLines ?? []).filter((line) => line !== '');
    const encodeTags = options.encodeTags === true;
    return [
        Strikethrough,
        BareUrls,
        ...(markers.length > 0 ? [reasoningMarkers(markers)] : []),
        ...(encodeTags ? [] : [HtmlBlocks]),
        ImageSizes,
        Macros,
        ...(options.emojis === undefined ? [] : [emojiShortcodes(options.emojis)]),
        ...(options.dialogueQuotes === true ? [DialogueQuotes] : []),
        ...(escaped.length > 0 ? [escapedLines(escaped)] : []),
        ...(encodeTags ? [{ remove: ['HTMLBlock', 'HTMLTag'] }] : []),
    ];
}
