import { getStringHash } from '../hash-utils.js';
import { TRIGGER_MARK_CLASS, TRIGGER_MARK_EARLIER_CLASS } from '/ui/entry.js';

/**
 * @typedef {import('@pterror/interact-editor/reader').Range} Range
 */

/**
 * @typedef {object} LoreMarks lore key matches from replies' `extra.activations`, indexed by the message matched in
 * @property {Record<string, any>[]} replies in chat order
 * @property {string | null} latest node_id of the latest reply; marks from other replies get TRIGGER_MARK_EARLIER_CLASS
 * @property {Map<string, { reply: number, entry: number, of: unknown, spans: unknown[] }[]>} sources by node id: reply
 *   index, entry index, hash of the text the spans index into (`of`), and the spans
 */

/**
 * @param {Record<string, any>[]} replies in chat order
 * @param {string | null} latest node_id of the chat's latest reply
 * @returns {LoreMarks}
 */
export function loreMarksOf(replies, latest) {
    /** @type {LoreMarks['sources']} */
    const sources = new Map();
    replies.forEach((reply, at) => {
        const entries = reply?.extra?.activations?.entries;
        if (!Array.isArray(entries)) return;
        entries.forEach((entry, index) => {
            for (const key of Array.isArray(entry?.keys) ? entry.keys : []) {
                for (const source of Array.isArray(key?.in) ? key.in : []) {
                    if (typeof source?.node !== 'string' || !Array.isArray(source.spans)) continue;
                    const into = sources.get(source.node) ?? [];
                    into.push({ reply: at, entry: index, of: source.of, spans: source.spans });
                    sources.set(source.node, into);
                }
            }
        });
    });
    return { replies, latest, sources };
}

/**
 * Spans are dropped unless their `of` hash matches text. Where spans from several replies overlap, the range belongs to
 * the latest reply, and `data-lore` lists that reply's entries covering it.
 * @param {LoreMarks} marks
 * @param {string} nodeId message node id
 * @param {string} text the message's current text
 * @returns {Range[]} disjoint, in order
 */
export function loreMarkRanges(marks, nodeId, text) {
    const sources = marks.sources.get(nodeId);
    if (!sources) return [];
    const hash = getStringHash(text);
    /** @type {{ from: number, to: number, reply: number, entry: number }[]} */
    const spans = [];
    for (const source of sources) {
        if (source.of !== hash) continue;
        for (const span of source.spans) {
            if (!Array.isArray(span)) continue;
            const [from, to] = span;
            if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= text.length && from < to) {
                spans.push({ from, to, reply: source.reply, entry: source.entry });
            }
        }
    }
    const points = [...new Set(spans.flatMap(span => [span.from, span.to]))].sort((a, b) => a - b);
    /** @type {Range[]} */
    const ranges = [];
    for (let i = 0; i + 1 < points.length; i++) {
        const from = points[i];
        const to = points[i + 1];
        const over = spans.filter(span => span.from <= from && to <= span.to);
        if (!over.length) continue;
        const at = Math.max(...over.map(span => span.reply));
        const here = [...new Set(over.filter(span => span.reply === at).map(span => span.entry))].sort((a, b) => a - b);
        const reply = String(marks.replies[at]?.node_id);
        ranges.push({
            from,
            to,
            class: `lore-mark ${TRIGGER_MARK_CLASS}${reply === marks.latest ? '' : ` ${TRIGGER_MARK_EARLIER_CLASS}`}`,
            attributes: { 'data-lore': here.join(' '), 'data-lore-reply': reply, tabindex: '0' },
        });
    }
    return ranges;
}
