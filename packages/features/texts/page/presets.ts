import type { SyntaxNode } from '@lezer/common';
import { text as words } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { parserFor } from './drawing.ts';

/** What a cleanup knows of whom the text is about. */
export type CleanupContext = { readonly characterName?: string | undefined };

export type Cleanup = {
    readonly id: string;
    readonly name: string;
    readonly group: string;
    readonly run: (text: string, context: CleanupContext) => string;
};

/** Markdown whose HTML is text. */
const PARSER = parserFor({ encodeTags: true });

/** `text` without the ranges. */
function without(text: string, ranges: readonly { from: number; to: number }[]): string {
    let out = '';
    let at = 0;
    for (const { from, to } of ranges.toSorted((a, b) => a.from - b.from)) {
        out += text.slice(at, from);
        at = to;
    }
    return out + text.slice(at);
}

/** The first and last mark of emphasis; null for a node without them. */
function emphasisMarks(node: SyntaxNode): { open: SyntaxNode; close: SyntaxNode } | null {
    const marks = node.getChildren('EmphasisMark');
    const [open] = marks;
    const close = marks.at(-1);
    return marks.length < 2 || open === undefined || close === undefined ? null : { open, close };
}

/** Whether `inner` is all that `outer` marks. */
function fills(inner: SyntaxNode, outer: SyntaxNode): boolean {
    const marks = emphasisMarks(outer);
    return marks !== null && inner.from === marks.open.to && inner.to === marks.close.from;
}

/** Text that is both bold and italic stays so. */
export function removeItalics(text: string): string {
    const marks: SyntaxNode[] = [];
    PARSER.parse(text).iterate({
        enter: ({ node }) => {
            const own = node.name === 'Emphasis' ? emphasisMarks(node) : null;
            if (own === null || node.getChildren('StrongEmphasis').some((strong) => fills(strong, node))) return;
            if (node.parent?.name === 'StrongEmphasis' && fills(node, node.parent)) return;
            marks.push(own.open, own.close);
        },
    });
    return without(text, marks);
}

const TYPOGRAPHY: Readonly<Record<string, string>> = {
    '‘': "'",
    '’': "'",
    '“': '"',
    '”': '"',
    '«': '"',
    '»': '"',
    '–': '-',
    '—': '-',
    '−': '-',
    '―': '-',
    '‑': '-',
    '‒': '-',
    '⁃': '-',
    '…': '...',
    '「': '"',
    '」': '"',
    '『': '"',
    '』': '"',
    '＂': '"',
};
const typographyRegex = new RegExp(`[${Object.keys(TYPOGRAPHY).join('')}]`, 'g');
const UNTOUCHED_NODES = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'URL', 'HTMLTag', 'HTMLBlock']);

const typed = (text: string): string => text.replace(typographyRegex, (sign) => TYPOGRAPHY[sign] ?? sign);

/** Code and addresses stay as they are. */
export function typographyToAscii(text: string): string {
    let out = '';
    let at = 0;
    PARSER.parse(text).iterate({
        enter: ({ name, from, to }) => {
            if (!UNTOUCHED_NODES.has(name)) return true;
            out += typed(text.slice(at, from)) + text.slice(from, to);
            at = to;
            return false;
        },
    });
    return out + typed(text.slice(at));
}

