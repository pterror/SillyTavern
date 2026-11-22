import { generatedSpansOf, templateMacrosOf, validSpans, isUpstreamGenerated } from '../public/scripts/text-authorship.js';
import { isVaryingMacro } from '../public/scripts/safe-macros.js';

/**
 * Who a write that stores a message's text is by, which the store records with the text (`text-authorship.js`):
 * - `model`: a generation's: a reply, an alternative, a continuation of the text stored before
 * - `person`: a person's: a message sent, a greeting stored, an edit saved
 * - `upstream`: a text written as upstream wrote it, an import's or an upstream-compatible save's: a new message is the
 *   model's when upstream's generation marks it (`isUpstreamGenerated`), unless it records who wrote it
 * @typedef {object} MessageWriter
 * @property {'model' | 'person' | 'upstream'} origin
 * @property {string | null} [persona] the persona the chat is with, recorded with what a person writes
 * @property {((sources: string[], message: Record<string, any>) => Promise<(string | null)[]>) | null} [fix] the values
 *   of varying macros a write adds, chosen once, in the message's scope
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
 * @param {string[]} a
 * @param {string[]} b
 * @returns {Map<number, number>} for each item of b matched to one of a in a longest common subsequence, that item of a
 */
function matched(a, b) {
    const table = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
    /** @type {Map<number, number>} */
    const out = new Map();
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] === b[j]) {
            out.set(j++, i++);
        } else if (table[i + 1][j] >= table[i][j + 1]) {
            i++;
        } else {
            j++;
        }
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
 * already say it: `isUpstreamGenerated`), the persona a person wrote it with
 * (`persona`) and the values of the varying macros the write added (`extra.fixed_macros`). A write that keeps the text
 * keeps them as stored; an edit that changes it makes the text the person's, and a continuation adds the model's text
 * after what it keeps. Varying macros the stored text had keep their values, matched by their order in the text.
 * @param {Record<string, any> | null} before the message as stored; none for a new one
 * @param {Record<string, any>} content
 * @param {MessageWriter | null | undefined} writer
 * @returns {Promise<Record<string, any>>}
 */
export async function authoredContent(before, content, writer) {
    if (!content || typeof content.mes !== 'string') return content;
    const origin = writer?.origin ?? 'upstream';
    const text = content.mes;
    const kept = before !== null && typeof before.mes === 'string' && before.mes === text;
    /** @type {Record<string, any>} */
    const next = { ...content, extra: extraOf(content) };
    if (kept && origin !== 'model') {
        const stored = extraOf(before);
        for (const key of ['generated', 'fixed_macros']) {
            if (key in stored) next.extra[key] = stored[key];
            else delete next.extra[key];
        }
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

    const now = templateMacrosOf({ ...next, extra: { ...next.extra, fixed_macros: before === null ? next.extra.fixed_macros : undefined } })
        .filter(macro => isVaryingMacro(macro.source));
    const had = before === null ? now : templateMacrosOf(before).filter(macro => isVaryingMacro(macro.source));
    const match = before === null ? new Map(now.map((_, i) => [i, i])) : matched(had.map(m => m.source), now.map(m => m.source));
    /** @type {(string | null)[]} */
    const values = now.map((_, i) => (match.has(i) ? had[/** @type {number} */ (match.get(i))].fixed ?? null : null));
    const added = now.flatMap((macro, i) => (match.has(i) && (before !== null || values[i] !== null) ? [] : [i]));
    if (added.length && writer?.fix) {
        const chosen = await writer.fix(added.map(i => now[i].source), next);
        added.forEach((i, k) => { values[i] = typeof chosen[k] === 'string' ? chosen[k] : null; });
    }
    /** @type {Record<string, (string | null)[]>} */
    const fixed = {};
    now.forEach((macro, i) => (fixed[macro.source] ??= []).push(values[i]));
    if (values.some(value => value !== null)) next.extra.fixed_macros = fixed;
    else delete next.extra.fixed_macros;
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
 * Who wrote a stored message's text, as the page draws its macros: the persona it was written with and its `extra`'s
 * `generated` and `fixed_macros`, those it records
 * @typedef {{ persona?: string, generated?: unknown, fixed_macros?: unknown }} StoredAuthorship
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
        ...('fixed_macros' in extra ? { fixed_macros: extra.fixed_macros } : {}),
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
