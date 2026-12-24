import express from 'express';

import {
    TEXTGEN_TYPES,
    TOGETHERAI_KEYS,
    OLLAMA_KEYS,
    INFERMATICAI_KEYS,
    OPENROUTER_KEYS,
    VLLM_KEYS,
    FEATHERLESS_KEYS,
    OPENAI_KEYS,
} from '../../constants.js';
import { forEachBodyText, forwardFetchResponse, trimV1, getConfigValue, pickKeys } from '../../util.js';
import { isDamage, promptFailure } from '../../damaged.js';
import { setAdditionalHeaders, setAdditionalHeadersByType } from '../../additional-headers.js';
import { createHash } from 'node:crypto';
import { pipeLlamaCppCompactStream, createBackpressureWriter, createGenerationRecord, createResumableWriter, detachFromResponse, encodeContent, encodeReplyFrame, encodeIndexFrame, encodeReasoningFrame, encodeProbabilitiesFrame, encodeControlFrame, writeStoredMessagesFrame } from './llamacpp-compact-stream.js';
import { resolveTextGenBackend, textServerOf } from '../../textgen-backend-resolve.js';
import { connectionOfRequest, readSettingsFor, settingsContextOf } from '../../settings-reads.js';
import { carriedSettings } from '../settings.js';
import { resolveTokenizer, createTokenizerOutcome, sendTokenizerWarnings, describeTokenizer, tokenizerIdentity } from '../../tokenizer-resolve.js';
import { createLlamaCppPropsCheck, llamaCppPropsModelName } from '../../llamacpp-props.js';
import { createStoredCounter, writeBack } from '../../token-count-store.js';
import { fetchTextgenStatus, knownModelName, lookupBackendModel, rememberRemoteTokenization } from '../../backend-status.js';
import { rememberOpenRouterModels } from '../../openrouter-models.js';
import { readTextCompletionConnection, resolveTextCompletionGenerationInput } from '../../text-completion-generation-input.js';
import { createTextCompletionParameters } from '../../text-completion-parameters.js';
import { tokenizerStateFor } from '../../connection-counts.js';
import { buildTextCompletionPrompt } from '../../prompt/text-prompt.js';
import { startItemizing } from '../../prompt-itemization.js';
import { generateTurnOf, textCompletionQuietInput } from '../../page-writes.js';
import { storeUserMessage, withStoredMessages } from '../../stored-messages.js';
import { readCardContent } from '../characters.js';
import { getGroupsByIds } from '../groups.js';
import { answerLogprobs } from '../../reply-logprobs.js';
import { answerReply, isStoredReply, isUnstoredReply, persistAssistantReply, replyTextAsPageShows, unreadableReplyWarning, unstoredReply } from '../../assistant-reply-persist.js';
import { noteReplyReasoning, noteReplyText, readReasoningFormat, readReplyFinishSettings, StreamedChoices } from '../../reply-reasoning.js';
import { chatContext } from '../../chat-request.js';
import { logBackendFailure } from '../../backend-unreachable.js';
import { withGenerationStop, generationIdFor, isGenerationStopped, onGenerationStop, onGenerationStopFlush, stoppableController } from '../../generation-stop.js';
import { fetchOutgoing } from '../../outgoing-fetch.js';
import { learnChatTemplate, rememberChatTemplate, rememberServedModel } from '../../model-templates.js';
import { sendReply, statusReply } from '../../status-reply.js';

export const router = express.Router();

/**
 * Converts Ollama's JSON-lines stream (`{"response", "thinking"}` per line, not SSE) to the compact-v1 format
 * (llamacpp-compact-stream.js). Always re-encodes, even with `persist` unset, since there are no SSE bytes to forward.
 * @param {Response} jsonStream JSON stream
 * @param {import('express').Request} request Express request
 * @param {import('express').Response} response Express response
 * @param {object} [persist] `pendingAssistantPersist` from `/generate`. When set, `json.response` is stored via
 *   `persistAssistantReply()` when the stream ends or the client disconnects (a partial reply is kept), then the
 *   `encodeReplyFrame` control frame is written last, as in `forwardAndPersistCompactStream()`.
 * @param {Array<{kind: string, key: string, message: string, entries?: string[]}>|null} [warnings] `/generate`
 *   warnings; when non-empty, written as a `{control: {warnings}}` frame before any content.
 * @returns {Promise<any>} Nothing valuable
 */
