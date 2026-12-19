import { hljs } from '../../lib.js';

/**
 * @typedef {import('@pterror/interact-editor/reader').Overlay} Overlay
 * @typedef {import('@pterror/interact-editor/reader').Range} Range
 */

/** @type {Map<string, { from: number, to: number, class: string }[]>} */
const highlighted = new Map();
const MAX_ENTRIES = 200;

/**
 * @param {string} scope
 * @returns {string} the classes highlight.js's HTML output gives scope, e.g. `hljs-title class_`
 */
function classesOf(scope) {
    if (scope.startsWith('language:')) return scope.replace('language:', 'language-');
    const [first, ...rest] = scope.split('.');
    return [`hljs-${first}`, ...rest.map((part, i) => `${part}${'_'.repeat(i + 1)}`)].join(' ');
}

/**
 * @param {string} code
 * @param {string} language
 * @returns {{ from: number, to: number, class: string }[]} offsets are relative to code; cached by language and code
 */
function spansOf(code, language) {
    const key = `${language}\0${code}`;
    const known = highlighted.get(key);
    if (known) return known;
    const result = language && hljs.getLanguage(language)
        ? hljs.highlight(code, { language, ignoreIllegals: true })
        : hljs.highlightAuto(code);
    /** @type {{ from: number, to: number, class: string }[]} */
    const spans = [];
    let at = 0;
    /** @param {any} node */
    const visit = (node) => {
        if (typeof node === 'string') {
            at += node.length;
            return;
        }
        const from = at;
        for (const child of node.children ?? []) visit(child);
        if (node.scope && at > from) spans.push({ from, to: at, class: classesOf(node.scope) });
    };
    // @ts-ignore _emitter (the token tree) is missing from highlight.js's published types.
    visit(result._emitter.rootNode);
    spans.sort((one, other) => one.from - other.from || other.to - one.to);
    if (highlighted.size >= MAX_ENTRIES) highlighted.delete(highlighted.keys().next().value);
    highlighted.set(key, spans);
    return spans;
}

/**
 * Highlights FencedCode and CodeBlock nodes; the language is the fence's info string, else auto-detected.
 * @type {Overlay}
 */
export const codeHighlighting = {
    ranges(from, to, { read, tree }) {
        /** @type {Range[]} */
        const ranges = [];
        tree.iterate({
            from,
            to,
            enter(node) {
                if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return true;
                const texts = node.node.getChildren('CodeText');
                const first = texts[0];
                const last = texts.at(-1);
                if (!first || !last) return false;
                const info = node.node.getChild('CodeInfo');
                const language = info ? read(info.from, info.to).trim().split(/\s/)[0] ?? '' : '';
                for (const span of spansOf(read(first.from, last.to), language)) {
                    ranges.push({ from: first.from + span.from, to: first.from + span.to, class: span.class });
                }
                return false;
            },
        });
        return ranges;
    },
    watch: () => () => undefined,
};
