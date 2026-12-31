import { storedForm } from './chat-engine.js';
import { appendUnderStart } from './pending-first-message.js';
import { isGenerationDiscarded, recordGenerationPersisted, trackGenerationPersist } from './generation-stop.js';
import { extractReasoningFromData, extractReasoningSignatureFromData, finishReply, finishUnstoredReply } from './reply-reasoning.js';
import { storeReplyImages } from './reply-images.js';
import { mergeRecords } from './world-info/activation-record.js';
import { tokenCountText } from './token-count-text.js';
import { countInChat } from './message-count-service.js';
import { getStringHash } from './hash-utils.js';

/**
 * @param {any} data
 * @param {'textgenerationwebui'|'openai'} api
 * @returns {string|null}
 */
export function replyTextAsPageShows(data, api) {
    function getResult() {
        if (typeof data === 'string') {
            return data;
        }
        switch (api) {
            case 'textgenerationwebui':
                return data.choices?.[0]?.text ?? data.choices?.[0]?.message?.content ?? data.content ?? data.response ?? data[0]?.content;
            case 'openai':
                return data?.content?.filter(p => p.type === 'text')?.map(p => p.text)?.join('\n\n') ?? data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? data?.text ?? data?.message?.content?.[0]?.text ?? data?.message?.tool_plan;
            default:
                return undefined;
        }
    }
    try {
        const result = getResult();
        const text = Array.isArray(result) ? result.map(x => x.text).filter(x => x).join('') : result;
        return typeof text === 'string' ? text : null;
    } catch {
        return null;
    }
}

/**
 * A non-first choice, stored as an alternative of the reply. `completion` is set for a whole answer (narrowed to this
 * choice), `reasoning` for a stream.
 * @typedef {{ text: string, completion?: {data?: any}, reasoning?: string }} ReplyAlternative
 */

/**
 * @param {any} data
 * @param {string|undefined} api the connection's `main_api`
 * @returns {ReplyAlternative[]}
 */
export function alternativesOfAnswer(data, api) {
    if (api === 'textgenerationwebui' && Array.isArray(data)) {
        return data.slice(1).map(result => ({ text: typeof result?.content === 'string' ? result.content : '', completion: { data: result } }));
    }
    if (api !== 'openai' && api !== 'textgenerationwebui') return [];
    const choices = data?.choices;
    if (!Array.isArray(choices) || choices.length < 2) return [];
    return choices.slice(1).map(choice => {
        const text = choice?.message?.content ?? choice?.text;
        return { text: typeof text === 'string' ? text : '', completion: { data: { ...data, choices: [choice] } } };
    });
}

/**
 * @param {any} data
 * @param {string} key
 * @returns {{ kind: 'unreadable-reply', key: string, message: string }}
 */
export function unreadableReplyWarning(data, key) {
    const keys = data !== null && typeof data === 'object' ? Object.keys(data) : [];
    console.warn(`reply not saved: no reply text in ${key} answer; keys: ${JSON.stringify(keys)}`);
    return {
        kind: 'unreadable-reply',
        key,
        message: 'The reply came back in a format SillyTavern can\'t read, so it wasn\'t saved.',
    };
}

/**
 * Pending state for a reply that isn't stored (impersonation, quiet or raw generation); `finish` still splits off
 * reasoning.
 * @param {import('./reply-reasoning.js').ReasoningFormat} finish
 * @returns {UnstoredReplyPending}
 */
export function unstoredReply(finish) {
    return { store: false, finish };
}

/**
 * @param {UnstoredReplyPending} pending
 * @returns {string} what the model wrote, also when it was stopped
 */
export const unstoredText = pending => (pending.finished ?? finishUnstoredReply(pending, pending.replyStream?.text ?? '')).mes;

/** @typedef {{store: false, finish: import('./reply-reasoning.js').ReasoningFormat, replyStream?: { text: string }, finished?: UnstoredReply}} UnstoredReplyPending */
/** @typedef {{mes: string, extra: Record<string, any>}} UnstoredReply */