async function parseOllamaStream(jsonStream, request, response, persist, warnings = null) {
    /** @type {() => void} */
    let done = () => { };
    const finished = new Promise(resolve => { done = () => resolve(undefined); });
    try {
        if (!jsonStream.body) {
            throw new Error('No body in the response');
        }

        response.setHeader('X-ST-Stream-Format', 'compact-v1');
        const generationId = generationIdFor(response);
        response.setHeader('X-Generation-Id', generationId);
        const generationRecord = createGenerationRecord(generationId);
        const { writer: initialWriter, stopKeepalive } = createResumableWriter(createBackpressureWriter(response), generationRecord);
        writeStoredMessagesFrame(initialWriter, response);
        if (warnings?.length) {
            initialWriter.write(encodeControlFrame({ warnings }));
        }
        let writer = initialWriter;

        let partialData = '';
        let accumulatedText = '';
        let settled = false;

        const finishPersist = () => {
            if (settled) return;
            settled = true;
            if (persist && accumulatedText) {
                persistAssistantReply(persist, accumulatedText)
                    .then(persisted => {
                        const frame = encodeReplyFrame(persisted, persist);
                        if (frame) writer.write(frame);
                    })
                    .catch(error => console.error('Failed to persist streamed Ollama assistant reply:', error))
                    .finally(() => {
                        writer.end();
                        done();
                    });
            } else {
                writer.end();
                done();
            }
        };

        request.socket.on('close', function () {
            stopKeepalive();
            writer = detachFromResponse(generationRecord);
        });

        await forEachBodyText(jsonStream.body, (chunk) => {
            if (isGenerationStopped(response)) return;
            partialData += chunk;
            while (true) {
                let json;
                try {
                    json = JSON.parse(partialData);
                } catch (e) {
                    break;
                }
                const text = json.response || '';
                const thinking = json.thinking || '';
                if (thinking) noteReplyReasoning(persist, thinking);
                if (persist) {
                    accumulatedText += text;
                    noteReplyText(persist, accumulatedText);
                }
                if (thinking) writer.write(encodeReasoningFrame(thinking));
                if (text) writer.write(encodeContent(text));
                partialData = '';
            }
        });

        finishPersist();
        await finished;
    } catch (error) {
        console.error('Error forwarding streaming response:', error);
        if (!response.headersSent) {
            return response.status(500).send({ error: true });
        } else {
            return response.end();
        }
    }
}

/**
 * @param {Response} fetchResponse
 * @param {import('express').Response} response
 * @param {object|null|undefined} persist
 * @param {(json: any) => string|undefined} extractText
 * @param {((json: any) => import('../../reply-logprobs.js').TokenLogprobs | null)|null} [extractProbabilities]
 *   candidates for the event's token
 * @param {Array<{kind: string, key: string, message: string, entries?: string[]}>|null} [warnings]
 * @returns {Promise<void>}
 */
export async function forwardAndPersistCompactStream(fetchResponse, response, persist, extractText, extractProbabilities = null, warnings = null) {
    if (!fetchResponse.ok || !fetchResponse.body) {
        return forwardFetchResponse(fetchResponse, response);
    }

    let statusCode = fetchResponse.status;
    if (statusCode === 401) statusCode = 400;
    response.statusCode = statusCode;
    response.statusMessage = fetchResponse.statusText;
    response.setHeader('X-ST-Stream-Format', 'compact-v1');
    const generationId = generationIdFor(response);
    response.setHeader('X-Generation-Id', generationId);

    let sseBuffer = '';
    const choices = new StreamedChoices(persist);
    let lastIndex = 0;

    const generationRecord = createGenerationRecord(generationId);
    const { writer: initialWriter, stopKeepalive } = createResumableWriter(createBackpressureWriter(response), generationRecord);
    let writer = initialWriter;
    writeStoredMessagesFrame(writer, response);
    if (warnings?.length) {
        writer.write(encodeControlFrame({ warnings }));
    }
    const safeWrite = (chunk) => writer.write(chunk);

    const onSocketClose = () => {
        stopKeepalive();
        writer = detachFromResponse(generationRecord);
    };
    response.socket?.once('close', onSocketClose);

    const COALESCE_BYTES = 256;
    const COALESCE_MS = 40;
    let pendingContent = Buffer.alloc(0);
    let firstContentSent = false;
    let flushTimer = null;

    const flushPendingContent = () => {
        if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        if (pendingContent.length) {
            safeWrite(pendingContent);
            pendingContent = Buffer.alloc(0);
        }
    };

    const emitContent = (chunkText) => {
        const encoded = encodeContent(chunkText);
        if (!encoded.length) return;
        if (!firstContentSent) {
            firstContentSent = true;
            safeWrite(encoded);
            return;
        }
        pendingContent = pendingContent.length ? Buffer.concat([pendingContent, encoded]) : encoded;
        if (pendingContent.length >= COALESCE_BYTES) {
            flushPendingContent();
        } else if (!flushTimer) {
            flushTimer = setTimeout(flushPendingContent, COALESCE_MS);
        }
    };

    const handleEvent = (json) => {
        const index = json?.choices?.[0]?.index;
        if (typeof index === 'number' && index !== lastIndex) {
            lastIndex = index;
            flushPendingContent();
            safeWrite(encodeIndexFrame(index));
        }

        const choice = typeof index === 'number' ? index : 0;
        const reasoning = json?.choices?.[0]?.reasoning ?? json?.choices?.[0]?.thinking;
        if (reasoning) {
            choices.addReasoning(choice, reasoning);
            flushPendingContent();
            safeWrite(encodeReasoningFrame(reasoning));
        }

        const probabilities = extractProbabilities?.(json);
        if (probabilities) {
            flushPendingContent();
            safeWrite(encodeProbabilitiesFrame(probabilities));
        }

        const chunkText = extractText(json) ?? '';
        if (chunkText) {
            if (persist) choices.addText(choice, chunkText);
            emitContent(chunkText);
        }
    };

    const processLine = (rawLine) => {
        if (isGenerationStopped(response)) return;
        const trimmed = rawLine.trim();
        if (!trimmed.startsWith('data:')) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        try {
            handleEvent(JSON.parse(payload));
        } catch (error) {
            console.warn('Failed to parse streamed SSE event while accumulating text for persistence (compact stream):', error);
        }
    };

    onGenerationStopFlush(response, flushPendingContent);

    await forEachBodyText(fetchResponse.body, (chunk) => {
        sseBuffer += chunk;
        let idx;
        while ((idx = sseBuffer.indexOf('\n')) !== -1) {
            const rawLine = sseBuffer.slice(0, idx);
            sseBuffer = sseBuffer.slice(idx + 1);
            processLine(rawLine);
        }
    });

    if (sseBuffer) {
        processLine(sseBuffer);
    }

    flushPendingContent();

    if (persist && choices.text) {
        const persisted = await persistAssistantReply(persist, choices.text, { alternatives: choices.alternatives() });
        const frame = encodeReplyFrame(persisted, persist);
        if (frame) safeWrite(frame);
    }

    response.socket?.off('close', onSocketClose);
    writer.end();
}

