import { parseMixed } from '@lezer/common';
import type { SyntaxNode } from '@lezer/common';
import { parser as htmlParser } from '@lezer/html';
import type { MarkdownConfig } from '@lezer/markdown';
import { macrosInLiteral } from './macros-in-literal.ts';

type Range = { from: number; to: number };

const html = htmlParser.configure({
    wrap: parseMixed((node) => (node.name === 'Text' && node.from < node.to ? { parser: macrosInLiteral } : null)),
});

const NOT_HOSTS = new Set(['CodeBlock', 'FencedCode', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock']);

/** The ranges of the `HTMLTag`s under `node`, in document order. */
function tagsUnder(node: SyntaxNode): Range[] {
    const tags: Range[] = [];
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
        if (child.name === 'HTMLTag') tags.push({ from: child.from, to: child.to });
        else tags.push(...tagsUnder(child));
    }
    return tags;
}

/** Elements whose content HTML parses as raw text, not markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea']);

/**
 * What the HTML parser gets of a leaf block with these `tags`: each tag, but a `RAW_TEXT` element whole from its open to
 * its close tag, so that markdown doesn't parse its content.
 */
function htmlRanges(tags: readonly Range[], read: (from: number, to: number) => string): Range[] {
    const ranges: Range[] = [];
    let done = -1;
    for (const [at, tag] of tags.entries()) {
        if (at <= done) continue;
        const name = /^<([a-zA-Z][\w-]*)/.exec(read(tag.from, tag.to))?.[1]?.toLowerCase();
        const close =
            name !== undefined && RAW_TEXT.has(name)
                ? tags.findIndex(
                      (other, index) =>
                          index > at && new RegExp(`^</${name}\\s*>$`, 'i').test(read(other.from, other.to)),
                  )
                : -1;
        ranges.push({ from: tag.from, to: tags[close]?.to ?? tag.to });
        done = Math.max(at, close);
    }
    return ranges;
}

/**
 * HTML in a text is parsed as HTML, and the names in its `Text`. A leaf block's tags (with the content of `RAW_TEXT`
 * elements) are parsed as one; an `HTMLBlock` or `CommentBlock` over its whole range.
 */
export const htmlInText: MarkdownConfig = {
    wrap: parseMixed((node, input) => {
        if (node.name === 'HTMLBlock' || node.name === 'CommentBlock')
            return { overlay: [{ from: node.from, to: node.to }], parser: html };
        const tags = node.type.is('LeafBlock') && !NOT_HOSTS.has(node.name) ? tagsUnder(node.node) : [];
        return tags.length === 0
            ? null
            : { overlay: htmlRanges(tags, (from, to) => input.read(from, to)), parser: html };
    }),
};
