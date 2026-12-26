import type { SyntaxNode } from '@lezer/common';
import { definitionOf, gfmRules, htmlRules, markdownRules } from '@pterror/interact-markdown/rules';
import type { Html, HtmlElement } from '@pterror/interact-markdown/rules';
import type { Rule, Rules, Slice, Surface, Widget } from '@pterror/interact-text/rules';
import { attributesIn, markersOf, parseImageSize } from './dialect.ts';
import { nameMacroOf, nameMacrosIn } from './names.ts';
import type { NameMacro, Named } from './names.ts';
import { htmlPolicy } from './policy.ts';
import type { Loading } from './policy.ts';

/** What the text being drawn says of itself, asked while it is drawn. */
export type Drawn = Loading & {
    /** Undefined: not known. */
    readonly named: (name: NameMacro) => Named | undefined;
    /** Whether the name macros in a range are left as written: a model wrote them. */
    readonly isLiteral: (from: number, to: number) => boolean;
    /** Undefined: its source is drawn. */
    readonly macro: (name: NameMacro, source: string, from: number) => Widget | undefined;
};

const MARK = { class: 'mark', mark: true };

const REFERENCE = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi;

/** `text` with its HTML character references resolved. */
const decoded = (text: string): string =>
    text.replace(REFERENCE, (reference) => {
        const said = new DOMParser().parseFromString(reference, 'text/html').body.textContent;
        return said === '' ? reference : said;
    });

const elementWidget = ({ name, attributes }: HtmlElement): Widget => ({
    toDOM() {
        const made = document.createElement(name);
        for (const [attribute, value] of Object.entries(attributes)) made.setAttribute(attribute, value);
        return made;
    },
    eq: () => false,
});

export const textWidget = (text: string): Widget => ({
    toDOM() {
        const made = document.createElement('span');
        made.textContent = text;
        return made;
    },
    eq: () => false,
});

function childText(node: SyntaxNode, name: string, read: Slice): string | undefined {
    const child = node.getChild(name);
    return child === null ? undefined : read(child.from, child.to);
}

/** The policy's element for the open tag of an `HTMLMarkdownBlock`. */
function markdownBlockElement(block: SyntaxNode, read: Slice, html: Html): HtmlElement | undefined {
    const tag = childText(block, 'HTMLMarkdownTag', read)?.trim();
    const name = /^<([a-zA-Z][\w-]*)/.exec(tag ?? '')?.[1]?.toLowerCase();
    if (tag === undefined || name === undefined) return undefined;
    const attributes = Object.fromEntries([...attributesIn(tag)].map(([key, value]) => [key, decoded(value ?? '')]));
    return html(name, attributes, undefined);
}

/**
 * Where the attributes of an `Element`, `HTMLMarkdownBlock`, `Link` or `Image` are in the source: an element's open
 * tag, a link's part after its text.
 */
function attributesRange(node: SyntaxNode): { from: number; to: number } {
    const open =
        node.name === 'Element'
            ? node.firstChild
            : node.name === 'HTMLMarkdownBlock'
              ? node.getChild('HTMLMarkdownTag')
              : null;
    if (open !== null) return { from: open.from, to: open.to };
    if (node.name === 'Link') return { from: node.getChildren('LinkMark')[1]?.from ?? node.to, to: node.to };
    return { from: node.from, to: node.to };
}

type About = { readonly node: SyntaxNode; readonly read: Slice };

/** `attributes` with the names in them filled in, as an attribute can't hold an element for one. */
function filledAttributes(
    attributes: Readonly<Record<string, string>>,
    { node, read }: About,
    drawn: Drawn,
): Record<string, string> {
    const { from, to } = attributesRange(node);
    // The values come without their positions: a macro in one is the next in the source written the same.
    const written = nameMacrosIn(read(from, to)).map((macro) => ({
        source: read(from + macro.from, from + macro.to),
        isLiteral: drawn.isLiteral(from + macro.from, from + macro.to),
    }));
    const fill = (value: string): string => {
        let out = '';
        let cursor = 0;
        for (const macro of nameMacrosIn(value)) {
            const source = value.slice(macro.from, macro.to);
            const at = written.findIndex((each) => each.source === source);
            const isLiteral = at !== -1 && written.splice(at, 1)[0]?.isLiteral === true;
            const filled = isLiteral ? null : drawn.named(macro.name)?.value;
            out += value.slice(cursor, macro.from) + (filled ?? source);
            cursor = macro.to;
        }
        return out + value.slice(cursor);
    };
    return Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, fill(value)]));
}

