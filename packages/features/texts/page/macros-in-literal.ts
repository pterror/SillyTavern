import { parseMixed } from '@lezer/common';
import { parser as markdownParser } from '@lezer/markdown';
import type { MarkdownConfig } from '@lezer/markdown';
import { Macros, inputOf } from './dialect.ts';

/** Text without markdown or paragraphs: only the names in it are parsed. */
const literalText: MarkdownConfig = {
    defineNodes: ['LiteralText'],
    remove: ['Escape', 'Entity', 'InlineCode', 'HTMLTag', 'Emphasis', 'HardBreak', 'Link', 'Image', 'Autolink'],
    parseBlock: [
        {
            name: 'LiteralText',
            parse(cx, line) {
                const from = cx.lineStart;
                let to = from + line.text.length;
                while (cx.nextLine()) to = cx.lineStart + line.text.length;
                cx.addElement(cx.elt('LiteralText', from, to, cx.parser.parseInline(inputOf(cx).read(from, to), from)));
                return true;
            },
            before: 'LinkReference',
        },
    ],
};

/** For HTML text and code. */
export const macrosInLiteral = markdownParser.configure([Macros, literalText]);

export const macrosInCode: MarkdownConfig = {
    wrap: parseMixed((node) => {
        if (node.name === 'CodeText') return { parser: macrosInLiteral, overlay: [{ from: node.from, to: node.to }] };
        if (node.name !== 'InlineCode') return null;
        const open = node.node.firstChild;
        const close = node.node.lastChild;
        return open !== null && close !== null && open.to < close.from
            ? { parser: macrosInLiteral, overlay: [{ from: open.to, to: close.from }] }
            : null;
    }),
};
