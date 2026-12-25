import { generatedSpansOf, validSpans, isUpstreamGenerated } from '../public/scripts/text-authorship.js';

/**
 * Author of a message text write, recorded with the text (`text-authorship.js`):
 * - `model`: generation output (reply, alternative, continuation)
 * - `person`: sent message, stored greeting, saved edit
 * - `upstream`: import or upstream-compatible save; a new message counts as the model's when `isUpstreamGenerated`,
 *   unless it records its author
 * @typedef {object} MessageWriter
 * @property {'model' | 'person' | 'upstream'} origin
 * @property {string | null} [persona] whom the user plays; recorded on what they write in others' messages, as
 *   `speaker` says it of their own
 */

/**
 * @param {string} a
 * @param {string} b
 * @returns {number} length of the common prefix
 */
function commonStart(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
}

/**
 * @param {[number, number][]} spans
 * @returns {[number, number][]} `spans` with overlapping or touching spans merged
 */
function joined(spans) {
    /** @type {[number, number][]} */
    const out = [];
    for (const [from, to] of spans) {
        const last = out.at(-1);
        if (last && last[1] >= from) last[1] = Math.max(last[1], to);
        else out.push([from, to]);
    }
    return out;
}

/**
 * @param {Record<string, any>} message
 * @returns {Record<string, any>}
 */
const extraOf = message => (message.extra && typeof message.extra === 'object' && !Array.isArray(message.extra) ? { ...message.extra } : {});

/**
 * Sets `extra.generated` (only where `isUpstreamGenerated` doesn't already tell) and `persona` on `content`. Unchanged
 * text keeps the stored authorship; an edit makes the text the person's; a continuation marks the appended text as the
 * model's.
 * @param {Record<string, any> | null} before stored message; null for a new one
 * @param {Record<string, any>} content
 * @param {MessageWriter | null | undefined} writer
 * @returns {Record<string, any>}
 */
export function authoredContent(before, content, writer) {
    if (!content || typeof content.mes !== 'string') return content;
    const origin = writer?.origin ?? 'upstream';
    const text = content.mes;
    const kept = before !== null && typeof before.mes === 'string' && before.mes === text;
    /** @type {Record<string, any>} */
    const next = { ...content, extra: extraOf(content) };
    if (kept && origin !== 'model') {
        const stored = extraOf(before);
        if ('generated' in stored) next.extra.generated = stored.generated;
        else delete next.extra.generated;
        if ('persona' in before) next.persona = before.persona;
        else delete next.persona;
        return withoutEmptyExtra(next, content);
    }

    /** @type {[number, number][]} */
    let generated;
    if (origin === 'model') {
        const start = before === null ? 0 : commonStart(typeof before.mes === 'string' ? before.mes : '', text);
        /** @type {[number, number][]} */
        const spans = [];
        for (const [from, to] of before === null ? [] : generatedSpansOf(before)) if (from < start) spans.push([from, Math.min(to, start)]);
        if (start < text.length) spans.push([start, text.length]);
        generated = joined(spans);
    } else if (before === null && origin === 'upstream') {
        generated = validSpans(next.extra.generated, text.length) ?? (text !== '' && isUpstreamGenerated(content) ? [[0, text.length]] : []);
    } else {
        generated = [];
    }
    delete next.extra.generated;
    if (JSON.stringify(generated) !== JSON.stringify(generatedSpansOf(next))) next.extra.generated = generated;

    if (origin === 'model') {
        if (before !== null && 'persona' in before) next.persona = before.persona;
    } else if (origin === 'person' && typeof writer?.persona === 'string') {
        next.persona = writer.persona;
    }
    if (content.is_user === true) delete next.persona;

    return withoutEmptyExtra(next, content);
}

/**
 * @param {Record<string, any>} next
 * @param {Record<string, any>} content may lack `extra`
 * @returns {Record<string, any>} `next` without `extra` when `content` had none and nothing was recorded in it
 */
function withoutEmptyExtra(next, content) {
    if (!('extra' in content) && Object.keys(next.extra).length === 0) delete next.extra;
    return next;
}

/**
 * Stored `persona` and `extra.generated`, which the page needs to draw name macros.
 * @typedef {{ persona?: string, generated?: unknown }} StoredAuthorship
 */

/**
 * @param {Record<string, any>} message
 * @returns {StoredAuthorship}
 */
export function authorshipOfStored(message) {
    const extra = extraOf(message);
    return {
        ...(typeof message.persona === 'string' ? { persona: message.persona } : {}),
        ...('generated' in extra ? { generated: extra.generated } : {}),
    };
}

/**
 * Stored authorship of the given messages for a response's `written` field; the page's copies lack it.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds
 * @returns {Promise<Record<string, StoredAuthorship> | undefined>} by node id; undefined when none records any
 */
export async function storedAuthorship(chat, nodeIds) {
    const ids = [...new Set(nodeIds.filter(id => typeof id === 'string' && id !== ''))].map(String);
    /** @type {Record<string, StoredAuthorship>} */
    const authorship = {};
    for (const id of ids) {
        const message = await chat.store.chats.displayedMessage(chat.tree, id);
        if (message) authorship[id] = authorshipOfStored(message);
    }
    return Object.keys(authorship).length ? authorship : undefined;
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {string} nodeId
 * @returns {Promise<{ authorship?: StoredAuthorship }>} empty when the message records no
 *   authorship
 */
export async function authorshipRecordOf(chat, nodeId) {
    const message = await chat.store.chats.displayedMessage(chat.tree, nodeId);
    const authorship = message ? authorshipOfStored(message) : {};
    return Object.keys(authorship).length ? { authorship } : {};
}
