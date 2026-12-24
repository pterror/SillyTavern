import express from 'express';

import { delay } from '../../util.js';
import { promptFailure } from '../../damaged.js';
import { getOverrideHeaders } from '../../additional-headers.js';
import { connectionOfRequest, settingsContextOf } from '../../settings-reads.js';
import { carriedSettings } from '../settings.js';
import { connectionFor, koboldApiOf } from '../../connection.js';
import { resolveTokenizer, createTokenizerOutcome, sendTokenizerWarnings, describeTokenizer, tokenizerIdentity } from '../../tokenizer-resolve.js';
import { createStoredCounter, writeBack } from '../../token-count-store.js';
import { fetchKoboldStatus, koboldCanUseTokenization, koboldFlagsFor, koboldFlagsOf, lookupBackendModel, rememberKoboldFlags, rememberRemoteTokenization } from '../../backend-status.js';
import { readTextCompletionConnection, resolveTextCompletionGenerationInput } from '../../text-completion-generation-input.js';
import { createTextCompletionParameters } from '../../text-completion-parameters.js';
import { tokenizerStateFor } from '../../connection-counts.js';
import { buildTextCompletionPrompt } from '../../prompt/text-prompt.js';
import { textCompletionQuietInput } from '../../page-writes.js';
import { withStoredMessages } from '../../stored-messages.js';
import { answerReply } from '../../assistant-reply-persist.js';
import { anchorOf, isChatTurn, openReplyTurn, pendingReplyOf } from '../../reply-turn.js';
import { withGenerationStop } from '../../generation-stop.js';
import { forwardAndPersistCompactStream } from './text-completions.js';
import { fetchOutgoing } from '../../outgoing-fetch.js';
import { sendReply, statusReply } from '../../status-reply.js';

export const router = express.Router();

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
 * @param {string|null} [params.userMessagePersona]
 * @param {object} [params.macroExtras]
 * @param {boolean} [params.skipWorldInfoAndNote] Omit lorebook entries and the author's note.
 * @param {boolean} [params.forceName2] Start the reply line with `name2`.
 * @param {boolean} [params.dryRun] Build the prompt without side effects.
 * @returns {Promise<{ params: object, prompt: string, anchorNodeId: string|null, anchorContent: object|null, activations: import('../../world-info/activation-record.js').ActivationRecord|null, tokenCountRows: import('../../token-count-store.js').PendingTokenRows, name1: string, name2: string, warnings: object[], itemize: () => Promise<import('../../prompt-itemization.js').PromptItemization> }>}
 */
export async function buildRawActionKoboldRequest(directories, {
    request, characterAvatar, groupId, chat, nodeId,
    type = 'normal', isImpersonate = false, isContinue = false, isSwipe = false, userMessageText, userMessageExtra, userMessagePersona,
    tokenizerOptions = {}, macroExtras = {}, responseLength, dryRun = false, skipWorldInfoAndNote = false, forceName2 = false,
} = {}) {
    const tokenizer = await koboldTokenizer(directories, { request, settingsContext: await settingsContextOf(directories, { avatar: characterAvatar, groupId, chat, nodeId }), isHorde: Boolean(macroExtras.isHorde), tokenizerOptions });
    const { encodeTokens, countTokens, koboldFlags } = tokenizer;

    const orchestratorInput = await resolveTextCompletionGenerationInput(directories, {
        avatar: characterAvatar, groupId, mainApi: 'kobold', chatContext: chat, nodeId,
        type, isImpersonate, isContinue, isSwipe, userMessageText, userMessageExtra, userMessagePersona, skipWorldInfoAndNote, forceName2,
        countTokens, encodeTokens, amountGen: responseLength, macroExtras: { ...macroExtras, koboldFlags, isDryRun: dryRun },
    });

    const anchorNodeId = anchorOf(orchestratorInput, { nodeId, isContinue, isSwipe, messages: orchestratorInput.chat.length });

    const assembled = await buildTextCompletionPrompt(orchestratorInput);
    const anchorContent = orchestratorInput.chat.length > 0 ? orchestratorInput.chat[orchestratorInput.chat.length - 1] : null;

    return {
        params: assembled.generate_data, prompt: assembled.combinedPrompt, anchorNodeId, anchorContent, activations: assembled.activations, tokenCountRows: tokenizer.pending,
        name1: orchestratorInput.name1, name2: orchestratorInput.name2,
        warnings: tokenizer.warnings(assembled.droppedEntries),
        itemize: async () => ({ ...(await assembled.itemize()), tokenizer: tokenizer.describe() }),
        countText: tokenizer.countTokens,
    };
}

/**
 * Tokenizer for KoboldAI / Horde prompts, plus the Kobold server's `koboldFlags`.
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {import('express').Request} [params.request]
 * @param {import('../../settings-reads.js').SettingsContext} params.settingsContext
 * @param {boolean} [params.isHorde]
 * @param {object} [params.tokenizerOptions]
 */
