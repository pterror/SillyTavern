import express from 'express';

import { decodeWithLocalTokenizer, getLocalEncodeChunks } from './tokenizers.js';
import {
    resolveTokenizer, createTokenizerOutcome, encodeWithTokenizer,
    estimateTokenCount, describeTokenizer, tokenizerResponseWarnings, isExplicitTokenizer, tokenizerIdentity,
} from '../tokenizer-resolve.js';
import { localResolution } from '../tokenizer-map-resolution.js';
import { readTokenizerState } from '../connection-state-header.js';
import { createLlamaCppPropsCheck } from '../llamacpp-props.js';
import { createStoredCounter, writeBack } from '../token-count-store.js';
import { countTextsWith, countWithConnection } from '../connection-counts.js';
import { textCountKey } from '../../public/scripts/text-count-key.js';
import { chatContext } from '../chat-request.js';
import { firstMessageState } from '../first-message-state.js';
import { shownFirstMessages } from '../message-counts.js';
import { settingsContextOf } from '../settings-reads.js';

export const router = express.Router();

/**
 * @param {import('../tokenizer-resolve.js').ResolvedTokenizer} resolved
 * @returns {import('../tokenizer-resolve.js').ResolvedTokenizer|null}
 */
function getDecodingResolution(resolved) {
    if (resolved.kind === 'local') {
        return resolved;
    }
    if (resolved.kind === 'remote' && resolved.localCopy) {
        return localResolution(resolved.localCopy, null);
    }
    return null;
}

/**
 * @param {import('../tokenizer-resolve.js').ResolvedTokenizer} resolved
 * @param {string} text
 * @param {number} limit
 * @param {'start'|'end'} direction
 * @param {import('../tokenizer-resolve.js').EncodeWithTokenizerTypeOptions} options
 * @returns {Promise<string>}
 */
async function trimToTokenLimit(resolved, text, limit, direction, options) {
    const decoding = getDecodingResolution(resolved);
    const ids = await encodeWithTokenizer(decoding ?? resolved, text, options);
    const count = ids?.length ?? estimateTokenCount(text);
    if (count <= limit) {
        return text;
    }

    if (decoding && ids !== null) {
        const slice = direction === 'start' ? ids.slice(0, limit) : ids.slice(-limit);
        try {
            return (await decodeWithLocalTokenizer(decoding, slice, options)).text;
        } catch (error) {
            console.warn('Decoding failed while trimming to a token limit, returning the text unchanged', error);
            options.outcome.failed = true;
            return text;
        }
    }

    console.warn('No token ids to slice while trimming to a token limit, falling back to estimation');
    const trimIndex = Math.floor(text.length * (limit / count));
    return direction === 'start' ? text.substring(trimIndex) : text.substring(0, text.length - trimIndex);
}

/**
 * @param {import('../tokenizer-resolve.js').TokenizerState & { explicitTokenizer?: any }} state
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {{ settingsContext: import('../settings-reads.js').SettingsContext, recount?: boolean }} options
 *   settingsContext: what settings the tokenizer reads (a custom endpoint's headers) resolve in
 */
export async function openTokenizer(state, directories, { settingsContext, recount = false }) {
    const llamaCppProps = createLlamaCppPropsCheck({ reuse: true });
    const resolved = await resolveTokenizer(state, { directories, settingsContext, llamaCppProps });
    const outcome = createTokenizerOutcome();
    /** @type {import('../tokenizer-resolve.js').EncodeWithTokenizerTypeOptions} */
    const options = {
        request: /** @type {any} */ ({ body: { api_type: state.type, secret_id: state.secretId }, user: { directories } }),
        textgenBaseUrl: state.url,
        textgenModel: state.model,
        textgenApiType: state.type,
        koboldBaseUrl: state.url,
        directories,
        outcome,
    };
    const tokenizerConnection = { textgenApiType: state.type, llamaCppProps: llamaCppProps.props };
    /** @type {Promise<string|null> | null} */
    let identity = null;
    /** @type {import('../token-count-store.js').StoredCounter | null} */
    let counter = null;
    return {
        resolved,
        options,
        outcome,
        identity: () => (identity ??= tokenizerIdentity(resolved, tokenizerConnection)),
        storedCounter: async () => {
            if (!counter) {
                identity ??= tokenizerIdentity(resolved, tokenizerConnection);
                counter = createStoredCounter({ resolved, identity: await identity, directories, encodeOptions: options, tokenizerConnection, recount });
            }
            return counter;
        },
        writeTokenCounts: async () => {
            if (counter) await writeBack(directories, counter.pending);
        },
    };
}

