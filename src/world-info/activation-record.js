import { findKeySpans } from './key-matching.js';
import { getStringHash } from '../../public/scripts/hash-utils.js';

/**
 * @typedef {{ book: string, entry: string }} EntryRef `entry` is the entry's own id, `book` the lorebook it was read from
 * @typedef {{ node: string, spans: [number, number][], of: number } | { sent: true, spans: [number, number][], of: number } | { field: string } | { inject: string }} RecordSource
 * @typedef {{
 *   ref: EntryRef,
 *   reason: import('./activation.js').ActivationReason,
 *   step: number,
 *   keys: { key: string, in: RecordSource[] }[],
 *   via: number[],
 *   position: number | null,
 *   depth: number | null,
 *   role: number | null,
 * }} RecordEntry
 * @typedef {{ entries: RecordEntry[], cut: { ref: EntryRef, reason: 'budget' | 'chance' | 'group' }[] }} ActivationRecord
 */

/**
 * @param {import('./activation.js').WIEntry} entry
 * @returns {EntryRef}
 */
const refOf = entry => ({ book: String(/** @type {any} */ (entry).book), entry: String(/** @type {any} */ (entry).id) });

/**
 * @param {number | undefined} value
 * @returns {number | null}
 */
const numberOrNull = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * @param {import('./activation.js').ActivationTrace} trace
 * @param {object} context
 * @param {{ nodeId: string | null, text: string }[]} context.messages newest first (index = depth)
 * @param {string[]} context.injects in insertion order
 * @returns {ActivationRecord | null}
 */
export function buildActivationRecord(trace, { messages, injects }) {
    if (!trace.activated.length && !trace.cut.length) return null;
    const index = new Map(trace.activated.map((a, i) => [a.entry, i]));
    /** @type {RecordEntry[]} */
    const entries = trace.activated.map(a => ({
        ref: refOf(a.entry),
        reason: a.reason,
        step: a.step,
        keys: a.keys.map(({ key, sources }) => ({
            key,
            in: sources.flatMap(/** @returns {RecordSource[]} */ source => {
                if ('depth' in source) {
                    const message = messages[source.depth];
                    if (!message || message.nodeId === '') return [];
                    const spans = findKeySpans(message.text, key, a.entry, trace.defaults);
                    const of = getStringHash(message.text);
                    return [message.nodeId === null ? { sent: true, spans, of } : { node: message.nodeId, spans, of }];
                }
                if ('field' in source) return [{ field: source.field }];
                if ('inject' in source) return [{ inject: injects[source.inject] ?? 'other' }];
                return [];
            }),
        })),
        via: a.via.flatMap(v => {
            const i = index.get(v);
            return i === undefined ? [] : [i];
        }),
        position: numberOrNull(/** @type {any} */ (a.entry).position),
        depth: numberOrNull(/** @type {any} */ (a.entry).depth),
        role: numberOrNull(/** @type {any} */ (a.entry).role),
    }));
    return { entries, cut: trace.cut.map(c => ({ ref: refOf(c.entry), reason: c.reason })) };
}

/**
 * @param {ActivationRecord} record
 * @param {string} nodeId
 * @returns {ActivationRecord}
 */
export function withSentMessage(record, nodeId) {
    return {
        ...record,
        entries: record.entries.map(e => ({
            ...e,
            keys: e.keys.map(k => ({
                ...k,
                in: k.in.map(s => ('sent' in s ? { node: nodeId, spans: s.spans, of: s.of } : s)),
            })),
        })),
    };
}

/**
 * @param {ActivationRecord | null | undefined} before
 * @param {ActivationRecord} after
 * @returns {ActivationRecord}
 */
export function mergeRecords(before, after) {
    if (!before || !Array.isArray(before.entries)) return after;
    const key = (/** @type {EntryRef} */ ref) => ref.entry;
    const at = new Map(after.entries.map((e, i) => [key(e.ref), i]));
    const kept = before.entries.filter(e => !at.has(key(e.ref)));
    kept.forEach((e, i) => at.set(key(e.ref), after.entries.length + i));
    const entries = [
        ...after.entries,
        ...kept.map(e => ({
            ...e,
            via: [...new Set(e.via.flatMap(v => {
                const target = before.entries[v];
                const i = target ? at.get(key(target.ref)) : undefined;
                return i === undefined ? [] : [i];
            }))],
        })),
    ];
    const used = new Set(entries.map(e => key(e.ref)));
    const cut = [...after.cut, ...(before.cut ?? []).filter(c => !used.has(key(c.ref)) && !after.cut.some(a => key(a.ref) === key(c.ref)))];
    return { entries, cut };
}

/**
 * Deduplicated matched keys per entry, in activation order; null for an entry not in `record`.
 * @param {{ entries: Pick<RecordEntry, 'ref' | 'keys'>[] } | null | undefined} record
 * @param {(string | null)[]} entries their own ids
 * @returns {(string[] | null)[]}
 */
export function triggeringKeys(record, entries) {
    const found = record?.entries ?? [];
    return entries.map(entry => {
        const came = found.find(e => e.ref.entry === entry);
        if (!came) return null;
        return [...new Set((Array.isArray(came.keys) ? came.keys : []).map(k => k?.key).filter(k => typeof k === 'string' && k !== ''))];
    });
}