/**
 * @param {unknown} pending
 * @returns {pending is UnstoredReplyPending}
 */
export function isUnstoredReply(pending) {
    return Boolean(pending) && /** @type {any} */ (pending).store === false;
}

/**
 * Stored replies keep generating after the page leaves.
 * @param {unknown} pending
 * @returns {boolean}
 */
export function isStoredReply(pending) {
    return Boolean(pending) && !isUnstoredReply(pending);
}

/**
 * @param {object} pending
 * @param {import('./chat-request.js').ChatContext} pending.chat
 * @param {string | null} pending.anchorNodeId
 * @param {string} pending.name2
 * @param {boolean} pending.isSwipe
 * @param {boolean} pending.isContinue
 * @param {object|null} pending.anchorContent
 * @param {import('./generation-stop.js').StopEntry} [pending.generationStop]
 * @param {string} generatedText
 * @param {{data?: any, alternatives?: ReplyAlternative[]}} [completion] `data` for a whole answer (alternatives are
 *   read from it), `alternatives` for a stream
 * @returns {Promise<StoredReply|UnstoredReply|null>}
 */
export function persistAssistantReply(pending, generatedText, completion = {}) {
    if (isUnstoredReply(pending)) {
        pending.finished = finishUnstoredReply(pending, generatedText);
        return Promise.resolve(pending.finished);
    }
    return trackGenerationPersist(pending?.generationStop, () => persistUnlessDiscarded(pending, generatedText, completion));
}

/**
 * No-op if the generation is discarded; a reply stored before the discard landed is removed again.
 * @param {any} pending
 * @param {string} generatedText
 * @param {{data?: any}} completion
 * @returns {Promise<StoredReply|null>}
 */
async function persistUnlessDiscarded(pending, generatedText, completion) {
    const entry = pending?.generationStop;
    if (isGenerationDiscarded(entry)) return null;
    if (pending) pending.completion = completion;
    /** @type {StoredReply|{error: string}|null} */
    let result;
    try {
        result = await persistReply(pending, generatedText);
    } catch (error) {
        console.error('persistReply failed:', error);
        result = { error: String(error?.message ?? error) };
    }
    if (result && 'error' in result) {
        if (!isGenerationDiscarded(entry)) recordReplyNotSaved(pending, generatedText, result.error);
        return null;
    }
    if (!result) return null;
    const stored = result;
    const remove = storedReplyRemover(pending, stored);
    if (isGenerationDiscarded(entry)) {
        await remove();
        return null;
    }
    recordGenerationPersisted(entry, stored, remove);
    return stored;
}

/**
 * @param {any} pending
 * @param {StoredReply} stored
 * @returns {() => Promise<void>} removes `stored`; called when the generation is discarded
 */
export function storedReplyRemover(pending, stored) {
    return () => removeStoredReply(pending, stored);
}

/**
 * Deletes the reply's subtree and its alternatives'. No-op for a continuation, which edited an existing message.
 * @param {any} pending
 * @param {StoredReply} stored
 */
async function removeStoredReply(pending, stored) {
    // What was said under a kept reply stays, and so does the reply.
    if (pending.isContinue || pending.keeping) return;
    const { store, tree, session } = pending.chat;
    for (const node_id of [stored.node_id, ...(stored.alternatives ?? []).map(alternative => alternative.node_id)]) {
        const removed = await store.chats.deleteSubtree({ tree, node_id, actor: session.actor() });
        if (!removed.ok && removed.reason !== 'unknown message' && removed.reason !== 'unknown node') throw new Error(`cannot remove reply: ${removed.reason}`);
    }
}

/** @typedef {{node_id: string, mes: string, extra: Record<string, any>}} StoredAlternative */
/**
 * @typedef {{node_id: string, mes: string, extra: ReturnType<typeof finishReply>['extra'] & { token_count?: number, text_token_count?: number }, alternatives?: StoredAlternative[]}} StoredReply
 */