/**
 * Abort KoboldCpp generation request.
 * @param {import('express').Request} request the generation request
 * @param {string} url Server base URL
 * @returns {Promise<void>} Promise resolving when we are done
 */
async function abortKoboldCppRequest(request, url) {
    try {
        const args = {
            method: 'POST',
            headers: {},
        };

        setAdditionalHeaders(request, args, url);
        const abortResponse = await fetchOutgoing(`${url}/api/extra/abort`, args);

        if (!abortResponse.ok) {
            console.error('Error sending abort request to Kobold:', abortResponse.status, abortResponse.statusText);
        }
    } catch (error) {
        console.error(error);
    }
}

//************** Ooba/OpenAI text completions API
/**
 * Text completion status check of `connection`: the loaded model and the server's model list, as the status route
 * answers them.
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {import('../../connection.js').Connection} connection
 * @returns {Promise<import('../../status-reply.js').StatusReply>}
 */
export async function textCompletionStatus(directories, connection) {
    const response = statusReply();
    let server = '';
    try {
        const backend = textServerOf(connection);
        if (!backend) return response.sendStatus(400).reply;
        server = backend.serverUrl;
        const baseUrl = trimV1(server.replace('localhost', '127.0.0.1'));

        const args = {
            headers: { 'Content-Type': 'application/json' },
        };

        setAdditionalHeadersByType(args.headers, backend.type, baseUrl, directories, backend.secretId);

        const apiType = backend.type;
        const status = await fetchTextgenStatus(baseUrl, apiType, args);

        if (!status.ok) {
            return response.sendStatus(400).reply;
        }

        if (apiType === TEXTGEN_TYPES.OOBA) {
            rememberRemoteTokenization('textgenerationwebui', apiType, baseUrl, status.supportsTokenization);
        }

        if (apiType === TEXTGEN_TYPES.OPENROUTER) {
            rememberOpenRouterModels(status.data);
        }

        rememberServedModel({ ...backend, model: connection.model }, knownModelName(status.result));
        await learnChatTemplate(directories, { ...backend, model: connection.model }, { again: true });

        if (status.supportsTokenization) {
            response.setHeader('x-supports-tokenization', 'true');
        }

        return response.send({ result: status.result, data: status.data }).reply;
    } catch (error) {
        logBackendFailure(server, error, () => console.error(error));
        return response.sendStatus(500).reply;
    }
}

