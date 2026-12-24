import { storedForm } from './chat-engine.js';
import { avatarRefString } from './avatar-refs.js';
import { TYPE } from './library-codes.js';
import { sentMacroValues } from './message-macros.js';
import { appendUnderStart } from './pending-first-message.js';
import { isGenerationDiscarded, recordGenerationPersisted, trackGenerationPersist } from './generation-stop.js';
import { extractReasoningFromData, extractReasoningSignatureFromData, finishReply, finishUnstoredReply } from './reply-reasoning.js';
import { storeReplyImages } from './reply-images.js';
import { mergeRecords, withSentMessage } from './world-info/activation-record.js';
import { tokenCountText } from '../public/scripts/token-count-text.js';
import { countMessagesLater, countedFirstMessageState } from './message-count-service.js';
import { getStringHash } from '../public/scripts/hash-utils.js';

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

/** @typedef {{store: false, finish: import('./reply-reasoning.js').ReasoningFormat, replyStream?: object}} UnstoredReplyPending */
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
    if (isUnstoredReply(pending)) return Promise.resolve(finishUnstoredReply(pending, generatedText));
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
    if (pending.isContinue) return;
    const { store, tree, session } = pending.chat;
    for (const node_id of [stored.node_id, ...(stored.alternatives ?? []).map(alternative => alternative.node_id)]) {
        const removed = await store.chats.deleteSubtree({ tree, node_id, actor: session.actor(), confirm: 'any' });
        if (!removed.ok && removed.reason !== 'unknown node') throw new Error(`cannot remove reply: ${removed.reason}`);
    }
}

/** @typedef {{node_id: string, mes: string, extra: Record<string, any>}} StoredAlternative */
/**
 * @typedef {object} ShownBelowReply the tab's line below the reply's parent; the page replaces its own from there down.
 *   `below` is null for the whole line (reply is an opening, or its parent is gone), which then also carries
 *   `countedFirstMessageState`.
 * @property {string | null} below
 * @property {Record<string, any>[]} messages
 */

/**
 * @typedef {{node_id: string, mes: string, extra: ReturnType<typeof finishReply>['extra'] & { token_count?: number, text_token_count?: number }, alternatives?: StoredAlternative[], links?: import('./chat-links.js').ChatLinks, macro_values?: import('./message-macros.js').ScopeValues[], shown?: ShownBelowReply}} StoredReply
 *   links, macro_values: for the carried messages and the sent message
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
    entry.unsaved = { pending, text: generatedText, reason, warning };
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
    const counted = await withReplyCounts(pending, stored);
    return withReplyMacros(pending, await withReplyLinks(pending, await withShownLine(pending, counted)));
}

/**
 * @param {any} pending
 * @param {StoredReply} reply
 * @returns {Promise<StoredReply>}
 */
async function withShownLine(pending, reply) {
    try {
        return { ...reply, shown: await shownBelowReply(pending, reply) };
    } catch (error) {
        console.warn('shownBelowReply failed:', error);
        return reply;
    }
}

/**
 * @param {{ chat: import('./chat-request.js').ChatContext, directories?: import('./users.js').UserDirectoryList }} pending
 * @param {StoredReply} reply
 * @returns {Promise<ShownBelowReply>}
 */
async function shownBelowReply(pending, reply) {
    const { chat } = pending;
    const { chats } = chat.store;
    const actor = chat.session.reader();
    const s = await chats.messageOf(chat.tree, reply.node_id);
    const parent = s?.parent == null ? null : (await chats.externalIds([s.parent]))[0];
    const line = await chats.lineBelow({ tree: chat.tree, below: parent, actor });
    const messages = line.messages.map(m => (m.node_id === reply.node_id ? { ...m, mes: reply.mes, extra: reply.extra } : m));
    const directories = pending.directories ?? chat.directories;
    if (line.below !== null || !directories) return { below: line.below, messages };
    const owner = chat.groupId ? { groupId: chat.groupId } : { avatar: chat.avatar };
    const opening = await countedFirstMessageState(directories, { store: chat.store, tree: chat.tree, actor, owner });
    return { ...opening, below: null, messages };
}

/**
 * @param {StoredReply} reply
 * @param {string | null | undefined} sentNodeId
 * @returns {string[]} node ids of the sent message, the shown line and the reply
 */
function carriedIds(reply, sentNodeId) {
    const ids = [...(typeof sentNodeId === 'string' ? [sentNodeId] : []), ...(reply.shown?.messages ?? []).map(m => m.node_id), reply.node_id];
    return [...new Set(ids.filter(id => typeof id === 'string'))];
}

/**
 * Adds `macro_values` for the carried messages.
 * @param {{ chat: import('./chat-request.js').ChatContext, directories?: import('./users.js').UserDirectoryList, name2?: string, sentNodeId?: string | null }} pending
 * @param {StoredReply} reply
 * @returns {Promise<StoredReply>}
 */
async function withReplyMacros(pending, reply) {
    const directories = pending.directories ?? pending.chat.directories;
    if (!directories) return reply;
    try {
        const { chat } = pending;
        const shown = new Map((reply.shown?.messages ?? []).map(m => [m.node_id, m]));
        const messages = /** @type {Record<string, any>[]} */ ((await Promise.all(carriedIds(reply, pending.sentNodeId).map(id => shown.get(id) ?? chat.store.chats.displayedMessage(chat.tree, id)))).filter(Boolean));
        const owner = { avatar: chat.avatar, groupId: chat.groupId, chat, at: reply.node_id };
        const values = await sentMacroValues(directories, owner, { messages });
        return values ? { ...reply, macro_values: values } : reply;
    } catch (error) {
        console.warn('withReplyMacros failed:', error);
        return reply;
    }
}

