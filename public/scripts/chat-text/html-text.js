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
 * @returns {{ from: number, to: number }[]} the ranges of the HTML tags under the node, in order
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

/** The elements whose content HTML reads as raw text, not as markup */
const RAW_TEXT = new Set(['script', 'style', 'textarea']);

/**
 * @param {{ from: number, to: number }[]} tags the ranges of a leaf block's HTML tags, in order
 * @param {(from: number, to: number) => string} read
 * @returns {{ from: number, to: number }[]} the ranges HTML is parsed over: each tag, but an element whose content is
 *   raw text one range from its open tag to its close tag, so its content is its own and not markdown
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
 * HTML inside chat text, parsed by `@lezer/html` with the macros in its text: the HTML tags of one leaf block, with
 * the content of its raw text elements, are mounted as one overlay, an HTML block is an overlay over itself
 * @type {MarkdownConfig}
 */
export const htmlInChatText = {
    wrap: parseMixed((node, input) => {
        if (node.name === 'HTMLBlock' || node.name === 'CommentBlock') return { overlay: [{ from: node.from, to: node.to }], parser: html };
        const tags = node.type.is('LeafBlock') && !NOT_HOSTS.has(node.name) ? tagsUnder(node.node) : [];
        return tags.length === 0 ? null : { overlay: htmlRanges(tags, (from, to) => input.read(from, to)), parser: html };
    }),
};