/**
 * @typedef {StoredReply | UnstoredReply} ReplyAnswer same shape on every path: a whole answer's `reply`, a stream's
 *   `reply` frame (`encodeReplyFrame`), and the stop and retry-store responses
 */

/**
 * @typedef {object} Generated a whole answer's output, in the shape a stream's content, reasoning and logprobs frames
 *   carry
 * @property {string} text
 * @property {string} reasoning API-provided reasoning (not a block in the text); empty unless `pending.finish.mainApi`
 *   is set
 * @property {string | null} signature
 * @property {(import('./reply-logprobs.js').TokenLogprobs | null)[] | null} logprobs per-token candidates
 */

/**
 * @param {any} pending
 * @param {string} text
 * @param {any} data whole answer
 * @param {{ logprobs?: Generated['logprobs'] }} [o]
 * @returns {Generated}
 */
export function generatedOf(pending, text, data, { logprobs = null } = {}) {
    const settings = pending?.finish;
    const read = typeof settings?.mainApi === 'string';
    return {
        text,
        reasoning: read ? extractReasoningFromData(data, settings) : '',
        signature: read ? extractReasoningSignatureFromData(data, settings) : null,
        logprobs,
    };
}

/**
 * Stores the reply via `persistAssistantReply` and sets `body.reply` (if any) and `body.generated`.
 * @param {object} body response sent to the page
 * @param {any} pending
 * @param {string} text
 * @param {{ data?: any, alternatives?: ReplyAlternative[] }} completion see `persistAssistantReply`
 * @param {{ data?: any, logprobs?: Generated['logprobs'] }} [read] data: reasoning source, default `completion.data`
 */
export async function answerReply(body, pending, text, completion, { data = completion.data, logprobs = null } = {}) {
    const persisted = await persistAssistantReply(pending, text, completion);
    if (!body || typeof body !== 'object') return;
    const answer = /** @type {Record<string, unknown>} */ (body);
    if (persisted) answer.reply = persisted;
    answer.generated = generatedOf(pending, text, data, { logprobs });
}

/**
 * @param {object} pending
 * @param {string} generatedText
 * @returns {Promise<StoredReply|{error: string}|null>}
 */
export async function retryPersistReply(pending, generatedText) {
    try {
        return await persistReply(pending, generatedText);
    } catch (error) {
        return { error: String(error?.message ?? error) };
    }
}

/**
 * Tries again to store a reply that couldn't be stored.
 * @param {import('./generation-stop.js').StopEntry} entry
 * @returns {Promise<void>} `entry.unsaved` is null then if it was stored, or discarded meanwhile
 */
export function storeUnsaved(entry) {
    const { unsaved } = entry;
    if (!unsaved) return Promise.resolve();
    unsaved.storing ??= (async () => {
        const result = await trackGenerationPersist(entry, () => retryPersistReply(unsaved.pending, unsaved.text));
        unsaved.storing = null;
        if (!result || 'error' in result) {
            unsaved.reason = result?.error ?? 'nothing to store';
            return;
        }
        const remove = storedReplyRemover(unsaved.pending, result);
        if (entry.discarded) return remove();
        recordGenerationPersisted(entry, result, remove);
        entry.unsaved = null;
    })();
    return unsaved.storing;
}

/**
 * @param {string} generationId
 * @param {string} reason
 * @param {import('./chat-engine.js').StateOp[]} [replyChanges]
 * @returns {{ kind: 'reply-not-saved', key: string, generation_id: string, reason: string, message: string, changes?: string[] }}
 */