/**
 * @param {{ chat: import('./chat-request.js').ChatContext, directories?: import('./users.js').UserDirectoryList, sentNodeId?: string | null }} pending
 * @param {StoredReply} reply
 * @returns {Promise<StoredReply>}
 */
async function withReplyLinks(pending, reply) {
    const directories = pending.directories ?? pending.chat.directories;
    if (!directories) return reply;
    try {
        const { storedChatLinks } = await import('./chat-links.js');
        const links = await storedChatLinks(directories, pending.chat, carriedIds(reply, pending.sentNodeId));
        return links ? { ...reply, links } : reply;
    } catch (error) {
        console.warn('withReplyLinks failed:', error);
        return reply;
    }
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
 * For a stopped generation: doesn't wait for the count; uses the stored count, or `countMessagesLater` pushes it.
 * @param {{ chat: import('./chat-request.js').ChatContext, directories?: import('./users.js').UserDirectoryList }} pending
 * @param {StoredReply} reply
 * @returns {Promise<StoredReply>}
 */
async function countedLater(pending, reply) {
    const directories = pending.directories ?? pending.chat.directories;
    if (!directories) return reply;
    const counted = { node_id: reply.node_id, mes: reply.mes, extra: reply.extra };
    try {
        await countMessagesLater(directories, pending.chat.store, pending.chat, [counted]);
    } catch (error) {
        console.warn('countMessagesLater failed:', error);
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
    const own = typeof pending.sentNodeId === 'string' ? withSentMessage(record, pending.sentNodeId) : record;
    return pending.isContinue ? mergeRecords(pending.anchorContent?.extra?.activations, own) : own;
}

const REPLIED = Object.freeze({ key: 'tainted', value: true });

/** @type {import('./message-authorship.js').MessageWriter} */
const MODEL = Object.freeze({ origin: 'model' });

/**
 * Who said the reply; in a chat that is its speaker's own, the chat says it.
 * @param {{ chat: import('./chat-request.js').ChatContext, name2: string, speaker?: string | null }} pending
 */
function spokenBy({ chat, name2, speaker = null }) {
    if (speaker === null || speaker === chat.treeSpeaker?.avatar) return { name: name2 };
    return { name: name2, original_avatar: speaker, force_avatar: avatarRefString(TYPE.character, speaker) };
}

/**
 * @param {{ round?: { id: number } | null }} pending
 * @returns {{ gen_id?: number }} the round the reply belongs to, by which it is generated again as a whole
 */
const roundOf = ({ round }) => (round ? { gen_id: round.id } : {});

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

/** @returns {Promise<StoredReply|{error: string}|null>} */
async function storeReply(pending, generatedText) {
    const { chat, anchorNodeId, isSwipe, isContinue, anchorContent } = pending;
    if (!generatedText) {
        return null;
    }
    const { store, tree, treeSpeaker } = chat;
    const actor = await storingActor(chat);
    const changes = [...(Array.isArray(chat.replyChanges) ? chat.replyChanges : []), REPLIED];
    const writer = (await chat.writer?.('model')) ?? MODEL;

    const times = generationTimes(pending);
    const finished = finishReply(pending, generatedText, pending.completion);
    Object.assign(finished.extra, await generatedBy(pending), isContinue ? {} : roundOf(pending));
    const activations = activationsOf(pending);
    if (activations) /** @type {Record<string, unknown>} */ (finished.extra).activations = activations;
    await storeReplyImages(pending, /** @type {Record<string, unknown>} */ (finished.extra));
    const title = typeof pending.title === 'string' ? pending.title : '';
    const replyContent = { ...spokenBy(pending), is_user: false, mes: finished.mes, title, extra: { ...finished.extra }, send_date: Date.now(), ...times };

    if (isContinue && anchorNodeId === null && chat.pendingFirstMessage && anchorContent) {
        const mes = finished.mes;
        const extra = { ...(anchorContent.extra && typeof anchorContent.extra === 'object' ? anchorContent.extra : {}), ...finished.extra };
        const stored = await appendUnderStart(chat, { contents: [], firstMessage: { ...anchorContent, mes, title, extra, ...times }, writer });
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
            tree, treeSpeaker, edits: [{ node_id: anchorNodeId, content: storedForm({ ...anchorContent, mes, title, extra, ...times }), changes }], actor, writer,
        });
        if (edited.rejected.length) {
            console.error('continue not stored:', edited.rejected[0].reason);
            return { error: String(edited.rejected[0].reason ?? 'the continued message could not be written') };
        }
        return { node_id: anchorNodeId, mes, extra: finished.extra };
    }
    let after = anchorNodeId;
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
        ? await appendUnderStart(chat, { contents: [replyContent], changes: [changes], writer })
        : await store.chats.appendMessages({ tree, treeSpeaker, after, contents: [replyContent], changes: [changes], actor, writer });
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
    const { store, tree, treeSpeaker, session } = pending.chat;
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
        Object.assign(finished.extra, by, roundOf(pending));
        if (activations) /** @type {Record<string, unknown>} */ (finished.extra).activations = activations;
        const content = { ...spokenBy(pending), is_user: false, mes: finished.mes, title, extra: { ...finished.extra }, send_date: Date.now(), ...times };
        const added = await store.chats.appendMessages({ tree, treeSpeaker, after, contents: [content], changes: [changes], actor: { user: session.actor().user }, writer });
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