export async function koboldTokenizer(directories, { request, settingsContext, isHorde = false, tokenizerOptions = {} }) {
    const url = koboldApiOf(connectionFor(directories, settingsContext));
    const tokenizerState = /** @type {import('../../tokenizer-resolve.js').TokenizerState} */ (tokenizerStateFor(directories, settingsContext, isHorde ? 'koboldhorde' : 'kobold'));
    const koboldFlags = isHorde ? {} : await koboldFlagsFor(url);
    const resolvedTokenizer = await resolveTokenizer(tokenizerState, { directories });
    const identity = await tokenizerIdentity(resolvedTokenizer);
    const tokenizerOutcome = createTokenizerOutcome();
    const encodeOptions = { request, koboldBaseUrl: url, ...tokenizerOptions, outcome: tokenizerOutcome };
    const storedCounter = createStoredCounter({ resolved: resolvedTokenizer, identity, directories, encodeOptions });
    return {
        encodeTokens: storedCounter.encodeText, countTokens: storedCounter.countText, koboldFlags, pending: storedCounter.pending,
        warnings: (/** @type {string[]} */ dropped) => sendTokenizerWarnings(tokenizerState, resolvedTokenizer, tokenizerOutcome, dropped),
        describe: () => describeTokenizer(tokenizerState, resolvedTokenizer, tokenizerOutcome),
    };
}

/**
 * Generation parameters for `prompt` alone (no chat) against the stored KoboldAI server or the Horde.
 * @param {import('../../users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {import('express').Request} [params.request]
 * @param {import('../../settings-reads.js').SettingsContext} params.settingsContext
 * @param {string} params.prompt
 * @param {import('../../name-substitution.js').NameContext} params.macroContext
 * @param {number} [params.responseLength]
 * @param {boolean} [params.isHorde]
 * @returns {Promise<{ params: Record<string, any>, tokenCountRows: import('../../token-count-store.js').PendingTokenRows }>}
 */
export async function koboldRawParameters(directories, { request, settingsContext, prompt, macroContext, responseLength, isHorde = false }) {
    const tokenizer = await koboldTokenizer(directories, { request, settingsContext, isHorde });
    const connection = readTextCompletionConnection(directories, settingsContext, 'kobold', responseLength);
    const { generate_data } = await createTextCompletionParameters(connection, {
        prompt, type: 'quiet', name1: String(macroContext.name1 ?? ''), name2: String(macroContext.name2 ?? ''), severalPresent: Boolean(macroContext.severalPresent),
        presentNames: macroContext.presentNames ?? [], macroContext, encodeTokens: tokenizer.encodeTokens, koboldFlags: tokenizer.koboldFlags, isHorde,
    });
    return { params: generate_data, tokenCountRows: tokenizer.pending };
}

/**
 * KoboldAI generation, from a stored chat turn (`node_id`) or from a prompt in the request body.
 */
