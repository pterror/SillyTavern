import { definitionOf, gfmLook, htmlLook, markdownLook } from '../../lib.js';
import { htmlAttributeRegex, parseImageSize } from './grammar.js';
import { topLevelMacroSpans } from '../safe-macros.js';

/**
 * @typedef {import('@pterror/interact-editor/look').Look} Look
 * @typedef {import('@pterror/interact-editor/look').Piece} Piece
 * @typedef {import('@pterror/interact-editor/look').Read} Read
 * @typedef {import('@pterror/interact-editor/look').Rule} Rule
 * @typedef {import('@lezer/common').SyntaxNode} SyntaxNode
 * @typedef {import('@pterror/interact-markdown/look').Html} Html
 */

/**
 * @typedef {object} LookOptions
 * @property {Html} html the HTML policy
 * @property {Readonly<Record<string, string>>} emojis what each shortcode draws
 * @property {(source: string, from: number) => Piece} macro the piece a macro starting at `from` is drawn as in reading
 * @property {(source: string, from: number) => Piece | undefined} [pill] the piece a macro starting at `from` is drawn as in an
 *   editor; none draws it as written
 * @property {readonly string[]} [reasoningMarkers] the reasoning prefix and suffix, drawn as text where they are
 * @property {(source: string) => string | null | undefined} [macroValue] a macro's value from its scope, which a macro
 *   in an HTML attribute is drawn as, as text; none, or none known, draws it as written
 * @property {() => import('../text-authorship.js').AuthorshipLookup | undefined} [authorship] who wrote the text drawn
 */

const MARK = { class: 'mark', mark: true };

/**
 * @param {string} text
 * @returns {string} what the text reads as, its character references decoded
 */
function decoded(text) {
    if (!text.includes('&')) return text;
    const holder = document.createElement('textarea');
    holder.innerHTML = text;
    return holder.value;
}

/**
 * @param {import('@pterror/interact-markdown/look').HtmlElement} shown
 * @returns {Piece}
 */
function elementPiece(piece) {
    return {
        draw() {
            const made = document.createElement(piece.name);
            for (const [name, value] of Object.entries(piece.attributes)) made.setAttribute(name, value);
            return made;
        },
        same: () => false,
    };
}

/**
 * @param {string} text
 * @returns {Piece}
 */
function textPiece(text) {
    return {
        draw() {
            const made = document.createElement('span');
            made.textContent = text;
            return made;
        },
        same: () => false,
    };
}

/**
 * @param {SyntaxNode} node
 * @param {string} name
 * @param {Read} read
 * @returns {string | undefined}
 */
function childText(node, name, read) {
    const child = node.getChild(name);
    return child ? read(child.from, child.to) : undefined;
}

/**
 * An HTML block with markdown inside, as its policy draws its open tag's element
 * @param {SyntaxNode} block
 * @param {Read} read
 * @param {Html} html
 * @returns {import('@pterror/interact-markdown/look').HtmlElement | undefined}
 */
function markdownBlockElement(block, read, html) {
    const open = block.getChild('HTMLMarkdownTag');
    if (!open) return undefined;
    const tag = read(open.from, open.to).trim();
    const name = /^<([a-zA-Z][\w-]*)/.exec(tag)?.[1]?.toLowerCase();
    if (!name) return undefined;
    /** @type {Record<string, string>} */
    const attributes = {};
    const inside = tag.replace(/^<[^\s/>]+/, '').replace(/\/?>$/, '');
    for (const [, attribute, doubleQuoted, singleQuoted, unquoted] of inside.matchAll(htmlAttributeRegex)) {
        attributes[attribute.toLowerCase()] = decoded(doubleQuoted ?? singleQuoted ?? unquoted ?? '');
    }
    return html(name, attributes, undefined);
}

/**
 * A rule whose drawing asks the policy about the element it is drawn for
 * @param {any} rule
 * @param {<T>(node: SyntaxNode, read: Read, draw: () => T) => T} about
 * @returns {any}
 */
