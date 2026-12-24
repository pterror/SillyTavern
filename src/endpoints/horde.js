import express from 'express';
import { getVersion, delay, Cache, tryParse } from '../util.js';
import { promptFailure } from '../damaged.js';
import { connectionSecret } from './secrets.js';
import { buildRawActionKoboldRequest } from './backends/kobold.js';
import { generateTurnOf, textCompletionQuietInput } from '../page-writes.js';
import { storeUserMessage } from '../stored-messages.js';
import { persistAssistantReply, unstoredReply } from '../assistant-reply-persist.js';
import { readReasoningFormat, readReplyFinishSettings } from '../reply-reasoning.js';
import { startItemizing } from '../prompt-itemization.js';
import { chatContext } from '../chat-request.js';
import { generationIdFor, onGenerationStop, withGenerationStop } from '../generation-stop.js';
import { chosenSecretFor, settingsContextOf } from '../settings-reads.js';
import { connectionFor } from '../connection.js';
import { read } from '../../packages/features/settings/setting.js';
import { CONNECTION_HORDE_MODELS, CONNECTION_HORDE_TRUSTED_WORKERS_ONLY } from '../../public/scripts/settings.js';
import {
    createGenerationRecord,
    createResumableWriter,
    createBackpressureWriter,
    detachFromResponse,
    encodeContent,
    encodeReplyFrame,
    encodeControlFrame,
    KEEPALIVE_INTERVAL_MS,
    writeStoredMessagesFrame,
} from './backends/llamacpp-compact-stream.js';
import { fetchOutgoing } from '../outgoing-fetch.js';
import { sendReply, statusReply } from '../status-reply.js';

const ANONYMOUS_KEY = '0000000000';
const HORDE_TEXT_MODEL_METADATA_URL = 'https://raw.githubusercontent.com/db0/AI-Horde-text-model-reference/main/db.json';
const cache = new Cache(60 * 1000);
export const router = express.Router();

const HORDE_MAX_RETRIES_DEFAULT = 480;
const HORDE_POLL_INTERVAL_MS_DEFAULT = 2500;
let HORDE_MAX_RETRIES = HORDE_MAX_RETRIES_DEFAULT;
let HORDE_POLL_INTERVAL_MS = HORDE_POLL_INTERVAL_MS_DEFAULT;
let HORDE_KEEPALIVE_INTERVAL_MS = KEEPALIVE_INTERVAL_MS;

/**
 * @param {{pollIntervalMs?: number, maxRetries?: number, keepaliveIntervalMs?: number}} [overrides]
 */
export function _setHordePollingConfigForTests({ pollIntervalMs, maxRetries, keepaliveIntervalMs } = {}) {
    HORDE_POLL_INTERVAL_MS = pollIntervalMs ?? HORDE_POLL_INTERVAL_MS_DEFAULT;
    HORDE_MAX_RETRIES = maxRetries ?? HORDE_MAX_RETRIES_DEFAULT;
    HORDE_KEEPALIVE_INTERVAL_MS = keepaliveIntervalMs ?? KEEPALIVE_INTERVAL_MS;
}

/** @type {Map<string, {cancelled: boolean, cancel: () => void, cancelPromise: Promise<void>}>} */
const activeHordePolls = new Map();
const ACTIVE_HORDE_POLLS_MAX = 200;

function createHordePollState() {
    let cancelled = false;
    let notifyCancel;
    const cancelPromise = new Promise((resolve) => { notifyCancel = resolve; });
    return {
        get cancelled() { return cancelled; },
        cancel() {
            if (cancelled) return;
            cancelled = true;
            notifyCancel();
        },
        cancelPromise,
    };
}

function registerHordePoll(jobId) {
    if (activeHordePolls.size >= ACTIVE_HORDE_POLLS_MAX) {
        const oldestKey = activeHordePolls.keys().next().value;
        if (oldestKey !== undefined) activeHordePolls.delete(oldestKey);
    }
    const state = createHordePollState();
    activeHordePolls.set(jobId, state);
    return state;
}

/**
 * @returns {Promise<string>} Client-Agent header value
 */
async function getClientAgent() {
    const version = await getVersion();
    return version?.agent || 'SillyTavern:UNKNOWN:Cohee#1207';
}

/**
 * @param {string} route AI Horde API path, starting with `/`
 * @param {Record<string, string>} [headers]
 * @returns {Promise<any>} parsed JSON response
 */
async function hordeApi(route, headers = {}) {
    const response = await fetchOutgoing(`https://aihorde.net/api/v2${route}`, {
        headers: { 'Client-Agent': await getClientAgent(), ...headers },
    });
    if (!response.ok) {
        const body = tryParse(await response.text());
        throw new Error(`AI Horde answered ${response.status}: ${body?.message ?? response.statusText}`);
    }
    return response.json();
}