export function replyNotSavedWarning(generationId, reason, replyChanges = []) {
    const changes = replyChanges.filter(op => typeof op?.key === 'string').map(op => op.key);
    const unsaved = changes.length ? ` The changes made while producing it weren't saved either: ${changes.join(', ')}.` : '';
    return {
        kind: 'reply-not-saved',
        key: generationId,
        generation_id: generationId,
        reason,
        message: `This reply wasn't saved (${reason}). It's shown, but it will be gone after a reload unless saving it again works.${unsaved}`,
        ...(changes.length ? { changes } : {}),
    };
}

/**
 * @param {object} pending
 * @param {string} generatedText
 * @param {string} reason
 */
function recordReplyNotSaved(pending, generatedText, reason) {
    const entry = pending.generationStop;
    if (!entry) {
        console.error(`reply not saved, no generationStop to retry from: ${reason}`);
        return;
    }
    const warning = replyNotSavedWarning(entry.id, reason, pending.chat?.replyChanges);
    entry.unsaved = { pending, text: generatedText, reason, warning, storing: null };
    // Whole, also where the model's answer didn't come in pieces.
    const { mes, extra } = finishReply(pending, generatedText, pending.completion);
    pending.round?.wrote(() => ({ mes, extra }));
    if (Array.isArray(pending.warnings)) {
        pending.warnings.push(warning);
    }
}

/**
 * @param {object|null|undefined} pending
 * @returns {object|null}
 */
export function takeReplyNotSaved(pending) {
    return pending?.generationStop?.unsaved?.warning ?? null;
}

/**
 * @param {object|null|undefined} pending
 * @returns {object|null}
 */
export function takeItemizationNotSaved(pending) {
    return pending?.itemizationNotSaved ?? null;
}

/**
 * @param {object} pending
 * @returns {{gen_started?: string, gen_finished: string}}
 */
function generationTimes(pending) {
    pending.genFinished ??= new Date().toISOString();
    const startedAt = pending.generationStop?.startedAt;
    return Number.isFinite(startedAt)
        ? { gen_started: new Date(startedAt).toISOString(), gen_finished: pending.genFinished }
        : { gen_finished: pending.genFinished };
}

/**
 * @returns {Promise<StoredReply|{error: string}|null>}
 */
async function persistReply(pending, generatedText) {
    const result = await storeReply(pending, generatedText);
    if (result && !('error' in result) && pending.itemization) {
        try {
            await pending.chat.store.chats.recordItemization({ node_id: result.node_id, entry: await pending.itemization });
        } catch (error) {
            console.error('recordItemization failed:', error);
            pending.itemizationNotSaved = itemizationNotSavedWarning(result.node_id);
            if (Array.isArray(pending.warnings)) pending.warnings.push(pending.itemizationNotSaved);
        }
    }
    if (!result || 'error' in result) return result;
    const replyMessage = await pending.chat.store.chats.displayedMessage(pending.chat.tree, result.node_id);
    const stored = replyMessage ? { ...result, mes: replyMessage.mes, extra: replyMessage.extra ?? {} } : result;
    return withReplyCounts(pending, stored);
}

/**
 * @param {{ countText?: (text: string) => Promise<number>, generationStop?: import('./generation-stop.js').StopEntry }} pending
 * @param {StoredReply} reply
 * @returns {Promise<StoredReply>}
 */
async function withReplyCounts(pending, reply) {
    if (typeof pending.countText !== 'function') return reply;
    const entry = pending.generationStop;
    if (entry?.stopped) return countedLater(pending, reply);
    /** @type {() => void} */
    let stopped = () => {};
    const cancelled = new Promise(resolve => { stopped = () => resolve(null); });
    entry?.aborts.push(stopped);
    try {
        const counted = tokenCountText(reply.extra, reply.mes);
        const counts = await Promise.race([Promise.all([pending.countText(counted), pending.countText(reply.mes)]), cancelled]);
        if (!counts) return countedLater(pending, reply);
        const [tokenCount, textTokenCount] = counts;
        return { ...reply, extra: { ...reply.extra, token_count: tokenCount, token_count_hash: getStringHash(counted), text_token_count: textTokenCount } };
    } catch (error) {
        console.warn('withReplyCounts failed:', error);
        return reply;
    } finally {
        const index = entry?.aborts.indexOf(stopped) ?? -1;
        if (index >= 0) entry.aborts.splice(index, 1);
    }
}