function askingAbout(rule, about) {
    if (typeof rule === 'function') return (/** @type {SyntaxNode} */ node, /** @type {Read} */ read, /** @type {any} */ surface) => about(node, read, () => rule(node, read, surface));
    if (!rule || typeof rule !== 'object') return rule;
    const wrappedRule = { ...rule };
    if (typeof rule.piece === 'function') wrappedRule.piece = (/** @type {SyntaxNode} */ node, /** @type {Read} */ read, /** @type {any} */ surface) => about(node, read, () => rule.piece(node, read, surface));
    if (typeof rule.attributes === 'function') wrappedRule.attributes = (/** @type {SyntaxNode} */ node, /** @type {Read} */ read) => about(node, read, () => rule.attributes(node, read));
    return wrappedRule;
}

/**
 * @param {SyntaxNode} node an element, one of its tags, a link or an image
 * @returns {{ from: number, to: number }} where its attributes are written: an element's in its opening tag, a link's
 *   after its text
 */
function attributesRange(node) {
    if (node.name === 'Element' || node.name === 'HTMLMarkdownBlock') {
        const open = node.name === 'Element' ? node.firstChild : node.getChild('HTMLMarkdownTag');
        return open ? { from: open.from, to: open.to } : { from: node.from, to: node.to };
    }
    if (node.name === 'Link') return { from: node.getChildren('LinkMark')[1]?.from ?? node.to, to: node.to };
    return { from: node.from, to: node.to };
}

/**
 * An element's attributes with each macro in their values as its value, as text: an attribute can't hold a pill. A
 * macro in text a model wrote, or with no value known, stays as written.
 * @param {Readonly<Record<string, string>>} attributes as written
 * @param {SyntaxNode} node the element
 * @param {Read} read
 * @param {(source: string) => string | null | undefined} macroValue
 * @param {import('../text-authorship.js').AuthorshipLookup | undefined} authorship
 * @returns {Record<string, string>}
 */
function filledAttributes(attributes, node, read, macroValue, authorship) {
    const { from, to } = attributesRange(node);
    const tag = read(from, to);
    /** @type {{ source: string, value: string | null }[]} */
    const macros = topLevelMacroSpans(tag).map(({ start, end }) => {
        const source = tag.slice(start, end);
        if (authorship?.literal(from + start, from + end)) return { source, value: null };
        const value = authorship?.fixed(from + start) ?? macroValue(source);
        return { source, value: typeof value === 'string' ? value : null };
    });
    /** @type {Record<string, string>} */
    const filled = {};
    for (const [name, value] of Object.entries(attributes)) {
        let out = '';
        let cursor = 0;
        for (const { start, end } of topLevelMacroSpans(value)) {
            const source = value.slice(start, end);
            const at = macros.findIndex(macro => macro.source === source);
            const macroText = at >= 0 ? macros.splice(at, 1)[0].value : macroValue(source);
            out += value.slice(cursor, start) + (typeof macroText === 'string' ? macroText : source);
            cursor = end;
        }
        filled[name] = out + value.slice(cursor);
    }
    return filled;
}

/**
 * A Handlebars block tag as the reader draws it: as written, in the macros' colour
 * @param {string} source
 * @returns {Piece}
 */