router.post('/text-workers', async (request, response) => {
    try {
        const cachedWorkers = cache.get('workers');

        if (cachedWorkers && !request.body.force) {
            return response.send(cachedWorkers);
        }

        const agent = await getClientAgent();
        const fetchResult = await fetchOutgoing('https://aihorde.net/api/v2/workers?type=text', {
            headers: {
                'Client-Agent': agent,
            },
        });
        const data = await fetchResult.json();
        cache.set('workers', data);
        return response.send(data);
    } catch (error) {
        console.error(error);
        response.sendStatus(500);
    }
});

async function getHordeTextModelMetadata() {
    const response = await fetchOutgoing(HORDE_TEXT_MODEL_METADATA_URL);
    return await response.json();
}

async function mergeModelsAndMetadata(models, metadata) {
    return models.map(model => {
        const metadataModel = metadata[model.name];
        if (!metadataModel) {
            return { ...model, is_whitelisted: false };
        }
        return { ...model, ...metadataModel, is_whitelisted: true };
    });
}

/**
 * AI Horde's text models with their metadata, as the text-models route answers them; cached unless `force`.
 * @param {boolean} force
 * @returns {Promise<import('../status-reply.js').StatusReply>}
 */
export async function hordeTextModels(force) {
    const response = statusReply();
    try {
        const cachedModels = cache.get('models');
        if (cachedModels && !force) {
            return response.send(cachedModels).reply;
        }

        const agent = await getClientAgent();
        const fetchResult = await fetchOutgoing('https://aihorde.net/api/v2/status/models?type=text', {
            headers: {
                'Client-Agent': agent,
            },
        });

        let data = await fetchResult.json().catch(() => null);

        if (!fetchResult.ok || !Array.isArray(data)) {
            const said = (data && typeof data === 'object' && typeof data.message === 'string') ? data.message : fetchResult.statusText;
            const message = `AI Horde did not send a model list (HTTP ${fetchResult.status}${said ? `: ${said}` : ''}).`;
            console.warn(message);
            return response.status(502).send({ error: true, message }).reply;
        }

        // attempt to fetch and merge models metadata
        try {
            const metadata = await getHordeTextModelMetadata();
            if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
                data = await mergeModelsAndMetadata(data, metadata);
            } else {
                console.warn('AI Horde model metadata was not an object; showing models without it.');
            }
        } catch (error) {
            console.warn('Failed to fetch AI Horde model metadata; showing models without it:', error?.message ?? error);
        }

        cache.set('models', data);
        return response.send(data).reply;
    } catch (error) {
        console.error(error);
        return response.sendStatus(500).reply;
    }
}

router.post('/text-models', async (request, response) => sendReply(response, await hordeTextModels(Boolean(request.body?.force))));

/**
 * AI Horde status check: whether the Horde answers, as the status route says it.
 * @returns {Promise<import('../status-reply.js').StatusReply>}
 */
export async function hordeStatus() {
    const response = statusReply();
    try {
        const agent = await getClientAgent();
        const fetchResult = await fetchOutgoing('https://aihorde.net/api/v2/status/heartbeat', {
            headers: {
                'Client-Agent': agent,
            },
        });

        return response.send({ ok: fetchResult.ok }).reply;
    } catch (error) {
        console.error(error);
        return response.sendStatus(500).reply;
    }
}

router.post('/status', async (_, response) => sendReply(response, await hordeStatus()));

/**
 * Stops polling a Horde job and cancels it on the Horde.
 * @param {string} jobId
 * @param {string} agent
 */