/**
 * @template T
 * @param {(body: any, state: import('../tokenizer-resolve.js').TokenizerState) => T|null} parse
 * @param {(input: T, resolved: import('../tokenizer-resolve.js').ResolvedTokenizer, options: import('../tokenizer-resolve.js').EncodeWithTokenizerTypeOptions, storedCounter: () => Promise<import('../token-count-store.js').StoredCounter>, requested: { request: import('express').Request, state: import('../tokenizer-resolve.js').TokenizerState, opened: Awaited<ReturnType<typeof openTokenizer>> }) => Promise<object>} handle
 * @returns {(request: import('express').Request, response: import('express').Response) => Promise<any>}
 */
function currentTokenizerRoute(parse, handle) {
    return async function (request, response) {
        const state = readTokenizerState(request.body?.state);
        const input = state && parse(request.body, state);
        const explicitTokenizer = request.body?.explicitTokenizer;
        if (!input || (explicitTokenizer !== undefined && !isExplicitTokenizer(explicitTokenizer))) {
            return response.sendStatus(400);
        }
        try {
            const opened = await openTokenizer({ ...state, explicitTokenizer }, request.user?.directories, { settingsContext: request.user ? await settingsContextOf(request.user.directories, { request }) : {}, recount: request.body?.recount === true });
            const { resolved, options, outcome, storedCounter, writeTokenCounts } = opened;
            const result = await handle(input, resolved, options, storedCounter, { request, state, opened });
            const warnings = tokenizerResponseWarnings(state, resolved, outcome);
            response.send({
                ...result,
                tokenizer: describeTokenizer(state, resolved, outcome),
                ...(warnings.length > 0 ? { warnings } : {}),
            });
            writeTokenCounts().catch(error => console.error('Failed to store token counts:', error));
            return;
        } catch (error) {
            console.error(error);
            return response.sendStatus(500);
        }
    };
}

/**
 * @param {any} body
 * @returns {string[]|null}
 */
function readTexts(body) {
    return Array.isArray(body.texts) ? body.texts.map(text => String(text ?? '')) : null;
}

router.post('/current/count', currentTokenizerRoute(
    (body, state) => {
        if (Array.isArray(body.messages)) {
            return state.api === 'openai' ? { messages: body.messages } : null;
        }
        if (Array.isArray(body.messages_each)) {
            return state.api === 'openai' ? { messagesEach: body.messages_each } : null;
        }
        const texts = readTexts(body);
        const padding = Number(body.padding ?? 0);
        return texts && { texts, padding: Number.isFinite(padding) ? padding : 0, promptStart: body.promptStart === true };
    },
    async (input, _resolved, _options, storedCounter) => {
        const counter = await storedCounter();
        if ('messages' in input) {
            return { count: await counter.countChatMessage(input.messages) };
        }
        if ('messagesEach' in input) {
            return { counts: await Promise.all(input.messagesEach.map(message => counter.countChatMessage([message]))) };
        }
        const count = input.promptStart ? counter.countPromptText : counter.countText;
        const counts = await Promise.all(input.texts.map(async text => text.length > 0
            ? await count(text) + input.padding
            : 0));
        return { counts };
    },
));