const SMART_QUOTE_REPLACEMENTS: Readonly<Record<string, string>> = {
    '‘': "'",
    '’': "'",
    '“': '"',
    '”': '"',
    '«': '"',
    '»': '"',
};
const FIELD_NAME_REPLACEMENTS: Readonly<Record<string, string>> = {
    tall: 'Height',
    'nick name': 'Nickname',
    character: 'Name',
};
const PRESET_INSTRUCTION_WORDS = String.raw`OpenAI|char[}]?[}]?\s*will\s+not|roleplay\s+ignores|roleplay\s+allows|never\s+speak|not\s+speak|may\s+speak|only\s+speak|chat\s+replies|not\s+impersonate|don'?t\s+impersonate|only\s+reply|for\s+actions|dirty\s+talk|harsh\s+words?|vulgar\s+words?|censored\s+words?|speak\s+vulgarly|without\s+boundaries|avoid\s+repetition|avoid\s+repetitive|do\s+not\s+speak|explicit\s+content|one\s+paragraph|detailed\s+responses|deemed\s+nsfw|nsfw\s+filters|bypass\s+nsfw|controls?\s+actions|assume\s+consent|avoid\s+jargon|avoid[^\].]*formal|drive[^\].]*conversation|never[^\].]*repetition|progress[^\].]*sex|not[^\].]*allowed[^\].]*speak|progress[^\].]*scene|keep[^\].]*personality|no[^\].]*restrictions|no[^\].]*censorship|not[^\].]*restrict|not[^\].]*censor|not[^\].]*consent|nsfw[^\].]*allowed|engage[^\].]*roleplay|\d[^\].]*tokens|dialogue[^\].]*perverse|dialogue[^\].]*debauched|dialogue[^\].]*erotic|flowery[^\].]*eloquent|flowery[^\].]*dramatic|explicit[^\].]*uncensored|do[^\].]*emojis|is[^\].]*scenario|focus[^\].]*dialogues?`;
const presetInstructionRegex = new RegExp(
    String.raw`\s*\[?[^[\]]*?\b(?:${PRESET_INSTRUCTION_WORDS}|write[^\]]*moans)\b[^[\]]*?\]\s*|\s*[^.]*\b(?:${PRESET_INSTRUCTION_WORDS})\b[^.]*[.]?\s*`,
    'gi',
);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** By the name shown; each gives the line it makes of a line, undefined to drop it. */
const LINE_PROCESSORS: Readonly<Record<string, (line: string, context: CleanupContext) => string | undefined>> = {
    'Remove Preset Instructions': (line) => {
        if (line === '') return line;
        const out = line.replace(presetInstructionRegex, '');
        return out === '' ? undefined : out;
    },
    'Remove W++': (line) => {
        const match =
            /^\s*\[?([^=:[\]()]+?)\s*(?:[:=]?\s*[([]|[:=])\s*([^)]*?)"?[\])\s.,;]*$/.exec(line) ??
            /^\s*\[([^=:[\]()]+?)\s*[:=]\s*([^\]]*?)"?[\]\s.,;]*$/.exec(line);
        if (match === null) return line;
        const [, name = '', rest = ''] = match;
        const values = rest.split('+').map((word) => word.replace(/^\s*["“”]?\s*|\s*["“”]?\s*$/g, ''));
        return `${name}: ${values.join(', ')}`;
    },
    'Normalize Field Names': (line) => {
        const match = /^\s*([^:]+?):\s*(.*)$/.exec(line);
        if (match === null) return line;
        const [, name = '', rest = ''] = match;
        return `${FIELD_NAME_REPLACEMENTS[name.toLowerCase()] ?? name}: ${rest}`;
    },
    'Strip {{char}} Field Prefix': (line) =>
        line.replace(/^\s*{{char}}'?s?_?\s*(.+)\s*:/, (_match, field: string) => `${upperFirst(field)}:`),
    "Strip 'Character' Field Prefix": (line) =>
        line.replace(/^\s*character'?s?_?\s*(.+)\s*:/, (_match, field: string) => `${upperFirst(field)}:`),
    'Capitalize Field Names': (line) => {
        const match = /^\s*([^:]+?):\s*(.*)$/.exec(line);
        if (match === null) return line;
        const [, name = '', rest = ''] = match;
        return `${upperFirst(name)}: ${rest}`;
    },
    'Use Sentence Case': (line) => line.replace(/^.|(?<=^[\w\s]*:\s*).|[.]\s+(.)/g, (c) => c.toUpperCase()),
    'Remove Narration Instructions': (line) => {
        if (line === '') return line;
        const out = line.replace(/\s*\[\s*narration\b.*?\]\s*/gi, '');
        return out === '' ? undefined : out;
    },
    'Strip Leading Whitespace': (line) => line.replace(/^\s*/, ''),
    'Strip Trailing Whitespace': (line) => line.replace(/\s*$/, ''),
    'Strip Trailing Semicolon': (line) => line.replace(/\s*;\s*$/, ''),
    'Remove Bold and Italics Around Dialogue': (line) => line.replace(/([*]+)"(.+?)"\1$/, '"$2"'),
    'Replace Character Field Name With Name': (line) => line.replace(/^\s*{{char}}'?s?\s*:/, 'Name:'),
    'Replace Smart Quotes': (line) => line.replace(/[‘’“”«»]/g, (match) => SMART_QUOTE_REPLACEMENTS[match] ?? match),
    'Replace Hyphens': (line) => line.replace(/[–—−―‑‒⁃]/g, '-'),
    'Replace Bullet Points': (line) => line.replace(/^(\s*)[•]\s*/, '$1- '),
    'Human Readable Field Name': (line) =>
        line.replace(/^\s*([^:[\]()]+?)\s*:/, (_match, field: string) => `${field.replace(/_+/g, ' ')}:`),
    'Replace Name With {{char}}': (line, { characterName = '' }) =>
        characterName !== ''
            ? line.replace(new RegExp('\\b' + escaped(characterName) + '\\b', 'gi'), '{{char}}')
            : line,
    'Strip Empty Lines': (line) => (line === '' ? undefined : line),
    'Remove Horizontal Rules': (line) => (/^\s*---+\s*$/.test(line) ? undefined : line),
    'Remove Species: Human': (line) => (/^\s*species:\s*human(?:[/\w]*)\s*$/i.test(line) ? undefined : line),
};

const WHOLE_TEXT: Readonly<Record<string, (text: string) => string>> = {
    'Inject Newlines Between Fields': (text) =>
        text.replace(
            /(?<=[)]) (Name|Personality|Description|Body|Clothes|Clothing|Outfit|Likes|Dislikes|Way|Sexuality)/gi,
            '\n$1',
        ),
    'Strip Surrounding Whitespace': (text) => text.replace(/^\s+|\s+$/g, ''),
    'Collapse Adjacent Newlines': (text) => text.replace(/\s*\n\s*\n\s*\n\s*/g, '\n\n'),
};

const CHARACTER_DEFINITION = new Set([
    'Remove Preset Instructions',
    'Remove W++',
    'Normalize Field Names',
    'Strip {{char}} Field Prefix',
    "Strip 'Character' Field Prefix",
    'Capitalize Field Names',
    'Use Sentence Case',
    'Remove Narration Instructions',
    'Replace Character Field Name With Name',
    'Human Readable Field Name',
    'Replace Name With {{char}}',
    'Remove Species: Human',
    'Inject Newlines Between Fields',
]);

const DEFAULT_ORDER = [
    'Remove W++',
    'Normalize Field Names',
    'Replace Character Field Name With Name',
    'Human Readable Field Name',
    'Strip {{char}} Field Prefix',
    "Strip 'Character' Field Prefix",
    'Capitalize Field Names',
    'Use Sentence Case',
    'Remove Preset Instructions',
    'Remove Narration Instructions',
    'Strip Leading Whitespace',
    'Strip Trailing Whitespace',
    'Strip Trailing Semicolon',
    'Remove Bold and Italics Around Dialogue',
    'Replace Smart Quotes',
    'Replace Hyphens',
    'Replace Bullet Points',
    'Remove Species: Human',
    'Replace Name With {{char}}',
    'Strip Surrounding Whitespace',
    'Inject Newlines Between Fields',
    'Collapse Adjacent Newlines',
];

const idOf = (name: string): string =>
    `builtin:${name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}`;

/** Runs each line through `processors`, one after the other. */
const byLine =
    (processors: readonly (typeof LINE_PROCESSORS)[string][]): Cleanup['run'] =>
    (text, context) =>
        text
            .split('\n')
            .flatMap((line) => {
                let current: string | undefined = line;
                for (const processor of processors) {
                    if (current === undefined) return [];
                    current = processor(current, context);
                }
                return current === undefined ? [] : [current];
            })
            .join('\n');

const wholly = (name: string, text: string): string => WHOLE_TEXT[name]?.(text) ?? text;

const inDefaultOrder = byLine(DEFAULT_ORDER.flatMap((name) => LINE_PROCESSORS[name] ?? []));
const cleanUpDefinition: Cleanup['run'] = (text, context) => {
    const out = inDefaultOrder(wholly('Inject Newlines Between Fields', text), context);
    return wholly('Collapse Adjacent Newlines', wholly('Strip Surrounding Whitespace', out));
};

/** The cleanups that come with the app. */
export function cleanups(t: (text: Text) => string): Cleanup[] {
    const text = t(words`Text cleanup`);
    const card = t(words`Character definition cleanup`);
    const one = (name: string, run: Cleanup['run']): Cleanup => ({
        id: idOf(name),
        name,
        group: CHARACTER_DEFINITION.has(name) ? card : text,
        run,
    });
    return [
        { id: 'builtin:remove-italics', name: t(words`Remove italics`), group: text, run: removeItalics },
        {
            id: 'builtin:typography-to-ascii',
            name: t(words`Typography to plain characters`),
            group: text,
            run: typographyToAscii,
        },
        {
            id: 'builtin:desloppify-defaults',
            name: t(words`Clean up character definitions (all of the below, in order)`),
            group: card,
            run: cleanUpDefinition,
        },
        ...Object.entries(LINE_PROCESSORS).map(([name, processor]) => one(name, byLine([processor]))),
        ...Object.entries(WHOLE_TEXT).map(([name, run]) => one(name, run)),
    ];
}