type RuleOf = Rules[string];

/**
 * How texts are drawn: markdown, GFM and HTML through the HTML policy, and the app's own syntax. HTML blocks get the
 * `html-block` class to restore HTML's whitespace, since the rest of a text keeps its own. `now`: the text a rule is
 * asked about.
 */
export function look({
    emojis,
    reasoningMarkers,
    now,
    html: policy = htmlPolicy(now),
}: {
    emojis: Readonly<Record<string, string>>;
    reasoningMarkers: readonly string[] | undefined;
    now: () => Drawn;
    html?: Html;
}): Rules {
    let asked: About | null = null;
    const about = <T>(node: SyntaxNode, read: Slice, draw: () => T): T => {
        const before = asked;
        asked = { node, read };
        try {
            return draw();
        } finally {
            asked = before;
        }
    };
    const html: Html = (name, attributes, content) =>
        policy(name, asked === null ? attributes : filledAttributes(attributes, asked, now()), content);
    /** `rule`, the policy knowing which node it is asked about. */
    const knowing = (rule: RuleOf): RuleOf => {
        if (typeof rule === 'function') return (node, read) => about(node, read, () => rule(node, read));
        const { widget, attributes } = rule;
        return {
            ...rule,
            ...(widget === undefined
                ? {}
                : {
                      widget: (node: SyntaxNode, read: Slice, surface: Surface) =>
                          about(node, read, () => widget(node, read, surface)),
                  }),
            ...(attributes === undefined
                ? {}
                : { attributes: (node: SyntaxNode, read: Slice) => about(node, read, () => attributes(node, read)) }),
        };
    };
    const base = Object.fromEntries(
        Object.entries({ ...markdownRules(html), ...gfmRules(html), ...htmlRules(html) }).map(([selector, rule]) => [
            selector,
            knowing(rule),
        ]),
    );
    const markers = new Set(markersOf(reasoningMarkers));
    /** Whether an HTML element or one of its tags, or the element's open tag, is a reasoning marker. */
    const isMarker = (node: SyntaxNode, read: Slice): boolean => {
        const element = node.name === 'Element' ? node : node.parent?.name === 'Element' ? node.parent : null;
        const opening = element?.firstChild ?? null;
        return (
            markers.has(read(node.from, node.to).trim()) ||
            (opening !== null && markers.has(read(opening.from, opening.to).trim()))
        );
    };
    const unlessMarker = (selector: string): RuleOf => {
        const rule = base[selector];
        return (node, read) =>
            markers.size > 0 && isMarker(node, read) ? undefined : typeof rule === 'function' ? rule(node, read) : rule;
    };
    const image: Rule = {
        class: 'mark',
        source: 'beside',
        widget: (node, read) => {
            const target = node.getChild('URL') === null ? definitionOf(node, read) : node;
            const src = target && childText(target, 'URL', read);
            if (target === undefined || src === undefined) return undefined;
            const [alt, altEnd] = node.getChildren('LinkMark');
            const title = childText(target, 'LinkTitle', read);
            const drawn = html(
                'img',
                {
                    alt: alt === undefined || altEnd === undefined ? '' : decoded(read(alt.to, altEnd.from)),
                    src,
                    ...(title === undefined ? {} : { title: decoded(title.slice(1, -1)) }),
                    ...parseImageSize((childText(target, 'ImageSize', read) ?? '').slice(1)),
                },
                undefined,
            );
            return drawn && elementWidget(drawn);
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
                return emoji === undefined ? undefined : textWidget(emoji);
            },
        },
        CommentBlock: { block: true, element: 'div', class: 'html-block' },
        HTMLBlock: { block: true, element: 'div', class: 'html-block' },
        HTMLMarkdownBlock: (node, read) => {
            const block = about(node, read, () => markdownBlockElement(node, read, html));
            return block && { block: true, element: block.name, attributes: () => block.attributes };
        },
        HTMLMarkdownTag: (node, read) =>
            node.parent !== null && markdownBlockElement(node.parent, read, policy) !== undefined ? MARK : undefined,
        Image: knowing(image),
        ImageSize: MARK,
        Macro: {
            source: 'replaced',
            widget: (node, read) => {
                const source = read(node.from, node.to);
                const name = nameMacroOf(source);
                return name === null ? undefined : now().macro(name, source, node.from);
            },
        },
        MacroMark: MARK,
        ReasoningMarkerLine: { block: true, element: 'p' },
    };
}