/**
 * For a stopped generation: doesn't wait for the count; uses the stored one, or it is pushed once known.
 * @param {{ chat: import('./chat-request.js').ChatContext }} pending
 * @param {StoredReply} reply
 * @returns {Promise<StoredReply>}
 */
async function countedLater({ chat }, reply) {
    const counted = { node_id: reply.node_id, mes: reply.mes, extra: reply.extra };
    try {
        await countInChat(chat, { messages: [counted] });
    } catch (error) {
        console.warn('countedLater failed:', error);
        return reply;
    }
    return { ...reply, extra: counted.extra };
}

/**
 * @param {string} nodeId
 */
export function itemizationNotSavedWarning(nodeId) {
    return {
        kind: 'itemization-not-saved',
        key: nodeId,
        message: 'The reply was saved, but its prompt breakdown (the Prompt view) wasn\'t.',
    };
}

/**
 * @param {object} pending
 * @returns {Promise<{api?: string, model?: string}>}
 */
async function generatedBy(pending) {
    const finish = pending.finish;
    if (!finish) return {};
    let model = '';
    try {
        model = (await finish.model) ?? '';
    } catch (error) {
        console.warn('cannot resolve reply model:', error);
    }
    return { api: finish.api, model: typeof model === 'string' ? model : String(model) };
}

/**
 * @param {object} pending
 * @returns {import('./world-info/activation-record.js').ActivationRecord | null}
 */
function activationsOf(pending) {
    const record = pending.activations;
    if (!record) return null;
    return pending.isContinue ? mergeRecords(pending.anchorContent?.extra?.activations, record) : record;
}

/**
 * @param {{ name2: string, speaker?: bigint | null }} pending
 */
const spokenBy = ({ name2, speaker = null }) => ({ name: name2, speaker: speaker === null ? 'nobody' : String(speaker) });

/**
 * What a reply changes from there on.
 * @param {{ chat: import('./chat-request.js').ChatContext, effectChanges?: import('./chat-engine.js').StateOp[] }} pending
 * @returns {import('./chat-engine.js').StateOp[]}
 */
const changesOf = ({ chat, effectChanges = [] }) => [...effectChanges, ...chat.replyChanges ?? []];

/**
 * @param {{ round?: { id: number } | null }} pending
 * @returns {{ gen_id?: number }} the round the reply belongs to, by which it is generated again as a whole
 */
const roundOf = ({ round }) => (round ? { gen_id: round.id } : {});

/**
 * @param {any} pending
 * @param {number} choice
 * @returns {string | null} why the model's reply isn't whole, `ModelAnswer.cutOff`; null too where the user stopped it
 */
const cutOffOf = ({ round, generationStop }, choice) => (generationStop?.stopped ? null : round?.answer?.cutOff(choice) ?? null);

/**
 * How long the reply took and its tokens, as the service counted them. A continuation has undefined for what isn't known,
 * so that it loses what the reply it adds to had; the store takes no undefined in a new message.
 * @param {any} pending
 * @returns {{ reply_timing?: object, token_usage?: import('./model-answer.js').Usage }}
 */
function measuredOf(pending) {
    const { round, generationStop, isContinue } = pending;
    // Taken once: storing may be tried again later.
    if (pending.measured === undefined) {
        const isTimed = round?.answer?.isAsked && Number.isFinite(generationStop?.startedAt);
        const timing = isTimed ? round.answer.timing(generationStop.startedAt) : null;
        const usage = isTimed ? round.answer.usage : null;
        pending.measured = {
            ...(timing || isContinue ? { reply_timing: timing ?? undefined } : {}),
            ...(usage || isContinue ? { token_usage: usage ?? undefined } : {}),
        };
    }
    return pending.measured;
}