router.post('/status', carriedSettings('the connection wasn\'t checked'), async function (request, response) {
    try {
        return sendReply(response, await textCompletionStatus(request.user.directories, await connectionOfRequest(request)));
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

/**
 * The text completion server's `/props` (llama.cpp, KoboldCpp), with `chat_template_hash`; remembers its chat
 * template. Null when the server has no text completion address or doesn't answer.
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {import('../../connection.js').Connection} connection
 * @returns {Promise<any>}
 */
export async function textCompletionProps(directories, connection) {
    const backend = textServerOf(connection);
    if (!backend?.serverUrl) return null;
    const baseUrl = trimV1(backend.serverUrl);
    const args = {
        headers: {},
    };

    setAdditionalHeadersByType(args.headers, backend.type, baseUrl, directories, backend.secretId);

    const apiType = backend.type;
    let propsUrl = baseUrl + '/props';
    if (apiType === TEXTGEN_TYPES.LLAMACPP && connection.model) {
        propsUrl += `?model=${encodeURIComponent(connection.model)}`;
    }
    const propsReply = await fetchOutgoing(propsUrl, args);

    if (!propsReply.ok) {
        return null;
    }

    /** @type {any} */
    const props = await propsReply.json();
    // TEMPORARY: llama.cpp's /props endpoint has a bug which replaces the last newline with a \0
    if (apiType === TEXTGEN_TYPES.LLAMACPP && props.chat_template && props.chat_template.endsWith('\u0000')) {
        props.chat_template = props.chat_template.slice(0, -1) + '\n';
    }
    props.chat_template_hash = createHash('sha256').update(props.chat_template).digest('hex');
    rememberChatTemplate({ ...backend, model: connection.model }, props.chat_template);
    return props;
}

router.post('/props', carriedSettings('server properties weren\'t loaded'), async function (request, response) {
    let server = '';
    try {
        const connection = await connectionOfRequest(request);
        server = textServerOf(connection)?.serverUrl ?? '';
        const props = await textCompletionProps(request.user.directories, connection);
        return props === null ? response.sendStatus(400) : response.send(props);
    } catch (error) {
        logBackendFailure(server, error, () => console.error(error));
        return response.sendStatus(500);
    }
});

/**
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {import('express').Request} [params.request]
 * @param {string} [params.characterAvatar]
 * @param {string} [params.groupId]
 * @param {import('../../chat-request.js').ChatContext} params.chat
 * @param {string|null} params.nodeId
 * @param {string} [params.type]
 * @param {boolean} [params.isImpersonate]
 * @param {boolean} [params.isContinue]
 * @param {boolean} [params.isSwipe]
 * @param {string} [params.userMessageText]
 * @param {object} [params.userMessageExtra]
 * @param {import('../../page-writes.js').QuietPrompt} [params.quiet]
 * @param {boolean} [params.skipWorldInfoAndNote] Omit lorebook entries and the author's note.
 * @param {boolean} [params.forceName2] Start the reply line with `name2`.
 * @param {boolean} [params.dryRun] Build the prompt without side effects.
 * @returns {Promise<{ params: object, prompt: string, backend: {type: string, serverUrl: string, model: string|undefined, secretId: string|undefined}, stream: boolean, anchorNodeId: string|null, anchorContent: object|null, activations: import('../../world-info/activation-record.js').ActivationRecord|null, tokenizerIdentity: string|null, tokenCountRows: import('../../token-count-store.js').PendingTokenRows, name1: string, name2: string, warnings: object[], itemize: () => Promise<import('../../prompt-itemization.js').PromptItemization> }>}
 */
export async function buildRawActionTextCompletionRequest(directories, {
    request, characterAvatar, groupId, chat, nodeId,
    type = 'normal', isImpersonate = false, isContinue = false, isSwipe = false, userMessageText, userMessageExtra,
    tokenizerOptions = {}, quiet = {}, responseLength, dryRun = false, skipWorldInfoAndNote = false, forceName2 = false,
} = {}) {
    if (!characterAvatar && !groupId) {
        throw new Error('character_avatar or group_id is required');
    }
    if (nodeId === undefined) {
        throw new Error('node_id is required (pass null explicitly for a brand-new, empty conversation)');
    }

    const settingsContext = await settingsContextOf(directories, { avatar: characterAvatar, groupId, chat, nodeId });
    const backend = resolveTextGenBackend(directories, settingsContext);

    if (characterAvatar) {
        let raw;
        try {
            raw = await readCardContent(directories, characterAvatar);
        } catch (error) {
            if (isDamage(error)) throw error; // the rest are treated as not-found below, matching resolveSpeakers()'s convention
        }
        if (raw === undefined) {
            throw new Error(`Character not found: ${characterAvatar}`);
        }
    }
    if (groupId) {
        const group = (await getGroupsByIds(directories, [groupId]))[groupId];
        if (!group) {
            throw new Error(`Group not found: ${groupId}`);
        }
    }

    let anchorNodeId = null;
    if (nodeId !== null) {
        if (!await chat.store.chats.messageOf(chat.tree, nodeId)) {
            throw new Error(`Chat node not found: ${nodeId}`);
        }
        anchorNodeId = nodeId;
    }

    const { textgenerationwebui_settings: textgenSettings = {} } = readSettingsFor(directories, settingsContext, ['textgenerationwebui_settings']);
    const tokenizer = await textgenTokenizer(directories, { request, backend, settingsContext, tokenizerOptions });
    const { encodeTokens, countTokens, countPromptTokens, llamaCppProps } = tokenizer;
    // The templates the model gives are read with the settings below, so its chat template must be known first. Not
    // asked again if the tokenizer asked /props for this request (`props` null: it failed).
    if (llamaCppProps.props === undefined) await learnChatTemplate(directories, backend);
    else if (llamaCppProps.props) rememberChatTemplate(backend, /** @type {any} */ (llamaCppProps.props).chat_template);

    const orchestratorInput = await resolveTextCompletionGenerationInput(directories, {
        avatar: characterAvatar, groupId, chatContext: chat, nodeId,
        type, isImpersonate, isContinue, isSwipe, userMessageText, userMessageExtra, skipWorldInfoAndNote, forceName2,
        countTokens, encodeTokens, countPromptTokens, amountGen: responseLength, macroExtras: { ...textCompletionQuietInput(quiet), isDryRun: dryRun },
    });

    if (nodeId === null) {
        if (orchestratorInput.chatResolutionAmbiguous) {
            throw new Error('node_id is required: this chat is not at its start - pass the node_id of the message to generate from (null is only valid in a new chat)');
        }
        anchorNodeId = orchestratorInput.resolvedNodeId;
    }

    if ((isContinue || isSwipe) && orchestratorInput.chat.length === 0) {
        throw new Error('Cannot continue/swipe an empty chat.');
    }

    const assembled = await buildTextCompletionPrompt(orchestratorInput);

    const anchorContent = orchestratorInput.chat.length > 0 ? orchestratorInput.chat[orchestratorInput.chat.length - 1] : null;

    return {
        params: assembled.generate_data, prompt: assembled.combinedPrompt, backend, anchorNodeId, anchorContent, activations: assembled.activations, tokenizerIdentity: tokenizer.identity,
        stream: Boolean(textgenSettings.streaming) && type !== 'quiet',
        model: backend.model
            ?? (llamaCppProps.props ? llamaCppPropsModelName(llamaCppProps.props) : undefined)
            ?? lookupBackendModel({ api: 'textgenerationwebui', type: backend.type, url: backend.serverUrl, directories, secretId: backend.secretId }),
        tokenCountRows: tokenizer.pending,
        name1: orchestratorInput.name1, name2: orchestratorInput.name2,
        warnings: tokenizer.warnings(assembled.droppedEntries),
        itemize: async () => ({ ...(await assembled.itemize()), tokenizer: tokenizer.describe() }),
        countText: tokenizer.countTokens,
    };
}

/**
 * Tokenizer for a text generation backend's prompts.
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {import('express').Request} [params.request]
 * @param {{ type: string, serverUrl: string, model: string|undefined }} params.backend
 * @param {import('../../settings-reads.js').SettingsContext} params.settingsContext
 * @param {object} [params.tokenizerOptions]
 */
export async function textgenTokenizer(directories, { request, backend, settingsContext, tokenizerOptions = {} }) {
    const tokenizerState = /** @type {import('../../tokenizer-resolve.js').TokenizerState} */ (tokenizerStateFor(directories, settingsContext, 'textgenerationwebui'));
    const llamaCppProps = createLlamaCppPropsCheck({ reuse: false });
    const resolvedTokenizer = await resolveTokenizer(tokenizerState, { directories, llamaCppProps });
    const identity = await tokenizerIdentity(resolvedTokenizer, { textgenApiType: backend.type, llamaCppProps: llamaCppProps.props });
    const tokenizerOutcome = createTokenizerOutcome();
    const encodeOptions = {
        request, textgenBaseUrl: backend.serverUrl, textgenModel: backend.model, textgenApiType: backend.type,
        ...tokenizerOptions, outcome: tokenizerOutcome,
    };
    const storedCounter = createStoredCounter({
        resolved: resolvedTokenizer, identity, directories, encodeOptions,
        tokenizerConnection: { textgenApiType: backend.type, llamaCppProps: llamaCppProps.props },
    });
    return {
        encodeTokens: storedCounter.encodeText, countTokens: storedCounter.countText, countPromptTokens: storedCounter.countPromptText,
        identity, llamaCppProps, pending: storedCounter.pending,
        warnings: (/** @type {string[]} */ dropped) => sendTokenizerWarnings(tokenizerState, resolvedTokenizer, tokenizerOutcome, dropped),
        describe: () => describeTokenizer(tokenizerState, resolvedTokenizer, tokenizerOutcome),
    };
}

/**
 * Request for `prompt` alone (no chat) against the stored text generation backend.
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {import('express').Request} [params.request]
 * @param {import('../../settings-reads.js').SettingsContext} params.settingsContext
 * @param {string} params.prompt
 * @param {import('../../name-substitution.js').NameContext} params.macroContext
 * @param {number} [params.responseLength]
 * @returns {Promise<{ body: Record<string, any>, tokenCountRows: import('../../token-count-store.js').PendingTokenRows }>}
 */
export async function textgenRawRequest(directories, { request, settingsContext, prompt, macroContext, responseLength }) {
    const backend = resolveTextGenBackend(directories, settingsContext);
    const tokenizer = await textgenTokenizer(directories, { request, backend, settingsContext });
    const connection = readTextCompletionConnection(directories, settingsContext, 'textgenerationwebui', responseLength);
    const { generate_data } = await createTextCompletionParameters(connection, {
        prompt, type: 'quiet', name1: String(macroContext.name1 ?? ''), name2: String(macroContext.name2 ?? ''), isGroup: Boolean(macroContext.isGroup),
        groupMemberNames: macroContext.groupMembers ?? [], macroContext, encodeTokens: tokenizer.encodeTokens,
    });
    return { body: { ...generate_data, prompt, stream: false, api_type: backend.type, api_server: backend.serverUrl, secret_id: backend.secretId }, tokenCountRows: tokenizer.pending };
}

/**
 * Text completion generation, from a stored chat turn (`node_id`) or from a prompt in the request body.
 */
export const generateTextCompletion = withGenerationStop(async function (request, response) {
    if (!request.body) return response.sendStatus(400);

    let pendingAssistantPersist = response.locals.unstoredReply ?? null;

    /** @type {Array<{kind: string, key: string, message: string, entries?: string[]}>} */
    const warnings = [];

    /** @type {import('../../token-count-store.js').PendingTokenRows | null} */
    let tokenCountRows = null;
    const storeTokenCountRows = () => {
        if (!tokenCountRows) return;
        const rows = tokenCountRows;
        Promise.resolve(pendingAssistantPersist?.itemization).catch(() => {})
            .then(() => writeBack(request.user.directories, rows))
            .catch(error => console.error('Failed to store token counts:', error));
    };

    try {
        if (request.body.owner_id && (request.body.character_avatar || request.body.group_id)) {
            const {
                character_avatar: characterAvatar, group_id: groupId, type = 'normal',
            } = request.body;
            const isImpersonate = type === 'impersonate';
            const isContinue = type === 'continue';
            const isSwipe = type === 'swipe' || type === 'regenerate';

            const directories = request.user.directories;
            const chat = await chatContext(request, { avatar: characterAvatar, group: groupId });
            if (!chat) {
                return response.status(400).send({ error: true, message: groupId ? `Group not found: ${groupId}` : `Character not found: ${characterAvatar}` });
            }
            const turn = await generateTurnOf(response, chat, request.body);
            if (!turn) return;
            const { nodeId, userMessageText, userMessageExtra, quiet, responseLength, skipWorldInfoAndNote, forceName2 } = turn;

            /** @type {Awaited<ReturnType<typeof buildRawActionTextCompletionRequest>>} */
            let built;
            try {
                built = await buildRawActionTextCompletionRequest(directories, {
                    request, characterAvatar, groupId, chat, nodeId,
                    type, isImpersonate, isContinue, isSwipe, userMessageText, userMessageExtra, quiet, responseLength, skipWorldInfoAndNote, forceName2,
                });
            } catch (error) {
                console.error('Failed to build raw-action text completion request:', error);
                return response.status(400).send({ error: true, message: await promptFailure(directories, error) });
            }
            warnings.push(...built.warnings);
            tokenCountRows = built.tokenCountRows;

            const skipPersistence = isImpersonate || type === 'quiet';
            let replyAnchorNodeId = built.anchorNodeId;
            const userMessage = turn.userMessage;
            if (!skipPersistence && typeof userMessageText === 'string') {
                const userNodeId = await storeUserMessage(response, {
                    chat, anchorNodeId: built.anchorNodeId, ref: request.body.user_message_ref,
                    message: userMessage,
                });
                if (!userNodeId) return;
                replyAnchorNodeId = userNodeId;
            }

            const continuesUserMessage = isContinue && replyAnchorNodeId !== built.anchorNodeId;
            if (!skipPersistence) {
                pendingAssistantPersist = {
                    chat, anchorNodeId: replyAnchorNodeId, name2: built.name2,
                    isSwipe, isContinue, anchorContent: continuesUserMessage ? userMessage : built.anchorContent,
                    activations: built.activations,
                    sentNodeId: replyAnchorNodeId !== built.anchorNodeId ? replyAnchorNodeId : null,
                    warnings,
                    generationStop: response.locals.generationStop,
                    itemization: startItemizing(built.itemize),
                    countText: built.countText,
                    finish: await readReplyFinishSettings(request.user.directories, {
                        mainApi: 'textgenerationwebui', source: built.backend.type, avatar: characterAvatar, groupId, name1: built.name1, name2: built.name2,
                        model: built.model,
                    }),
                };
                chat.session.actor();
            } else {
                pendingAssistantPersist = unstoredReply(await readReasoningFormat(request.user.directories, { avatar: characterAvatar, groupId }));
            }

            request.body = { ...built.params, stream: built.stream, api_type: built.backend.type, api_server: built.backend.serverUrl, secret_id: built.backend.secretId };
        }

        if (!request.body.api_type) {
            const backend = resolveTextGenBackend(request.user.directories);
            request.body.api_type = backend.type;
            request.body.api_server = backend.serverUrl;
            request.body.secret_id = backend.secretId;
            if (backend.model !== undefined) {
                request.body.model = backend.model;
            }
        }

        if (request.body.api_server.indexOf('localhost') !== -1) {
            request.body.api_server = request.body.api_server.replace('localhost', '127.0.0.1');
        }

        const apiType = request.body.api_type;
        const baseUrl = request.body.api_server;

        const controller = stoppableController(response);
        if (request.body.api_type === TEXTGEN_TYPES.KOBOLDCPP) {
            onGenerationStop(response, () => abortKoboldCppRequest(request, trimV1(baseUrl)));
        }
        request.socket.removeAllListeners('close');
        request.socket.on('close', async function () {
            if (isStoredReply(pendingAssistantPersist)) return;

            if (request.body.api_type === TEXTGEN_TYPES.KOBOLDCPP && !response.writableEnded) {
                await abortKoboldCppRequest(request, trimV1(baseUrl));
            }

            controller.abort();
        });

        let url = trimV1(baseUrl);

        switch (request.body.api_type) {
            case TEXTGEN_TYPES.GENERIC:
            case TEXTGEN_TYPES.VLLM:
            case TEXTGEN_TYPES.FEATHERLESS:
            case TEXTGEN_TYPES.APHRODITE:
            case TEXTGEN_TYPES.OOBA:
            case TEXTGEN_TYPES.TABBY:
            case TEXTGEN_TYPES.KOBOLDCPP:
            case TEXTGEN_TYPES.TOGETHERAI:
            case TEXTGEN_TYPES.INFERMATICAI:
            case TEXTGEN_TYPES.HUGGINGFACE:
                url += '/v1/completions';
                break;
            case TEXTGEN_TYPES.DREAMGEN:
                url += '/api/openai/v1/completions';
                break;
            case TEXTGEN_TYPES.MANCER:
                url += '/oai/v1/completions';
                break;
            case TEXTGEN_TYPES.LLAMACPP:
                url += '/completion';
                break;
            case TEXTGEN_TYPES.OLLAMA:
                url += '/api/generate';
                break;
            case TEXTGEN_TYPES.OPENROUTER:
                url += '/v1/chat/completions';
                break;
        }

        const args = {
            method: 'POST',
            body: JSON.stringify(request.body),
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
        };

        setAdditionalHeaders(request, args, baseUrl);

        if (request.body.api_type === TEXTGEN_TYPES.TOGETHERAI) {
            request.body = pickKeys(request.body, TOGETHERAI_KEYS);
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.INFERMATICAI) {
            request.body = pickKeys(request.body, INFERMATICAI_KEYS);
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.FEATHERLESS) {
            request.body = pickKeys(request.body, FEATHERLESS_KEYS);
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.DREAMGEN) {
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.GENERIC) {
            request.body = pickKeys(request.body, OPENAI_KEYS);
            if (Array.isArray(request.body.stop)) { request.body.stop = request.body.stop.slice(0, 4); }
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.OPENROUTER) {
            if (Array.isArray(request.body.provider) && request.body.provider.length > 0) {
                request.body.provider = {
                    allow_fallbacks: request.body.allow_fallbacks ?? true,
                    order: request.body.provider,
                };
            } else {
                delete request.body.provider;
            }

            if (Array.isArray(request.body.quantizations) && request.body.quantizations.length > 0) {
                request.body.provider ??= {};
                request.body.provider.quantizations = request.body.quantizations;
            }

            request.body = pickKeys(request.body, OPENROUTER_KEYS);
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.VLLM) {
            request.body = pickKeys(request.body, VLLM_KEYS);
            args.body = JSON.stringify(request.body);
        }

        if (request.body.api_type === TEXTGEN_TYPES.OLLAMA) {
            const keepAlive = Number(getConfigValue('ollama.keepAlive', -1, 'number'));
            const numBatch = Number(getConfigValue('ollama.batchSize', -1, 'number'));
            if (numBatch > 0) {
                request.body.num_batch = numBatch;
            }
            args.body = JSON.stringify({
                model: request.body.model,
                prompt: request.body.prompt,
                stream: request.body.stream ?? false,
                keep_alive: keepAlive,
                raw: true,
                options: pickKeys(request.body, OLLAMA_KEYS),
            });
        }

        if (request.body.api_type === TEXTGEN_TYPES.OLLAMA && request.body.stream) {
            const stream = await fetchOutgoing(url, args);
            storeTokenCountRows();
            await parseOllamaStream(stream, request, response, pendingAssistantPersist, warnings);
        } else if (request.body.stream) {
            const completionsStream = await fetchOutgoing(url, args);
            storeTokenCountRows();
            if (request.body.api_type === TEXTGEN_TYPES.LLAMACPP) {
                await pipeLlamaCppCompactStream(completionsStream, response, pendingAssistantPersist, warnings, Math.max(1, Number(request.body.n) || 1));
            } else if (request.body.api_type === TEXTGEN_TYPES.OPENROUTER) {
                await forwardAndPersistCompactStream(completionsStream, response, pendingAssistantPersist, json => json?.choices?.[0]?.delta?.content, null, warnings);
            } else {
                await forwardAndPersistCompactStream(completionsStream, response, pendingAssistantPersist, json => json?.choices?.[0]?.text, null, warnings);
            }
        } else {
            const completionsReply = await fetchOutgoing(url, args);
            storeTokenCountRows();

            if (completionsReply.ok) {
                /** @type {any} */
                const answered = await completionsReply.json();
                // llama.cpp returns `n` choices as an array, which can't carry the stored messages: reply with the
                // first; the others are stored as its alternatives.
                /** @type {any} */
                const data = pendingAssistantPersist && Array.isArray(answered) ? { ...answered[0] } : answered;

                // Map InfermaticAI response to OAI completions format
                if (apiType === TEXTGEN_TYPES.INFERMATICAI) {
                    data.choices = (data?.choices || []).map(choice => ({ text: choice?.message?.content || choice.text, logprobs: choice?.logprobs, index: choice?.index }));
                }

                if (pendingAssistantPersist) {
                    const generatedText = replyTextAsPageShows(data, 'textgenerationwebui');
                    if (generatedText === null && !isUnstoredReply(pendingAssistantPersist)) {
                        warnings.push(unreadableReplyWarning(data, `textgenerationwebui|${apiType}`));
                    }
                    await answerReply(data, pendingAssistantPersist, generatedText ?? '', { data: answered }, { data, logprobs: answerLogprobs(data, { mainApi: 'textgenerationwebui', type: apiType }) });
                }

                if (warnings.length) {
                    data.warnings = warnings;
                }

                return response.send(withStoredMessages(data, response));
            } else {
                const text = await completionsReply.text();
                const errorBody = { error: true, status: completionsReply.status, response: text };

                return !response.headersSent
                    ? response.send(errorBody)
                    : response.end();
            }
        }
    } catch (error) {
        const status = error?.status ?? error?.code ?? 'UNKNOWN';
        const text = error?.error ?? error?.statusText ?? error?.message ?? 'Unknown error on /generate endpoint';
        let value = { error: true, status: status, response: text };
        if (!isGenerationStopped(response)) logBackendFailure(request.body?.api_server, error, () => console.error('Endpoint error:', error));

        return !response.headersSent
            ? response.send(value)
            : response.end();
    }
});


const ollama = express.Router();

/**
 * The request connection's text completion server if its type is `type`, else none.
 * @param {import('express').Request} request
 * @param {string} type
 */
async function serverOfType(request, type) {
    const backend = textServerOf(await connectionOfRequest(request));
    return backend?.type === type && backend.serverUrl ? backend : undefined;
}

ollama.post('/download', carriedSettings('the model wasn\'t downloaded'), async function (request, response) {
    try {
        const backend = await serverOfType(request, TEXTGEN_TYPES.OLLAMA);
        if (!request.body.name || !backend) return response.sendStatus(400);

        const name = request.body.name;
        const url = String(backend.serverUrl).replace(/\/$/, '');
        console.debug('Pulling Ollama model:', name);

        const fetchResponse = await fetchOutgoing(`${url}/api/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: name,
                stream: false,
            }),
        });

        if (!fetchResponse.ok) {
            console.error('Download error:', fetchResponse.status, fetchResponse.statusText);
            return response.status(500).send({ error: true });
        }

        return response.send({ ok: true });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

const tabby = express.Router();

// Fields of TabbyAPI's `DownloadRequest`.
const TABBY_DOWNLOAD_FIELDS = ['repo_id', 'repo_type', 'folder_name', 'revision', 'token', 'include', 'exclude', 'chunk_limit', 'timeout'];

tabby.post('/download', carriedSettings('the model wasn\'t downloaded'), async function (request, response) {
    try {
        const backend = await serverOfType(request, TEXTGEN_TYPES.TABBY);
        if (!backend) return response.sendStatus(400);
        const baseUrl = String(backend.serverUrl).replace(/\/$/, '');

        const args = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.fromEntries(TABBY_DOWNLOAD_FIELDS.filter(name => request.body[name] !== undefined).map(name => [name, request.body[name]]))),
        };

        setAdditionalHeadersByType(args.headers, backend.type, baseUrl, request.user.directories, backend.secretId);

        // Check key permissions
        const permissionResponse = await fetchOutgoing(`${baseUrl}/v1/auth/permission`, {
            headers: args.headers,
        });

        if (permissionResponse.ok) {
            /** @type {any} */
            const permissionJson = await permissionResponse.json();

            if (permissionJson.permission !== 'admin') {
                return response.status(403).send({ error: true });
            }
        } else {
            console.error('API Permission error:', permissionResponse.status, permissionResponse.statusText);
            return response.status(500).send({ error: true });
        }

        const fetchResponse = await fetchOutgoing(`${baseUrl}/v1/download`, args);

        if (!fetchResponse.ok) {
            console.error('Download error:', fetchResponse.status, fetchResponse.statusText);
            return response.status(500).send({ error: true });
        }

        return response.send({ ok: true });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.use('/ollama', ollama);
router.use('/tabby', tabby);
