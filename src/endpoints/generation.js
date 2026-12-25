import express from 'express';
import { requireSessionHeader } from '../request-session.js';
import { promptFailure } from '../damaged.js';
import { generationEntryOf, recordGenerationPersisted, trackGenerationPersist } from '../generation-stop.js';
import { retryPersistReply, storedReplyRemover, unstoredReply } from '../assistant-reply-persist.js';
import { readReasoningFormat } from '../reply-reasoning.js';
import { idIn, reachedConnectionFor, readSettingsFor, settingsContextOf } from '../settings-reads.js';
import { apiOf, connectionFor } from '../connection.js';
import { buildRawActionChatCompletionRequest, chatCompletionParameters, generateChatCompletion } from './backends/chat-completions.js';
import { buildRawActionTextCompletionRequest, generateTextCompletion, textgenRawRequest } from './backends/text-completions.js';
import { buildRawActionKoboldRequest, generateKobold, koboldRawParameters } from './backends/kobold.js';
import { handleGenerationResume } from './backends/llamacpp-compact-stream.js';
import { buildRawActionNovelRequest, generateNovel, novelRawRequest } from './novelai.js';
import { generateHorde, hordeJobOf } from './horde.js';
import { previewNames } from './macros.js';
import { rawPrompt } from '../raw-prompt.js';
import { chatContext, chatSettings, pointOfReply } from '../chat-request.js';
import { messageAsked, promptAsked } from '../reply-turn.js';
import { handleGenerationDiscard, handleGenerationStop, roundOf, startRound } from '../rounds.js';
import { writeBack } from '../token-count-store.js';
import { carriedSettings } from './settings.js';
import { presentAt } from '../present.js';

/** Prompt builders by `main_api`. */
const PROMPT_BUILDERS = Object.freeze({
    openai: buildRawActionChatCompletionRequest,
    textgenerationwebui: buildRawActionTextCompletionRequest,
    kobold: buildRawActionKoboldRequest,
    novel: buildRawActionNovelRequest,
    koboldhorde: (/** @type {any} */ directories, /** @type {any} */ params) => buildRawActionKoboldRequest(directories, { ...params, macroExtras: { isHorde: true } }),
});

/** Reply generators by `main_api`. */
const GENERATORS = Object.freeze({
    openai: generateChatCompletion,
    textgenerationwebui: generateTextCompletion,
    kobold: generateKobold,
    novel: generateNovel,
    koboldhorde: generateHorde,
});

/**
 * @param {string} id
 * @param {string|undefined} handle
 * @returns {Promise<{state: 'unknown'|'saved'|'failed', reply?: import('../assistant-reply-persist.js').ReplyAnswer, reason?: string}>}
 */
export async function retryGenerationStore(id, handle) {
    const entry = generationEntryOf(id, handle);
    if (!entry || entry.discarded) {
        return { state: 'unknown' };
    }
    if (entry.persisted) {
        return { state: 'saved', reply: entry.persisted };
    }
    const unsaved = entry.unsaved;
    if (!unsaved) {
        return { state: 'unknown' };
    }
    const result = await trackGenerationPersist(entry, () => retryPersistReply(unsaved.pending, unsaved.text));
    if (result && 'node_id' in result) {
        const remove = storedReplyRemover(unsaved.pending, result);
        if (entry.discarded) {
            await remove();
            return { state: 'unknown' };
        }
        recordGenerationPersisted(entry, result, remove);
        entry.unsaved = null;
        return { state: 'saved', reply: result };
    }
    const reason = result?.error ?? 'nothing to store';
    unsaved.reason = reason;
    return { state: 'failed', reason };
}

export const router = express.Router();

/**
 * What a generation uses, by the settings that apply to it.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {{ needsChat?: boolean }} [options] false for a reply to given text, where the chat and the speaker only supply
 *   names and settings
 * @returns {Promise<{ chat: import('../chat-request.js').ChatContext | null, context: import('../settings-reads.js').SettingsContext, api: keyof typeof GENERATORS }|null>}
 *   null after an error response was sent
 */
async function generationTarget(request, response, { needsChat = true } = {}) {
    const { history, node_id: nodeId } = request.body;
    const speaker = idIn(request.body.speaker);
    const chat = await chatContext(request, history);
    if (!chat && (needsChat || history !== undefined)) {
        response.status(404).send({ error: { message: 'Chat not found.' } });
        return null;
    }
    const point = chat ? await pointOfReply(chat, { nodeId }) : undefined;
    const context = chat && speaker === null
        ? await chatSettings(chat, point)
        : await settingsContextOf(request.user.directories, { character: speaker, point, request });
    const api = apiOf(await reachedConnectionFor(request.user.directories, context));
    if (api === undefined || !Object.hasOwn(GENERATORS, api)) {
        response.status(400).send({ error: { message: 'No API selected. Choose one in API Connections.' } });
        return null;
    }
    response.setHeader('X-ST-Connection', api);
    return { chat, context, api };
}

const applyCarriedSettings = carriedSettings('nothing was generated');

/** @type {import('../rounds.js').Generate} */
export async function generateTurn(request, response) {
    const target = await generationTarget(request, response);
    if (!target) return;
    await GENERATORS[target.api](request, response);
}

// The answer is the round's first turn; `X-ST-Turn` says whether others may follow, which `/round` answers.
router.post('/generate', requireSessionHeader, applyCarriedSettings, async function (request, response) {
    const turn = await startRound(request, generateTurn).turn(0);
    turn?.response.answer(response);
});