export const generateKobold = withGenerationStop(async function (request, response_generate) {
    if (!request.body) return response_generate.sendStatus(400);

    let pendingAssistantPersist = response_generate.locals.unstoredReply ?? null;
    /** @type {Array<{kind: string, key: string, message: string, entries?: string[]}>} */
    const warnings = [];

    /** @type {import('../../token-count-store.js').PendingTokenRows | null} */
    let tokenCountRows = null;
    const storeTokenCountRows = () => {
        if (!tokenCountRows) return;
        const rows = tokenCountRows;
        tokenCountRows = null;
        Promise.resolve(pendingAssistantPersist?.itemization).catch(() => {})
            .then(() => writeBack(request.user.directories, rows))
            .catch(error => console.error('Failed to store token counts:', error));
    };

    if (isChatTurn(request.body)) {
        const { directories } = request.user;
        const turn = await openReplyTurn(request, response_generate);
        if (!turn) return;

        let built;
        try {
            built = await buildRawActionKoboldRequest(directories, { ...turn.prompt, macroExtras: textCompletionQuietInput(turn.quiet) });
        } catch (error) {
            console.error('Failed to build raw-action Kobold request:', error);
            return response_generate.status(400).send({ error: true, message: await promptFailure(directories, error) });
        }
        warnings.push(...built.warnings);
        tokenCountRows = built.tokenCountRows;

        pendingAssistantPersist = await pendingReplyOf(request, response_generate, turn, built, { mainApi: 'kobold', model: lookupBackendModel({ api: 'kobold', url: built.params?.api_server ?? '' }) }, warnings);
        if (!pendingAssistantPersist) return;

        request.body = built.params;
    }

    if (request.body.api_server.indexOf('localhost') != -1) {
        request.body.api_server = request.body.api_server.replace('localhost', '127.0.0.1');
    }

    const request_prompt = request.body.prompt;
    const controller = new AbortController();
    request.socket.removeAllListeners('close');
    request.socket.on('close', async function () {
        if (request.body.can_abort && !response_generate.writableEnded) {
            try {
                // send abort signal to koboldcpp
                const abortResponse = await fetchOutgoing(`${request.body.api_server}/extra/abort`, {
                    method: 'POST',
                });

                if (!abortResponse.ok) {
                    console.error('Error sending abort request to Kobold:', abortResponse.status);
                }
            } catch (error) {
                console.error(error);
            }
        }
        controller.abort();
    });

    let this_settings = {
        prompt: request_prompt,
        use_story: false,
        use_memory: false,
        use_authors_note: false,
        use_world_info: false,
        max_context_length: request.body.max_context_length,
        max_length: request.body.max_length,
    };

    if (!request.body.gui_settings) {
        this_settings = {
            prompt: request_prompt,
            use_story: false,
            use_memory: false,
            use_authors_note: false,
            use_world_info: false,
            max_context_length: request.body.max_context_length,
            max_length: request.body.max_length,
            rep_pen: request.body.rep_pen,
            rep_pen_range: request.body.rep_pen_range,
            rep_pen_slope: request.body.rep_pen_slope,
            temperature: request.body.temperature,
            tfs: request.body.tfs,
            top_a: request.body.top_a,
            top_k: request.body.top_k,
            top_p: request.body.top_p,
            min_p: request.body.min_p,
            typical: request.body.typical,
            sampler_order: request.body.sampler_order,
            singleline: !!request.body.singleline,
            use_default_badwordsids: request.body.use_default_badwordsids,
            mirostat: request.body.mirostat,
            mirostat_eta: request.body.mirostat_eta,
            mirostat_tau: request.body.mirostat_tau,
            grammar: request.body.grammar,
            sampler_seed: request.body.sampler_seed,
        };
        if (request.body.stop_sequence) {
            this_settings.stop_sequence = request.body.stop_sequence;
        }
    }

    const args = {
        body: JSON.stringify(this_settings),
        headers: Object.assign(
            { 'Content-Type': 'application/json' },
            getOverrideHeaders((new URL(request.body.api_server))?.host),
        ),
        signal: controller.signal,
    };

    const MAX_RETRIES = 50;
    const delayAmount = 2500;
    for (let i = 0; i < MAX_RETRIES; i++) {
        try {
            const url = request.body.streaming ? `${request.body.api_server}/extra/generate/stream` : `${request.body.api_server}/v1/generate`;
            const response = await fetchOutgoing(url, { method: 'POST', ...args });
            storeTokenCountRows();

            if (request.body.streaming) {
                await forwardAndPersistCompactStream(response, response_generate, pendingAssistantPersist, json => json?.token, null, warnings);
                return;
            } else {
                if (!response.ok) {
                    const errorText = await response.text();
                    console.warn(`Kobold returned error: ${response.status} ${response.statusText} ${errorText}`);

                    try {
                        const errorJson = JSON.parse(errorText);
                        const message = errorJson?.detail?.msg || errorText;
                        return response_generate.status(400).send({ error: { message } });
                    } catch {
                        return response_generate.status(400).send({ error: { message: errorText } });
                    }
                }

                const data = await response.json();

                if (pendingAssistantPersist) {
                    const generatedText = data?.results?.[0]?.text ?? '';
                    await answerReply(data, pendingAssistantPersist, generatedText, { data });
                }

                if (warnings.length) {
                    data.warnings = warnings;
                }

                return response_generate.send(withStoredMessages(data, response_generate));
            }
        } catch (error) {
            // response
            switch (error?.status) {
                case 403:
                case 503: // retry in case of temporary service issue, possibly caused by a queue failure?
                    console.warn(`KoboldAI is busy. Retry attempt ${i + 1} of ${MAX_RETRIES}...`);
                    await delay(delayAmount);
                    break;
                default:
                    if ('status' in error) {
                        console.error('Status Code from Kobold:', error.status);
                    }
                    return response_generate.send({ error: true });
            }
        }
    }

    console.error('Max retries exceeded. Giving up.');
    return response_generate.send({ error: true });
});


/**
 * KoboldAI status check of `connection`, as the status route answers it.
 * @param {import('../../connection.js').Connection} connection
 * @returns {Promise<import('../../status-reply.js').StatusReply>}
 */
export async function koboldStatus(connection) {
    const response = statusReply();
    if (connection.type !== 'kobold' || connection.url === '') return response.sendStatus(400).reply;
    const api_server = koboldApiOf(connection).replace('localhost', '127.0.0.1');

    const result = await fetchKoboldStatus(api_server);
    rememberRemoteTokenization('kobold', undefined, api_server, koboldCanUseTokenization(result.koboldCppVersion));
    if (result.model !== 'no_connection') rememberKoboldFlags(api_server, koboldFlagsOf(result));

    return response.send(result).reply;
}

router.post('/status', carriedSettings('the connection wasn\'t checked'), async function (request, response) {
    return sendReply(response, await koboldStatus(await connectionOfRequest(request)));
});
