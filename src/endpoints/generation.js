import express from 'express';
import { requireSessionHeader } from '../request-session.js';
import { generationEntryOf, handleGenerationDiscard, handleGenerationStop, recordGenerationPersisted, trackGenerationPersist } from '../generation-stop.js';
import { retryPersistReply, storedReplyRemover, unstoredReply } from '../assistant-reply-persist.js';
import { readReasoningFormat } from '../reply-reasoning.js';
import { readSettingsFor, settingsContextOf } from '../settings-reads.js';
import { cleanStatusUrl, fetchKoboldStatus, koboldCppAt } from '../backend-status.js';
import { buildRawActionChatCompletionRequest, chatCompletionParameters, generateChatCompletion } from './backends/chat-completions.js';
import { buildRawActionTextCompletionRequest, generateTextCompletion, textgenRawRequest } from './backends/text-completions.js';
import { buildRawActionKoboldRequest, generateKobold, koboldRawParameters } from './backends/kobold.js';
import { handleGenerationResume } from './backends/llamacpp-compact-stream.js';
import { buildRawActionNovelRequest, generateNovel, novelRawRequest } from './novelai.js';
import { generateHorde, hordeJobOf } from './horde.js';
import { previewNames } from './macros.js';
import { rawPrompt } from '../raw-prompt.js';
import { chatContext } from '../chat-request.js';
import { writeBack } from '../token-count-store.js';
import { carriedSettings } from './settings.js';

/** What makes the prompt on each kind of connection. */
const PROMPT_BUILDERS = Object.freeze({
    openai: buildRawActionChatCompletionRequest,
    textgenerationwebui: buildRawActionTextCompletionRequest,
    kobold: buildRawActionKoboldRequest,
    novel: buildRawActionNovelRequest,
    koboldhorde: (/** @type {any} */ directories, /** @type {any} */ params) => buildRawActionKoboldRequest(directories, { ...params, macroExtras: { isHorde: true } }),
});

/** What makes a reply on each kind of connection. */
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
 * Whose chat a generation action is in, and the connection chosen for it.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {{ needsOwner?: boolean }} [options] False for a reply to given text, which a character only names.
 * @returns {Promise<{ avatar: string|null, groupId: string|null, api: keyof typeof GENERATORS }|null>} Null when it answered the request.
 */
async function generationTarget(request, response, { needsOwner = true } = {}) {
    const body = request.body;
    const avatar = typeof body?.character_avatar === 'string' && body.character_avatar !== '' ? body.character_avatar : null;
    const groupId = typeof body?.group_id === 'string' && body.group_id !== '' ? body.group_id : null;
    if (needsOwner && avatar === null && groupId === null) {
        response.status(400).send({ error: { message: 'A generation needs a character or a group.' } });
        return null;
    }
    const context = await settingsContextOf(request.user.directories, { avatar, groupId, request });
    let { main_api: api, 'kai_settings.api_server': koboldApi } = readSettingsFor(request.user.directories, context, ['main_api', 'kai_settings.api_server']);
    // A KoboldAI server not reached since this server started: KoboldCpp generates as a text completion server.
    if (api === 'kobold' && typeof koboldApi === 'string' && koboldApi !== '' && koboldCppAt(koboldApi) === undefined) {
        await fetchKoboldStatus(cleanStatusUrl('kobold', koboldApi));
        ({ main_api: api } = readSettingsFor(request.user.directories, context, ['main_api']));
    }
    if (!Object.hasOwn(GENERATORS, api)) {
        response.status(400).send({ error: { message: 'No API is chosen to generate with: choose one in API Connections.' } });
        return null;
    }
    response.setHeader('X-ST-Connection', api);
    return { avatar, groupId, api };
}

const applyCarriedSettings = carriedSettings('nothing was generated');

router.post('/generate', requireSessionHeader, applyCarriedSettings, async function (request, response) {
    const target = await generationTarget(request, response);
    if (!target) return;
    request.body.owner_id = target.groupId ?? target.avatar;
    return GENERATORS[target.api](request, response);
});

router.post('/prompt', requireSessionHeader, applyCarriedSettings, async function (request, response) {
    const target = await generationTarget(request, response);
    if (!target) return;
    const { avatar, groupId, api } = target;
    const body = request.body;
    const directories = request.user.directories;
    try {
        const chat = await chatContext(request, { avatar, group: groupId });
        if (!chat) return response.status(404).send({ error: { message: groupId ? `Group not found: ${groupId}` : `Character not found: ${avatar}` } });
        const type = typeof body.type === 'string' ? body.type : 'normal';
        const built = await PROMPT_BUILDERS[api](directories, {
            request, characterAvatar: avatar ?? undefined, groupId: groupId ?? undefined, chat,
            nodeId: typeof body.node_id === 'string' && body.node_id !== '' ? body.node_id : null,
            type, isImpersonate: type === 'impersonate', isContinue: type === 'continue', isSwipe: type === 'swipe' || type === 'regenerate',
            dryRun: true,
        });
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
        return response.status(400).send({ error: { message: error?.message ?? 'Could not build the prompt' } });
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
 * The request each kind of connection is sent a reply to given text with.
 * @type {Record<keyof typeof GENERATORS, (directories: import('../users.js').UserDirectoryList, params: { request: import('express').Request, settingsContext: import('../settings-reads.js').SettingsContext, prompt: any, macroContext: import('../name-substitution.js').NameContext, responseLength: number|undefined, jsonSchema: object|null }) => Promise<{ body: Record<string, any>, tokenCountRows: import('../token-count-store.js').PendingTokenRows }>>}
 */
const RAW_REQUESTS = Object.freeze({
    openai: async (directories, { settingsContext, prompt, macroContext, responseLength, jsonSchema }) => {
        const { params, settings, tokenCountRows } = await chatCompletionParameters(directories, { settingsContext, type: 'quiet', messages: prompt, macroContext, responseLength, jsonSchema });
        return { body: { ...params, messages: prompt, stream: false, chat_completion_source: settings.chat_completion_source }, tokenCountRows };
    },
    textgenerationwebui: (directories, params) => textgenRawRequest(directories, params),
    novel: (directories, params) => novelRawRequest(directories, params),
    kobold: async (directories, params) => {
        const { params: koboldParams, tokenCountRows } = await koboldRawParameters(directories, params);
        return { body: { ...koboldParams, prompt: params.prompt, streaming: false }, tokenCountRows };
    },
    koboldhorde: async (directories, params) => {
        const { params: koboldParams, tokenCountRows } = await koboldRawParameters(directories, { ...params, isHorde: true });
        const { horde_settings: hordeSettings = {} } = readSettingsFor(directories, params.settingsContext, ['horde_settings']);
        return { body: hordeJobOf(String(params.prompt), koboldParams, hordeSettings), tokenCountRows };
    },
});

router.post('/raw', applyCarriedSettings, async function (request, response) {
    const target = await generationTarget(request, response, { needsOwner: false });
    if (!target) return;
    const { avatar, groupId, api } = target;
    const body = request.body;
    const directories = request.user.directories;
    try {
        const settingsContext = await settingsContextOf(directories, { avatar, groupId, request });
        const { names: macroContext } = await previewNames(request, { avatar_url: avatar ?? undefined, group_id: groupId ?? undefined }, { withChat: false });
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
        response.locals.unstoredReply = unstoredReply(await readReasoningFormat(directories, { avatar, groupId }));
        return GENERATORS[api](request, response);
    } catch (error) {
        console.error('Could not make the raw generation:', error);
        return response.status(400).send({ error: { message: error?.message ?? 'Could not make the generation' } });
    }
});
