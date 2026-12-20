import { definitionOf, gfmRules, htmlRules, markdownRules } from '../../lib.js';
import { htmlAttributeRegex, parseImageSize } from './grammar.js';
import { nameMacroSpans } from '../name-macros.js';

/**
 * @typedef {import('@pterror/interact-text/rules').Rules} Look
 * @typedef {import('@pterror/interact-text/rules').Widget} Piece
 * @typedef {import('@pterror/interact-text/rules').Slice} Read
 * @typedef {import('@pterror/interact-text/rules').Rule} Rule
 * @typedef {import('@lezer/common').SyntaxNode} SyntaxNode
 * @typedef {import('@pterror/interact-markdown/rules').Html} Html
 */

/**
 * @typedef {object} LookOptions
 * @property {Html} html the HTML policy
 * @property {Readonly<Record<string, string>>} emojis emoji by shortcode
 * @property {(source: string, from: number) => Piece} macro renders a macro on the viewer surface
 * @property {(source: string, from: number) => Piece | undefined} [pill] renders a macro in the editor; undefined
 *   leaves the source text
 * @property {readonly string[]} [reasoningMarkers] reasoning prefix and suffix; rendered as plain text, not HTML
 * @property {(source: string) => string | null | undefined} [macroValue] resolves macros inside HTML attributes, which
 *   can't hold a pill; a non-string result leaves the source text
 * @property {() => import('../text-authorship.js').AuthorshipLookup | undefined} [authorship]
 */

const MARK = { class: 'mark', mark: true };

/**
 * @param {string} text
 * @returns {string} text with HTML character references decoded
 */
function decoded(text) {
    if (!text.includes('&')) return text;
    const holder = document.createElement('textarea');
    holder.innerHTML = text;
    return holder.value;
}

/**
 * @param {import('@pterror/interact-markdown/rules').HtmlElement} shown
 * @returns {Piece}
 */
function elementPiece(piece) {
    return {
        toDOM() {
            const made = document.createElement(piece.name);
            for (const [name, value] of Object.entries(piece.attributes)) made.setAttribute(name, value);
            return made;
        },
        eq: () => false,
    };
}

/**
 * @param {string} text
 * @returns {Piece}
 */
function textPiece(text) {
    return {
        toDOM() {
            const made = document.createElement('span');
            made.textContent = text;
            return made;
        },
        eq: () => false,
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
 * @param {SyntaxNode} block an HTMLMarkdownBlock
 * @param {Read} read
 * @param {Html} html
 * @returns {import('@pterror/interact-markdown/rules').HtmlElement | undefined} the policy's element for the open tag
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
 * Wraps rule so its piece and attributes callbacks run inside about(), letting the policy see the node.
 * @param {any} rule
 * @param {<T>(node: SyntaxNode, read: Read, draw: () => T) => T} about
 * @returns {any}
 */
function askingAbout(rule, about) {
    if (typeof rule === 'function') return (/** @type {SyntaxNode} */ node, /** @type {Read} */ read, /** @type {any} */ surface) => about(node, read, () => rule(node, read, surface));
    if (!rule || typeof rule !== 'object') return rule;
    const wrappedRule = { ...rule };
    if (typeof rule.widget === 'function') wrappedRule.widget = (/** @type {SyntaxNode} */ node, /** @type {Read} */ read, /** @type {any} */ surface) => about(node, read, () => rule.widget(node, read, surface));
    if (typeof rule.attributes === 'function') wrappedRule.attributes = (/** @type {SyntaxNode} */ node, /** @type {Read} */ read) => about(node, read, () => rule.attributes(node, read));
    return wrappedRule;
}

/**
 * @param {SyntaxNode} node an Element, HTMLMarkdownBlock, Link or Image
 * @returns {{ from: number, to: number }} the source range holding its attributes: the open tag for elements, the part
 *   after the link text for links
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
 * Substitutes name macros in attribute values with macroValue(), since an attribute can't hold a pill. Macros in
 * model-written text (authorship.literal) or without a known value are left as written.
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
    const macros = nameMacroSpans(tag).map(({ start, end }) => {
        const source = tag.slice(start, end);
        if (authorship?.literal(from + start, from + end)) return { source, value: null };
        const value = macroValue(source);
        return { source, value: typeof value === 'string' ? value : null };
    });
    /** @type {Record<string, string>} */
    const filled = {};
    for (const [name, value] of Object.entries(attributes)) {
        let out = '';
        let cursor = 0;
        for (const { start, end } of nameMacroSpans(value)) {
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
 * Look for chat text: markdown, GFM and HTML filtered through the HTML policy, plus SillyTavern syntax. HTML blocks get
 * the `html-block` class to restore HTML whitespace rules, since the rest of the text preserves whitespace.
 * @param {LookOptions} options
 * @returns {Look}
 */
export function chatLook({ html: policy, emojis, macro, pill, reasoningMarkers = [], macroValue, authorship = () => undefined }) {
    /** @type {{ node: SyntaxNode, read: Read } | null} set by about() for the duration of a draw */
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
    /** @type {Html} policy, with macros in attributes resolved while inside about() */
    const html = (name, attributes, content) => policy(name, asking && macroValue ? filledAttributes(attributes, asking.node, asking.read, macroValue, authorship()) : attributes, content);
    const base = Object.fromEntries(Object.entries({ ...markdownRules(html), ...gfmRules(html), ...htmlRules(html) }).map(([selector, rule]) => [selector, askingAbout(rule, about)]));
    const markers = new Set(reasoningMarkers.map(marker => marker.trim()).filter(Boolean));
    /**
     * @param {SyntaxNode} node an HTML element or one of its tags
     * @param {Read} read
     * @returns {boolean} whether node, or its element's open tag, is a reasoning marker
     */
    const isMarker = (node, read) => {
        const element = node.name === 'Element' ? node : node.parent?.name === 'Element' ? node.parent : null;
        const opening = element?.firstChild;
        return markers.has(read(node.from, node.to).trim()) || (opening ? markers.has(read(opening.from, opening.to).trim()) : false);
    };
    /**
     * @param {string} selector
     * @returns {(node: SyntaxNode, read: Read) => Rule | undefined} the base rule, except reasoning markers stay plain text
     */
    const unlessMarker = (selector) => {
        const rule = base[selector];
        return (node, read) => (isMarker(node, read) ? undefined : typeof rule === 'function' ? rule(node, read) : rule);
    };
    /** @type {Rule} */
    const image = {
        class: 'mark',
        source: 'beside',
        widget: (node, read) => {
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
            widget: (node, read) => {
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
            widget: (node, read, surface) => (surface === 'viewer' ? macro(read(node.from, node.to), node.from) : pill?.(read(node.from, node.to), node.from)),
        },
        MacroMark: MARK,
        ReasoningMarkerLine: { block: true, element: 'p' },
    };
}