async function cancelHordeJob(jobId, agent) {
    activeHordePolls.get(jobId)?.cancel();
    try {
        await fetchOutgoing(`https://aihorde.net/api/v2/generate/text/status/${jobId}`, {
            method: 'DELETE',
            headers: { 'Client-Agent': agent },
        });
    } catch (error) {
        console.error(`Failed to withdraw Horde task ${jobId}:`, error);
    }
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @returns {Promise<{ body: object, rawActionPersist: object|null, secretId: string|null }>}
 */
async function buildRawActionHordePayload(request, response) {
    const {
        character_avatar: characterAvatar, group_id: groupId,
        type = 'normal',
    } = request.body;
    const isImpersonate = type === 'impersonate';
    const isContinue = type === 'continue';
    const isSwipe = type === 'swipe' || type === 'regenerate';

    const directories = request.user.directories;
    const chat = await chatContext(request, { avatar: characterAvatar, group: groupId });
    if (!chat) throw new Error(groupId ? `Group not found: ${groupId}` : `Character not found: ${characterAvatar}`);
    const turn = await generateTurnOf(response, chat, request.body);
    if (!turn) return null;
    const { nodeId, userMessageText, userMessageExtra, quiet, responseLength, skipWorldInfoAndNote, forceName2 } = turn;

    const built = await buildRawActionKoboldRequest(directories, {
        request, characterAvatar, groupId, chat, nodeId,
        type, isImpersonate, isContinue, isSwipe, userMessageText, userMessageExtra, responseLength, skipWorldInfoAndNote, forceName2,
        macroExtras: { isHorde: true, ...textCompletionQuietInput(quiet) },
    });

    const skipPersistence = isImpersonate || type === 'quiet';
    let replyAnchorNodeId = built.anchorNodeId;
    const userMessage = turn.userMessage;
    if (!skipPersistence && typeof userMessageText === 'string') {
        const userNodeId = await storeUserMessage(response, {
            chat, anchorNodeId: built.anchorNodeId, ref: request.body.user_message_ref,
            message: userMessage,
        });
        if (!userNodeId) return null;
        replyAnchorNodeId = userNodeId;
    }
    const continuesUserMessage = isContinue && replyAnchorNodeId !== built.anchorNodeId;
    if (!skipPersistence) chat.session.actor();
    const rawActionPersist = !skipPersistence
        ? {
            chat, anchorNodeId: replyAnchorNodeId, name2: built.name2, isSwipe, isContinue, anchorContent: continuesUserMessage ? userMessage : built.anchorContent,
            itemization: startItemizing(built.itemize),
            countText: built.countText,
            finish: await readReplyFinishSettings(directories, { mainApi: 'koboldhorde', avatar: characterAvatar, groupId, name1: built.name1, name2: built.name2 }),
        }
        : unstoredReply(await readReasoningFormat(directories, { avatar: characterAvatar, groupId }));

    const settingsContext = await settingsContextOf(directories, { avatar: characterAvatar, groupId, chat, nodeId, request });
    const connection = connectionFor(directories, settingsContext);
    return { body: hordeJobOf(built.params.prompt, built.params, connection), rawActionPersist, secretId: connection.secret };
}

/**
 * Horde job body: the prompt, the Kobold params Horde accepts, and the worker filters.
 * @param {string} prompt
 * @param {Record<string, any>} koboldParams
 * @param {import('../connection.js').Connection} connection
 */
export function hordeJobOf(prompt, koboldParams, connection) {
    const params = { ...koboldParams };
    delete params.prompt;
    delete params.api_server;
    params.n = 1;
    params.frmtadsnsp = false;
    params.frmtrmblln = false;
    params.frmtrmspch = false;
    params.frmttriminc = false;
    return {
        prompt, params, trusted_workers: Boolean(read(CONNECTION_HORDE_TRUSTED_WORKERS_ONLY, connection.values)),
        models: Array.isArray(read(CONNECTION_HORDE_MODELS, connection.values)) ? read(CONNECTION_HORDE_MODELS, connection.values) : [],
    };
}

/**
 * @param {string} jobId
 * @param {string} agent
 * @returns {Promise<any>}
 */
async function fetchHordeJobStatus(jobId, agent) {
    const fetchResult = await fetchOutgoing(`https://aihorde.net/api/v2/generate/text/status/${jobId}`, {
        headers: { 'Client-Agent': agent },
    });
    if (!fetchResult.ok) {
        throw new Error(`Horde status check responded ${fetchResult.status}`);
    }
    return fetchResult.json();
}

/**
 * @param {object} params
 * @param {import('express').Response} params.response
 * @param {string} params.jobId
 * @param {string} params.agent
 * @param {object|null} params.rawActionPersist
 * @param {Array<{kind: string, key: string, message: string, entries?: string[]}>|null} [params.warnings]
 * @returns {Promise<void>}
 */
async function streamHordeGeneration({ response, jobId, agent, rawActionPersist, warnings = null }) {
    const generationId = generationIdFor(response);
    response.setHeader('X-ST-Stream-Format', 'compact-v1');
    response.setHeader('X-Generation-Id', generationId);

    const generationRecord = createGenerationRecord(generationId);
    const { writer: initialWriter, stopKeepalive } = createResumableWriter(createBackpressureWriter(response), generationRecord, HORDE_KEEPALIVE_INTERVAL_MS);
    let writer = initialWriter;
    writeStoredMessagesFrame(writer, response);
    if (warnings?.length) {
        writer.write(encodeControlFrame({ warnings }));
    }

    const pollState = registerHordePoll(jobId);
    onGenerationStop(response, () => cancelHordeJob(jobId, agent));

    const onSocketClose = () => {
        stopKeepalive();
        writer = detachFromResponse(generationRecord);
    };
    response.socket?.once('close', onSocketClose);

    try {
        let text = '';
        let workerInfo = null;
        for (let attempt = 0; attempt < HORDE_MAX_RETRIES; attempt++) {
            if (pollState.cancelled) {
                break;
            }

            let statusJson;
            try {
                statusJson = await fetchHordeJobStatus(jobId, agent);
            } catch (error) {
                console.error(`Failed to check Horde task ${jobId} status:`, error);
                break;
            }

            if (statusJson.faulted === true) {
                console.error(`Horde task ${jobId} faulted.`);
                break;
            }

            if (statusJson.is_possible === false) {
                console.error(`Horde task ${jobId} is not satisfiable by any available worker.`);
                break;
            }

            if (statusJson.done && Array.isArray(statusJson.generations) && statusJson.generations.length) {
                const generation = statusJson.generations[0];
                text = generation.text || '';
                workerInfo = { worker_name: generation.worker_name, model: generation.model };
                break;
            }

            if (attempt === HORDE_MAX_RETRIES - 1) {
                console.error(`Horde task ${jobId} timed out after ${HORDE_MAX_RETRIES} polling attempts.`);
                break;
            }

            await Promise.race([delay(HORDE_POLL_INTERVAL_MS), pollState.cancelPromise]);
        }

        if (!pollState.cancelled && text) {
            if (workerInfo?.worker_name) {
                writer.write(encodeControlFrame(workerInfo));
            }
            writer.write(encodeContent(text));

            if (rawActionPersist) {
                try {
                    if (workerInfo?.worker_name) {
                        rawActionPersist.title = `Generated by Horde worker: ${workerInfo.worker_name} [${workerInfo.model}]`;
                        if (rawActionPersist.finish) rawActionPersist.finish.model = workerInfo.model ?? '';
                    }
                    const persisted = await persistAssistantReply(rawActionPersist, text);
                    const frame = encodeReplyFrame(persisted, rawActionPersist);
                    if (frame) writer.write(frame);
                } catch (error) {
                    console.error(`Failed to persist Horde raw-action assistant reply for task ${jobId}:`, error);
                }
            }
        }
    } finally {
        response.socket?.off('close', onSocketClose);
        activeHordePolls.delete(jobId);
        writer.end();
    }
}


/**
 * AI Horde generation for a stored chat turn named by the page, or for a prompt in the request.
 */
export const generateHorde = withGenerationStop(async (request, response) => {
    let rawActionPersist = response.locals.unstoredReply ?? null;
    /** @type {Array<{kind: string, key: string, message: string, entries?: string[]}>} */
    const warnings = [];
    /** @type {string | null} the stored secret the settings choose, read where the turn is built */
    let secretId = null;
    if (request.body.owner_id && (request.body.character_avatar || request.body.group_id)) {
        try {
            const built = await buildRawActionHordePayload(request, response);
            request.body = built.body;
            secretId = built.secretId;
            rawActionPersist = built.rawActionPersist
                ? { ...built.rawActionPersist, warnings, generationStop: response.locals.generationStop }
                : null;
        } catch (error) {
            console.error('Failed to build raw-action Horde request:', error);
            return response.status(400).send({ error: true, message: await promptFailure(request.user.directories, error) });
        }
    }

    const apiKey = connectionSecret(request.user.directories, secretId ?? chosenSecretFor(request.user.directories, await settingsContextOf(request.user.directories, { request }))) || ANONYMOUS_KEY;
    const url = 'https://aihorde.net/api/v2/generate/text/async';
    const agent = await getClientAgent();

    let submitData;
    try {
        const result = await fetchOutgoing(url, {
            method: 'POST',
            body: JSON.stringify(request.body),
            headers: {
                'Content-Type': 'application/json',
                'apikey': apiKey,
                'Client-Agent': agent,
            },
        });

        if (!result.ok) {
            const message = await result.text();
            console.error('Horde returned an error:', message);
            return response.send({ error: { message } });
        }

        submitData = await result.json();
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    }

    if (!submitData?.id) {
        console.error('Horde submission did not return a job id:', submitData);
        return response.send({ error: { message: submitData?.message || 'Horde did not return a job id' } });
    }

    return streamHordeGeneration({ response, jobId: submitData.id, agent, rawActionPersist, warnings });
});


router.post('/user-info', async (request, response) => {
    const api_key_horde = connectionSecret(request.user.directories, chosenSecretFor(request.user.directories, await settingsContextOf(request.user.directories, { request })));

    if (!api_key_horde) {
        return response.send({ anonymous: true });
    }

    try {
        const sharedKey = await hordeApi(`/sharedkeys/${encodeURIComponent(api_key_horde)}`).catch(() => null);
        const user = await hordeApi('/find_user', { apikey: api_key_horde });
        return response.send({ user, sharedKey, anonymous: false });
    } catch (error) {
        console.error('Could not load the AI Horde user:', error);
        return response.status(502).send({ error: { message: error.message } });
    }
});