// Turn `n` of a round, once it starts, from its beginning; 204 when the round ended before it.
router.get('/round/:id/:n', async function (request, response) {
    const round = roundOf(request.params.id, request.user?.profile?.handle);
    if (!round) return response.status(404).json({ error: 'unknown_round' });
    const turn = await round.turn(Number(request.params.n));
    if (!turn) return response.sendStatus(204);
    turn.response.answer(response);
});

/**
 * Who a prompt is shown for where the request names nobody: the one present who may reply. Among several a turn chooses
 * partly at random, so nobody is.
 * @param {import('express').Request} request
 * @returns {Promise<string | undefined>}
 */
async function soleSpeaker(request) {
    const chat = await chatContext(request, request.body.history);
    if (!chat) return undefined;
    const { people } = await presentAt(chat.store.lib, await pointOfReply(chat, { nodeId: request.body.node_id }), { shown: true });
    const able = people.filter(person => !person.muted);
    return able.length === 1 ? String(able[0].id) : undefined;
}

router.post('/prompt', requireSessionHeader, applyCarriedSettings, async function (request, response) {
    request.body.speaker ??= await soleSpeaker(request);
    const target = await generationTarget(request, response);
    if (!target) return;
    const { api } = target;
    const chat = /** @type {import('../chat-request.js').ChatContext} */ (target.chat);
    const directories = request.user.directories;
    try {
        const built = await PROMPT_BUILDERS[api](directories, { ...await promptAsked(request, chat, { message: await messageAsked(chat, request.body) }), dryRun: true });
        const itemization = await built.itemize();
        writeBack(directories, built.tokenCountRows).catch(error => console.error('Failed to store token counts:', error));
        return response.send({
            connection: api,
            prompt: built.prompt,
            itemization,
            prompt_manager: 'promptManagerParts' in built && built.promptManagerParts ? built.promptManagerParts() : null,
        });
    } catch (error) {
        console.error('Could not build the prompt:', error);
        return response.status(400).send({ error: { message: await promptFailure(directories, error, 'Could not build the prompt') } });
    }
});

router.post('/generate/stop/:id', handleGenerationStop);
router.post('/generate/discard/:id', handleGenerationDiscard);
router.get('/generate/resume/:id', handleGenerationResume);

router.post('/store/:id', async function (request, response) {
    const result = await retryGenerationStore(request.params.id, request.user?.profile?.handle);
    if (result.state === 'unknown') {
        return response.status(404).json(result);
    }
    return response.json(result);
});

/**
 * Request builders by `main_api` for a reply to given text; no chat is included.
 * @type {Record<keyof typeof GENERATORS, (directories: import('../users.js').UserDirectoryList, params: { request: import('express').Request, settingsContext: import('../settings-reads.js').SettingsContext, prompt: any, macroContext: import('../name-substitution.js').NameContext, responseLength: number|undefined, jsonSchema: object|null }) => Promise<{ body: Record<string, any>, tokenCountRows: import('../token-count-store.js').PendingTokenRows }>>}
 */
const RAW_REQUESTS = Object.freeze({
    openai: async (directories, { settingsContext, prompt, macroContext, responseLength, jsonSchema }) => {
        const { params, tokenCountRows } = await chatCompletionParameters(directories, { settingsContext, type: 'quiet', messages: prompt, macroContext, responseLength, jsonSchema });
        return { body: { ...params, messages: prompt, stream: false }, tokenCountRows };
    },
    textgenerationwebui: (directories, params) => textgenRawRequest(directories, params),
    novel: (directories, params) => novelRawRequest(directories, params),
    kobold: async (directories, params) => {
        const { params: koboldParams, tokenCountRows } = await koboldRawParameters(directories, params);
        return { body: { ...koboldParams, prompt: params.prompt, streaming: false }, tokenCountRows };
    },
    koboldhorde: async (directories, params) => {
        const { params: koboldParams, tokenCountRows } = await koboldRawParameters(directories, { ...params, isHorde: true });
        return { body: hordeJobOf(String(params.prompt), koboldParams, connectionFor(directories, params.settingsContext)), tokenCountRows };
    },
});

router.post('/raw', applyCarriedSettings, async function (request, response) {
    const target = await generationTarget(request, response, { needsChat: false });
    if (!target) return;
    const { context: settingsContext, api } = target;
    const body = request.body;
    const directories = request.user.directories;
    try {
        const { names: macroContext } = await previewNames(request, { history: body.history, node_id: body.node_id, character: body.speaker });
        const { power_user: powerUser = {} } = readSettingsFor(directories, settingsContext, ['power_user']);
        const prompt = rawPrompt(api, {
            prompt: typeof body.prompt === 'string' || Array.isArray(body.prompt) ? body.prompt : '',
            systemPrompt: typeof body.system_prompt === 'string' ? body.system_prompt : '',
            prefill: typeof body.prefill === 'string' ? body.prefill : '',
            instruct: body.instruct !== false,
            quietToLoud: body.quiet_to_loud === true,
        }, { macroContext, powerUser });
        const responseLength = Number.isInteger(body.response_length) && body.response_length > 0 ? body.response_length : undefined;
        const made = await RAW_REQUESTS[api](directories, { request, settingsContext, prompt, macroContext, responseLength, jsonSchema: body.json_schema ?? null });
        writeBack(directories, made.tokenCountRows).catch(error => console.error('Failed to store token counts:', error));
        request.body = made.body;
        response.locals.unstoredReply = unstoredReply(readReasoningFormat(directories, settingsContext));
        return GENERATORS[api](request, response);
    } catch (error) {
        console.error('Could not make the raw generation:', error);
        return response.status(400).send({ error: { message: await promptFailure(directories, error, 'Could not make the generation') } });
    }
});
