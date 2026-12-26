import hljs from 'highlight.js';
import type { Overlay, Range } from '@pterror/interact-text/viewer';

type Span = { from: number; to: number; class: string };

/** highlight.js's token tree, which its published types leave out. */
type Token = string | { readonly scope?: string; readonly children: readonly Token[] };

/** Code blocks whose colors are kept. */
const MAX_KEPT = 200;

/** The classes highlight.js's HTML output gives `scope`, e.g. `hljs-title class_`. */
function classesOf(scope: string): string {
    if (scope.startsWith('language:')) return scope.replace('language:', 'language-');
    const [first = '', ...rest] = scope.split('.');
    return [`hljs-${first}`, ...rest.map((part, at) => `${part}${'_'.repeat(at + 1)}`)].join(' ');
}

/** Offsets are relative to `code`. */
function spansOf(code: string, language: string): Span[] {
    const result =
        language !== '' && hljs.getLanguage(language) !== undefined
            ? hljs.highlight(code, { language, ignoreIllegals: true })
            : hljs.highlightAuto(code);
    const spans: Span[] = [];
    let at = 0;
    const visit = (token: Token) => {
        if (typeof token === 'string') {
            at += token.length;
            return;
        }
        const from = at;
        for (const child of token.children) visit(child);
        if (token.scope !== undefined && at > from) spans.push({ from, to: at, class: classesOf(token.scope) });
    };
    visit((result as unknown as { _emitter: { rootNode: Token } })._emitter.rootNode);
    return spans.sort((one, other) => (one.from === other.from ? other.to - one.to : one.from - other.from));
}

/** Colors code blocks by the language they name, else by the one detected. */
export function codeHighlighting(): Overlay {
    // The one used last is last.
    const kept = new Map<string, Span[]>();
    const spansIn = (code: string, language: string) => {
        const key = `${language}\0${code}`;
        const spans = kept.get(key) ?? spansOf(code, language);
        kept.delete(key);
        kept.set(key, spans);
        const [oldest] = kept.keys();
        if (kept.size > MAX_KEPT && oldest !== undefined) kept.delete(oldest);
        return spans;
    };
    return {
        ranges(from, to, { slice, tree }) {
            const ranges: Range[] = [];
            tree.iterate({
                from,
                to,
                enter(node) {
                    if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return true;
                    const texts = node.node.getChildren('CodeText');
                    const first = texts[0];
                    const last = texts.at(-1);
                    if (first === undefined || last === undefined) return false;
                    const info = node.node.getChild('CodeInfo');
                    const language = info === null ? '' : (slice(info.from, info.to).trim().split(/\s/)[0] ?? '');
                    for (const span of spansIn(slice(first.from, last.to), language))
                        ranges.push({ from: first.from + span.from, to: first.from + span.to, class: span.class });
                    return false;
                },
            });
            return ranges;
        },
        watch: () => () => undefined,
    };
}
