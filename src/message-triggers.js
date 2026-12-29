/**
 * The words in messages that set off lorebook entries, as the replies whose prompts had those entries record them
 * (`world-info/activation-record.js`). A word belongs to the latest reply of the line that it set an entry off for.
 */
import { getStringHash } from './hash-utils.js';

/**
 * @typedef {{ from: number, to: number, reply: string, entries: number[] }} Trigger `entries`: which of those `reply`
 *   used, by their place in its record, in order
 * @typedef {{ of: number, triggers: Trigger[] }} Layer disjoint, in order; `of`: hash of the text they are places in
 * @typedef {Map<string, Layer[]>} Triggers by the message the words are in, the latest reply first
 */

/**
 * @param {{ from: number, to: number, entry: number }[]} spans
 * @param {string} reply
 * @returns {Trigger[]} disjoint, in order, parted wherever the entries differ
 */
function parted(spans, reply) {
    const points = [...new Set(spans.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
    /** @type {Trigger[]} */
    const triggers = [];
    for (const [i, from] of points.slice(0, -1).entries()) {
        const to = points[i + 1];
        const over = spans.filter(span => span.from <= from && to <= span.to);
        const entries = [...new Set(over.map(({ entry }) => entry))].sort((a, b) => a - b);
        if (!entries.length) continue;
        const last = triggers.at(-1);
        if (last?.to === from && String(last.entries) === String(entries)) last.to = to;
        else triggers.push({ from, to, reply, entries });
    }
    return triggers;
}

/**
 * @param {string} reply
 * @param {any} record as stored, which any version of the app may have written
 * @returns {[string, Layer][]} by the message the words are in
 */
function layersOf(reply, record) {
    /** @type {Map<string, Map<number, { from: number, to: number, entry: number }[]>>} */
    const spans = new Map();
    const entries = Array.isArray(record.entries) ? record.entries : [];
    for (const [entry, used] of entries.entries()) {
        const keys = Array.isArray(used?.keys) ? used.keys : [];
        for (const source of keys.flatMap((/** @type {any} */ key) => key?.in ?? [])) {
            if (typeof source?.node !== 'string' || !Array.isArray(source.spans)) continue;
            const byText = spans.get(source.node) ?? new Map();
            const into = byText.get(source.of) ?? [];
            for (const [from, to] of source.spans) if (from >= 0 && from < to) into.push({ from, to, entry });
            spans.set(source.node, byText.set(source.of, into));
        }
    }
    /** @type {[string, Layer][]} */
    const layers = [];
    for (const [node, byText] of spans) {
        for (const [of, each] of byText) layers.push([node, { of, triggers: parted(each, reply) }]);
    }
    return layers;
}

/**
 * @param {Record<string, any>[]} messages stored, in the order of their line
 * @returns {Triggers} what the replies among them record, of messages above them too
 */
export function triggersBy(messages) {
    /** @type {Triggers} */
    const found = new Map();
    for (const { node_id: reply, is_user: isUser, is_system: isHidden, extra } of messages.toReversed()) {
        if (isUser || isHidden || !extra?.activations) continue;
        for (const [node, layer] of layersOf(reply, extra.activations)) {
            const layers = found.get(node);
            if (layers) layers.push(layer);
            else found.set(node, [layer]);
        }
    }
    return found;
}

/**
 * @param {Trigger[]} over
 * @param {Trigger[]} under
 * @returns {Trigger[]} those of `over`, and of `under` where `over` has none
 */
function laid(over, under) {
    const left = under.flatMap(trigger => {
        /** @type {Trigger[]} */
        const parts = [];
        let { from } = trigger;
        for (const above of over) {
            if (above.to <= from || trigger.to <= above.from) continue;
            if (from < above.from) parts.push({ ...trigger, from, to: above.from });
            from = above.to;
        }
        if (from < trigger.to) parts.push({ ...trigger, from });
        return parts;
    });
    return [...over, ...left].sort((a, b) => a.from - b.from);
}

/**
 * @param {string} text as the message is now; what was found in another text of it is left out
 * @param {Layer[]} layers the latest reply first
 * @returns {Trigger[]} disjoint, in order
 */
export function triggersIn(text, layers) {
    if (!layers.length) return [];
    const hash = getStringHash(text);
    /** @type {Trigger[]} */
    let found = [];
    for (const { of, triggers } of layers) {
        if (of === hash) found = laid(found, triggers.filter(({ to }) => to <= text.length));
    }
    return found;
}