router.post('/count', async function (request, response) {
    const texts = readTexts(request.body ?? {});
    if (!texts) return response.sendStatus(400);
    try {
        const counted = await countWithConnection(request.user.directories, {}, texts);
        return counted ? response.send(counted) : response.status(400).send({ error: 'No connection is chosen to count with.' });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/current/encode', currentTokenizerRoute(
    (body) => {
        const texts = readTexts(body);
        return texts && { texts };
    },
    async ({ texts }, resolved, options, storedCounter) => {
        const counter = await storedCounter();
        if (resolved.kind === 'remote') {
            const encoded = await Promise.all(texts.map(text => counter.encodeTextWithChunks(text)));
            const ids = encoded.map(result => result.ids);
            return encoded.some(result => result.chunks !== undefined) ? { ids, chunks: encoded.map(result => result.chunks ?? null) } : { ids };
        }
        const ids = await Promise.all(texts.map(text => counter.encodeText(text)));
        if (resolved.kind !== 'local') {
            return { ids };
        }
        const chunks = await Promise.all(ids.map((tokenIds, i) => tokenIds === null
            ? null
            : getLocalEncodeChunks(resolved, texts[i], tokenIds, options).catch(() => null)));
        return { ids, chunks };
    },
));

router.post('/current/decode', currentTokenizerRoute(
    (body) => Array.isArray(body.ids) && body.ids.every(id => Number.isInteger(id)) ? { ids: body.ids } : null,
    async ({ ids }, resolved, options) => {
        const decoding = getDecodingResolution(resolved);
        if (!decoding) {
            return { text: '', chunks: [] };
        }
        try {
            return await decodeWithLocalTokenizer(decoding, ids, options);
        } catch (error) {
            console.warn(`Tokenizer ${decoding.name} failed to decode:`, error.message);
            options.outcome.failed = true;
            return { text: '', chunks: [] };
        }
    },
));

router.post('/current/trim', currentTokenizerRoute(
    (body) => ({
        text: String(body.text ?? ''),
        limit: Number(body.limit),
        direction: /** @type {'start'|'end'} */ (body.direction === 'start' ? 'start' : 'end'),
    }),
    async ({ text, limit, direction }, resolved, options) => {
        if (!text) {
            return { text: '' };
        }
        if (isNaN(limit)) {
            return { text };
        }
        if (limit <= 0) {
            return { text: '' };
        }
        return { text: await trimToTokenLimit(resolved, text, limit, direction, options) };
    },
));

/**
 * @param {import('express').Request} request
 * @param {{ avatar_url?: unknown, group_id?: unknown }} shown
 * @param {import('../message-count-service.js').Counting} counting
 * @returns {Promise<Record<string, import('../message-count-service.js').CountRecord>|null>}
 */
async function displayedChatCounts(request, displayedChat, counting) {
    const chat = await chatContext(request, { avatar: displayedChat.avatar_url, group: displayedChat.group_id });
    if (!chat) return null;
    const reader = chat.session.reader();
    const at = await chat.store.chats.landingOf(chat.tree, reader);
    const loaded = at === null ? null : await chat.store.chats.load({ tree: chat.tree, at, session: reader.session });
    const chatFirstMessageState = await firstMessageState({ store: chat.store, tree: chat.tree, actor: reader });
    const { countForPage } = await import('../message-count-service.js');
    return countForPage(chat.store, counting, { messages: loaded?.messages ?? [], swipes: shownFirstMessages(chatFirstMessageState), avatar: chat.avatar });
}

// The tokenizer the settings choose. When it counts otherwise than with `counts_key`, what the page shows is counted again
// with it: the displayed chat's messages, the displayed card's texts, and each of `shown_texts`, as `text_counts`.
router.post('/current/tokenizer', currentTokenizerRoute(
    body => ({
        displayedChat: body.displayed_chat && typeof body.displayed_chat === 'object' ? body.displayed_chat : null,
        displayedCard: typeof body.displayed_card === 'string' && body.displayed_card ? body.displayed_card : null,
        shownTexts: Array.isArray(body.shown_texts) ? [...new Set(body.shown_texts.filter(text => typeof text === 'string' && text !== ''))] : [],
    }),
    async ({ displayedChat, displayedCard, shownTexts }, _resolved, _options, storedCounter, { request, state, opened }) => {
        const { countingKey, countingWith } = await import('../message-count-service.js');
        const key = await countingKey(state, opened);
        if (key === request.body.counts_key || (!displayedChat && !displayedCard && shownTexts.length === 0)) return { counts_key: key };
        const counter = await storedCounter();
        const messageCounts = displayedChat ? await displayedChatCounts(request, displayedChat, countingWith(counter, state.api, key, opened.writeTokenCounts)) : null;
        const textCounts = await countTextsWith(counter, state, shownTexts);
        const { wholeCharacter } = await import('./characters.js');
        const { cardTokenCounts } = await import('../card-token-counts.js');
        const card = displayedCard ? await wholeCharacter(request, displayedCard) : null;
        const cardCounts = card ? await cardTokenCounts(request, { avatar: displayedCard, card }, async texts => ({ counts: await countTextsWith(counter, state, texts), tokenizer: null, key })) : null;
        return {
            counts_key: key,
            ...(messageCounts ? { message_counts: messageCounts } : {}),
            ...(shownTexts.length > 0 ? { text_counts: { counts: Object.fromEntries(shownTexts.map((text, i) => [textCountKey(text), textCounts[i]])), key } } : {}),
            ...(cardCounts ? { card_token_counts: cardCounts } : {}),
        };
    },
));
