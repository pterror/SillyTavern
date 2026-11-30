import { generatedSpansOf, validSpans, isUpstreamGenerated } from '../public/scripts/text-authorship.js';

/**
 * Who a write that stores a message's text is by, which the store records with the text (`text-authorship.js`):
 * - `model`: a generation's: a reply, an alternative, a continuation of the text stored before
 * - `person`: a person's: a message sent, a greeting stored, an edit saved
 * - `upstream`: a text written as upstream wrote it, an import's or an upstream-compatible save's: a new message is the
 *   model's when upstream's generation marks it (`isUpstreamGenerated`), unless it records who wrote it
 * @typedef {object} MessageWriter
 * @property {'model' | 'person' | 'upstream'} origin
 * @property {string | null} [persona] the persona the chat is with, recorded with what a person writes
 */

/**
 * @param {string} a
 * @param {string} b
 * @returns {number} how long their common start is
 */
function commonStart(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
}

/**
 * @param {[number, number][]} spans
 * @returns {[number, number][]} with touching spans joined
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
 * A message as a write stores it, with who wrote its text (`extra.generated`, kept only where upstream's marks don't
 * already say it: `isUpstreamGenerated`) and the persona a person wrote it with (`persona`). A write that keeps the text
 * keeps them as stored; an edit that changes it makes the text the person's, and a continuation adds the model's text
 * after what it keeps.
 * @param {Record<string, any> | null} before the message as stored; none for a new one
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
    } else if (origin === 'person' && typeof writer?.persona === 'string' && !(content.is_user === true && typeof content.persona === 'string')) {
        next.persona = writer.persona;
    }

    return withoutEmptyExtra(next, content);
}

/**
 * @param {Record<string, any>} next
 * @param {Record<string, any>} content as written, which may have no `extra`
 * @returns {Record<string, any>} next, with no `extra` where the content had none and the write records nothing in it
 */
function withoutEmptyExtra(next, content) {
    if (!('extra' in content) && Object.keys(next.extra).length === 0) delete next.extra;
    return next;
}

/**
 * Who wrote a stored message's text, as the page draws its name macros: the persona it was written with and its
 * `extra`'s `generated`, those it records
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
 * Who wrote the texts of messages an action stored, for the answer to it (`written`): what the store recorded at that
 * write, which the page's copies lack
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds
 * @returns {Promise<Record<string, StoredAuthorship> | undefined>} by node; none when they record none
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
 * @returns {Promise<{ authorship?: StoredAuthorship }>} who wrote the stored message's text, as the page draws its macros; none
 *   when it records none
 */
export async function authorshipRecordOf(chat, nodeId) {
    const message = await chat.store.chats.displayedMessage(chat.tree, nodeId);
    const authorship = message ? authorshipOfStored(message) : {};
    return Object.keys(authorship).length ? { authorship } : {};
}