/**
 * Who stores the reply, whose tab goes to it, unless the tab has gone to another chat since.
 * @param {import('./chat-request.js').ChatContext} chat
 * @returns {Promise<import('./chat-engine.js').Actor>}
 */
async function storingActor({ store, tree, session }) {
    const actor = session.actor();
    const at = actor.session ? await store.chats.pointer(actor.session) : null;
    return at === null || at.tree === tree ? actor : { user: actor.user, session: null };
}

/**
 * Stores what is written of a reply so far, so that a message can go under it. The rest is added when the reply ends.
 * @param {any} pending
 * @returns {Promise<string | null>} the message it is stored as; null if it couldn't be stored
 */
export function keepReply(pending) {
    // What is continued is a message already.
    if (pending.isContinue && pending.anchorNodeId !== null) return Promise.resolve(pending.anchorNodeId);
    return trackGenerationPersist(pending.generationStop, async () => {
        if (isGenerationDiscarded(pending.generationStop)) return null;
        try {
            const stored = await (pending.storing ?? (pending.keeping ??= storeNewReply(pending, pending.replyStream?.text ?? '', { isWhole: false })));
            return stored && 'node_id' in stored ? stored.node_id : null;
        } catch (error) {
            console.error('keepReply failed:', error);
            return null;
        }
    });
}

/**
 * Stores what came after `keepReply`, if the generation ended without storing its reply.
 * @param {any} pending
 */
export async function finishKeptReply(pending) {
    const entry = pending?.generationStop;
    if (!pending?.keeping || entry?.persisted || entry?.unsaved || entry?.discarded) return;
    await persistAssistantReply(pending, pending.replyStream?.text ?? '', { alternatives: [] });
}

/**
 * @param {any} pending
 * @param {string} generatedText
 * @returns {Promise<StoredReply|{error: string}|null>}
 */
function storeReply(pending, generatedText) {
    if (!generatedText) return Promise.resolve(null);
    const storing = (async () => {
        const kept = await pending.keeping?.catch(() => null);
        return kept && 'node_id' in kept ? storeRestOf(pending, generatedText, kept.node_id) : storeNewReply(pending, generatedText);
    })();
    // For whoever wants to keep it from now on.
    pending.storing = storing;
    return storing;
}

/**
 * @param {any} pending
 * @param {string} generatedText
 * @param {string} nodeId what `keepReply` stored
 * @returns {Promise<StoredReply|{error: string}|null>}
 */
async function storeRestOf(pending, generatedText, nodeId) {
    const { chat } = pending;
    const { store, tree } = chat;
    const stored = await store.chats.messageOf(tree, nodeId);
    if (!stored) return { error: 'the reply was deleted while it was written' };
    const [now] = await store.chats.decoded([stored]);
    const writer = await chat.writer('model');
    const { mes, extra, times, title } = await finishedReply(pending, generatedText);
    // Its time stays, as what was said under it came after that.
    const content = storedForm({ ...now, mes, title, extra: { ...now.extra, ...extra }, ...times });
    // Its changes were stored with it. One that ends as another version is that version then.
    const edited = await store.chats.editMessages({ tree, edits: [{ node_id: nodeId, content, finished: true }], actor: await storingActor(chat), writer });
    if (edited.rejected.length) {
        console.error('rest of a kept reply not stored:', edited.rejected[0].reason);
        return { error: String(edited.rejected[0].reason ?? 'the rest of the reply could not be written') };
    }
    const same = /** @type {{ node_id?: string } | undefined} */ (edited.sameTextSwipes[0]?.same);
    const id = same?.node_id ?? nodeId;
    const alternatives = pending.isContinue ? [] : await storeAlternatives(pending, id, { title, times, changes: changesOf(pending), writer });
    return { node_id: id, mes, extra, ...(alternatives.length ? { alternatives } : {}) };
}