function blockTagPiece(source) {
    return {
        same: other => 'source' in other && other.source === source,
        source,
        draw() {
            const element = document.createElement('span');
            element.className = 'macro-value macro-block-tag';
            element.setAttribute('data-macro-name', /^\{\{\s*(?:[#/^]\s*)?([a-zA-Z][\w-]*)/u.exec(source)?.[1] ?? '');
            element.textContent = source;
            return element;
        },
    };
}

/**
 * How chat text is drawn: markdown, by the HTML policy, with SillyTavern's own syntax. HTML blocks keep HTML's
 * whitespace (the `html-block` class), since the text is otherwise drawn with its whitespace as written.
 * @param {LookOptions} options
 * @returns {Look}
 */
export function chatLook({ html: policy, emojis, macro, pill, reasoningMarkers = [], macroValue, authorship = () => undefined }) {
    /** @type {{ node: SyntaxNode, read: Read } | null} the element whose attributes the policy is asked about */
    let asking = null;
    /**
     * @template T
     * @param {SyntaxNode} node
     * @param {Read} read
     * @param {() => T} draw
     * @returns {T}
     */
    const about = (node, read, draw) => {
        const before = asking;
        asking = { node, read };
        try {
            return draw();
        } finally {
            asking = before;
        }
    };
    /** @type {Html} the policy, asked with the values of the macros in the element's attributes */
    const html = (name, attributes, content) => policy(name, asking && macroValue ? filledAttributes(attributes, asking.node, asking.read, macroValue, authorship()) : attributes, content);
    const base = Object.fromEntries(Object.entries({ ...markdownLook(html), ...gfmLook(html), ...htmlLook(html) }).map(([selector, rule]) => [selector, askingAbout(rule, about)]));
    const markers = new Set(reasoningMarkers.map(marker => marker.trim()).filter(Boolean));
    /**
     * @param {SyntaxNode} node an HTML element or one of its tags
     * @param {Read} read
     * @returns {boolean} whether it is, or its element opens with, a reasoning marker
     */
    const isMarker = (node, read) => {
        const element = node.name === 'Element' ? node : node.parent?.name === 'Element' ? node.parent : null;
        const opening = element?.firstChild;
        return markers.has(read(node.from, node.to).trim()) || (opening ? markers.has(read(opening.from, opening.to).trim()) : false);
    };
    /**
     * @param {string} selector
     * @returns {(node: SyntaxNode, read: Read) => Rule | undefined} the base rule, but a reasoning marker is drawn as text
     */
    const unlessMarker = (selector) => {
        const rule = base[selector];
        return (node, read) => (isMarker(node, read) ? undefined : typeof rule === 'function' ? rule(node, read) : rule);
    };
    /** @type {Rule} */
    const image = {
        class: 'mark',
        source: 'beside',
        piece: (node, read) => {
            const target = node.getChild('URL') ? node : definitionOf(node, read);
            const src = target ? childText(target, 'URL', read) : undefined;
            const [alt, altEnd] = node.getChildren('LinkMark');
            const altText = alt && altEnd ? read(alt.to, altEnd.from) : '';
            const title = target ? childText(target, 'LinkTitle', read) : undefined;
            const size = parseImageSize((target ? childText(target, 'ImageSize', read) ?? '' : '').slice(1)) ?? {};
            const imageElement = html('img', {
                alt: decoded(altText),
                src: src ?? '',
                ...(title === undefined ? {} : { title: decoded(title.slice(1, -1)) }),
                ...size,
            }, undefined);
            if (src === undefined || imageElement === undefined) return undefined;
            return elementPiece(imageElement);
        },
    };
    return {
        ...base,
        CloseTag: unlessMarker('CloseTag'),
        Element: unlessMarker('Element'),
        MismatchedCloseTag: unlessMarker('MismatchedCloseTag'),
        OpenTag: unlessMarker('OpenTag'),
        SelfClosingTag: unlessMarker('SelfClosingTag'),
        CodeText: { element: 'code', class: 'hljs' },
        DialogueQuote: { element: 'q' },
        Emoji: {
            class: 'emoji-source',
            source: 'beside',
            piece: (node, read) => {
                const emoji = emojis[read(node.from + 1, node.to - 1)];
                return emoji === undefined ? undefined : textPiece(emoji);
            },
        },
        CommentBlock: { block: true, element: 'div', class: 'html-block' },
        HTMLBlock: { block: true, element: 'div', class: 'html-block' },
        HTMLMarkdownBlock: (node, read) => {
            const block = about(node, read, () => markdownBlockElement(node, read, html));
            return block && { block: true, element: block.name, attributes: () => block.attributes };
        },
        HTMLMarkdownTag: (node, read) => (node.parent && markdownBlockElement(node.parent, read, policy) ? MARK : undefined),
        Image: askingAbout(image, about),
        ImageSize: MARK,
        Macro: {
            source: 'replaced',
            piece: (node, read, surface) => (surface === 'reader' ? macro(read(node.from, node.to), node.from) : pill?.(read(node.from, node.to), node.from)),
        },
        MacroBlockTag: {
            source: 'replaced',
            piece: (node, read, surface) => {
                const source = read(node.from, node.to);
                if (surface !== 'reader') return pill?.(source, node.from);
                return authorship()?.literal(node.from, node.to) ? textPiece(source) : blockTagPiece(source);
            },
        },
        MacroMark: MARK,
        ReasoningMarkerLine: { block: true, element: 'p' },
    };
}
