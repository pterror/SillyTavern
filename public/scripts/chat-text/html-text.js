import { htmlParser, parseMixed } from '../../lib.js';
import { macroText } from './macro-text.js';

/**
 * @typedef {import('@lezer/markdown').MarkdownConfig} MarkdownConfig
 * @typedef {import('@lezer/common').SyntaxNode} SyntaxNode
 */

const html = htmlParser.configure({
    wrap: parseMixed(node => (node.name === 'Text' && node.from < node.to ? { parser: macroText } : null)),
});

const NOT_HOSTS = new Set(['CodeBlock', 'FencedCode', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock']);

/**
 * @param {SyntaxNode} node
 * @returns {{ from: number, to: number }[]} HTMLTag ranges under node, in document order
 */
function tagsUnder(node) {
    /** @type {{ from: number, to: number }[]} */
    const tags = [];
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
        if (child.name === 'HTMLTag') tags.push({ from: child.from, to: child.to });
        else tags.push(...tagsUnder(child));
    }
    return tags;
}

/** Elements whose content HTML parses as raw text, not markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea']);

/**
 * @param {{ from: number, to: number }[]} tags a leaf block's HTMLTag ranges, in order
 * @param {(from: number, to: number) => string} read
 * @returns {{ from: number, to: number }[]} overlay ranges for the HTML parser: one per tag, except that a RAW_TEXT
 *   element is one range from open tag to close tag, so markdown does not parse its content
 */
function htmlRanges(tags, read) {
    /** @type {{ from: number, to: number }[]} */
    const ranges = [];
    for (let at = 0; at < tags.length; at++) {
        const tag = tags[at];
        const name = /^<([a-zA-Z][\w-]*)/.exec(read(tag.from, tag.to))?.[1]?.toLowerCase();
        const close = name !== undefined && RAW_TEXT.has(name)
            ? tags.findIndex((other, index) => index > at && new RegExp(`^</${name}\\s*>$`, 'i').test(read(other.from, other.to)))
            : -1;
        if (close < 0) {
            ranges.push(tag);
            continue;
        }
        ranges.push({ from: tag.from, to: tags[close].to });
        at = close;
    }
    return ranges;
}

/**
 * Parses HTML in chat text with `@lezer/html`, and macroText inside its Text nodes. A leaf block's tags (plus RAW_TEXT
 * element content) form one overlay; an HTMLBlock or CommentBlock is one overlay over its whole range.
 * @type {MarkdownConfig}
 */
export const htmlInChatText = {
    wrap: parseMixed((node, input) => {
        if (node.name === 'HTMLBlock' || node.name === 'CommentBlock') return { overlay: [{ from: node.from, to: node.to }], parser: html };
        const tags = node.type.is('LeafBlock') && !NOT_HOSTS.has(node.name) ? tagsUnder(node.node) : [];
        return tags.length === 0 ? null : { overlay: htmlRanges(tags, (from, to) => input.read(from, to)), parser: html };
    }),
};