/**
 * @param {any} pending
 * @param {string} generatedText
 * @param {{ isWhole?: boolean }} [o] false while the model is still writing
 */
async function finishedReply(pending, generatedText, { isWhole = true } = {}) {
    const times = generationTimes(isWhole ? pending : { generationStop: pending.generationStop });
    const { mes, extra } = finishReply(pending, generatedText, pending.completion);
    Object.assign(extra, await generatedBy(pending), pending.isContinue ? {} : roundOf(pending));
    const activations = activationsOf(pending);
    if (activations) /** @type {Record<string, unknown>} */ (extra).activations = activations;
    // Undefined too, so that one that goes on loses what it was cut off by before.
    if (isWhole && (pending.isContinue || cutOffOf(pending, 0))) /** @type {Record<string, unknown>} */ (extra).cut_off = cutOffOf(pending, 0) ?? undefined;
    if (isWhole) Object.assign(extra, measuredOf(pending));
    if (isWhole) await storeReplyImages(pending, /** @type {Record<string, unknown>} */ (extra));
    return { mes, extra, times, title: typeof pending.title === 'string' ? pending.title : '' };
}

/**
 * @param {any} pending
 * @param {string} generatedText
 * @param {{ isWhole?: boolean }} [o] as for `finishedReply`
 * @returns {Promise<StoredReply|{error: string}|null>}
 */
async function storeNewReply(pending, generatedText, o) {
    const { chat, anchorNodeId, isSwipe, isContinue, anchorContent } = pending;
    const { store, tree } = chat;
    const actor = await storingActor(chat);
    const changes = changesOf(pending);
    const writer = await chat.writer('model');

    const { times, title, ...finished } = await finishedReply(pending, generatedText, o);
    const replyContent = { ...spokenBy(pending), is_user: false, mes: finished.mes, title, extra: { ...finished.extra }, send_date: Date.now(), ...times };

    if (isContinue && anchorNodeId === null && chat.pendingFirstMessage && anchorContent) {
        const mes = finished.mes;
        const extra = { ...(anchorContent.extra && typeof anchorContent.extra === 'object' ? anchorContent.extra : {}), ...finished.extra };
        const stored = await appendUnderStart(chat, { contents: [], firstMessage: storedForm({ ...anchorContent, mes, title, extra, ...times }), firstChanges: changes, writer });
        if (!stored.ok) return { error: String(stored.reason ?? 'the continued message could not be written') };
        return { node_id: /** @type {string} */ (chat.openedAt), mes, extra: finished.extra };
    }
    if (isContinue) {
        if (!anchorContent || typeof anchorNodeId !== 'string') {
            console.error('continue not stored: no anchor content');
            return { error: 'the message being continued could not be read' };
        }

        const mes = finished.mes;
        const extra = { ...(anchorContent.extra && typeof anchorContent.extra === 'object' ? anchorContent.extra : {}), ...finished.extra };
        const edited = await store.chats.editMessages({
            tree, edits: [{ node_id: anchorNodeId, content: storedForm({ ...anchorContent, mes, title, extra, ...times }), changes }], actor, writer,
        });
        if (edited.rejected.length) {
            console.error('continue not stored:', edited.rejected[0].reason);
            return { error: String(edited.rejected[0].reason ?? 'the continued message could not be written') };
        }
        return { node_id: anchorNodeId, mes, extra: finished.extra };
    }
    let after = anchorNodeId;
    const passesOver = isSwipe ? [anchorNodeId, pending.round?.regenerated() ?? null].filter(id => id !== null) : [];
    if (isSwipe && anchorNodeId === null && chat.pendingFirstMessage) chat.pendingFirstMessage = null;
    else if (isSwipe) {
        const replaced = typeof anchorNodeId === 'string' ? await store.chats.messageOf(tree, anchorNodeId) : null;
        if (!replaced) {
            console.error('swipe not stored: replaced message not in chat');
            return { error: 'the new swipe could not be written' };
        }
        after = replaced.parent === null ? null : (await store.chats.externalIds([replaced.parent]))[0];
    }
    const appended = after === null
        ? await appendUnderStart(chat, { contents: [replyContent], changes: [changes], writer, passesOver })
        : await store.chats.appendMessages({ tree, after, contents: [replyContent], changes: [changes], actor, writer, passesOver });
    if (!appended.ok || !appended.node_ids.length) {
        console.error('reply not stored:', appended.reason);
        return { error: String(appended.reason ?? (isSwipe ? 'the new swipe could not be written' : 'the reply could not be written')) };
    }
    const nodeId = appended.node_ids[appended.node_ids.length - 1];
    const alternatives = await storeAlternatives(pending, nodeId, { title, times, changes, writer });
    return { node_id: nodeId, mes: finished.mes, extra: finished.extra, ...(alternatives.length ? { alternatives } : {}) };
}

/**
 * Stores the other choices as siblings of the reply; the reply stays shown. Failures are skipped and counted in an
 * `alternatives-not-saved` warning.
 * @param {any} pending
 * @param {string} nodeId reply
 * @param {{ title: string, times: object, changes: import('./chat-engine.js').StateOp[], writer: import('./message-authorship.js').MessageWriter }} stored same as the reply's
 * @returns {Promise<StoredAlternative[]>}
 */
async function storeAlternatives(pending, nodeId, { title, times, changes, writer }) {
    const given = pending.completion?.alternatives ?? alternativesOfAnswer(pending.completion?.data, pending.finish?.mainApi);
    const alternatives = given.filter(alternative => alternative.text);
    if (!alternatives.length) return [];
    const { store, tree, session } = pending.chat;
    const reply = await store.chats.messageOf(tree, nodeId);
    const after = reply?.parent == null ? null : (await store.chats.externalIds([reply.parent]))[0];
    const by = await generatedBy(pending);
    const activations = activationsOf(pending);
    /** @type {StoredAlternative[]} */
    const stored = [];
    const taken = new Set([nodeId]);
    let failed = 0;
    for (const alternative of alternatives) {
        const replyStream = typeof alternative.reasoning === 'string'
            ? { reasoning: alternative.reasoning, reasoningEndedAt: null, signature: null, parseOff: false, suffixFrom: 0 }
            : null;
        const finished = finishReply({ ...pending, isContinue: false, replyStream }, alternative.text, alternative.completion ?? {});
        const cutOff = cutOffOf(pending, given.indexOf(alternative) + 1);
        Object.assign(finished.extra, by, roundOf(pending), cutOff === null ? {} : { cut_off: cutOff });
        if (activations) /** @type {Record<string, unknown>} */ (finished.extra).activations = activations;
        const content = { ...spokenBy(pending), is_user: false, mes: finished.mes, title, extra: { ...finished.extra }, send_date: Date.now(), ...times };
        const added = await store.chats.appendMessages({ tree, after, contents: [content], changes: [changes], actor: { user: session.actor().user }, writer });
        if (!added.ok || !added.node_ids.length) {
            console.error('reply alternative not stored:', added.reason);
            failed++;
            continue;
        }
        const id = added.node_ids[0];
        if (taken.has(id)) continue;
        taken.add(id);
        stored.push({ node_id: id, mes: finished.mes, extra: finished.extra });
    }
    if (failed && Array.isArray(pending.warnings)) pending.warnings.push(alternativesNotSavedWarning(nodeId, failed));
    return stored;
}

/**
 * @param {string} nodeId
 * @param {number} count
 */
export function alternativesNotSavedWarning(nodeId, count) {
    return {
        kind: 'alternatives-not-saved',
        key: nodeId,
        message: `The reply was saved, but ${count} of the other replies generated with it ${count === 1 ? 'wasn\'t' : 'weren\'t'}.`,
    };
}
