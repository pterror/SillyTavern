import { getRequestHeaders } from './request-headers.js';
import { beginServerGeneration, endServerGeneration, streamServerGeneration, takeStopResult } from './generation-stop.js';
import { CompactStreamDecoder, ResumableCompactStreamReader } from './llamacpp-compact-stream.js';
import { reportStored, reportStoredHeader } from './stored-report.js';
import { showTokenizerWarnings } from './tokenizer-notices.js';
import { renderTemplateAsync } from './templates.js';
import { Popup } from './popup.js';
import { t } from './i18n.js';
import { event_types, eventSource } from './events.js';

const GENERATE_URL = '/api/generation/generate';

/**
 * @typedef {object} StreamedReply
 * @property {string} text
 * @property {string[]} swipes
 * @property {import('./logprobs.js').TokenLogprobs|null} logprobs
 * @property {any[]} toolCalls
 * @property {{ reasoning: string, reply?: ReplyAnswer, stored?: unknown, toolCallHandoff: any, toolCallAborted: boolean, workerName?: string }} state
 */

/**
 * @typedef {object} ReplyAnswer The server's `reply` object. Same shape in a whole response, the stream's `reply`
 *   control frame, and the stop and re-store responses.
 * @property {string} [node_id] Absent when the server doesn't store the reply (impersonate, quiet, raw generation);
 *   `mes` then already has reasoning split out.
 * @property {string} mes
 * @property {Record<string, any>} extra
 * @property {import('./llamacpp-compact-stream.js').StoredAlternative[]} [alternatives] Other generated choices.
 * @property {import('./macro-values.js').ScopeValues[]} [macro_values] For the carried messages and the sent message.
 * @property {import('./chat-links.js').ChatLinks} [links] For the carried messages and the sent message.
 * @property {{ below: string | null, messages: Record<string, any>[] }} [shown] Input to `takeShownLine`.
 */

/**
 * @typedef {object} Generated Raw output parsed from the backend response.
 * @property {string} text
 * @property {string} reasoning Backend-native reasoning, separate from any reasoning block inside `text`.
 * @property {string | null} signature Backend signature of `reasoning`.
 * @property {(import('./logprobs.js').TokenLogprobs | null)[] | null} logprobs Per token.
 * @property {string} [title] Horde only: worker name.
 */

/**
 * @typedef {object} WholeReply A non-streamed response body, or a stream collected by `wholeReplyOf`.
 * @property {Generated} [generated]
 * @property {ReplyAnswer} [reply]
 */

/**
 * @typedef {object} SentGeneration
 * @property {string} connection The server's `main_api` for this generation.
 * @property {(() => AsyncGenerator<StreamedReply, void, void>) | null} stream Set when the server streams.
 * @property {any} data Non-streamed body: a `WholeReply`, `pending_tool_calls`, or `aborted`.
 * @property {string} generationId
 * @property {any} settingsSaved Parsed `X-ST-Settings-Saved` header, or null.
 * @property {Turn | null} turn Null where nobody replies.
 */

/**
 * @typedef {object} Turn One reply of a round.
 * @property {string} round
 * @property {number} n
 * @property {string} type
 * @property {{ avatar: string, name: string }} speaker
 * @property {boolean} last Whether no other can follow it.
 */

/**
 * @param {any} body
 * @returns {string}
 */
function errorMessageOf(body) {
    const error = body?.error ?? body?.detail?.error;
    const message = typeof error === 'string' ? error : (error?.message || error?.code || error?.type);
    return String(message || body?.message || body?.response || t`Unknown error`);
}

/**
 * @param {Response} response
 * @param {string} name of a header holding URI-encoded JSON
 * @returns {any} null without it
 */
function jsonHeader(response, name) {
    const header = response.headers.get(name);
    if (!header) return null;
    try {
        return JSON.parse(decodeURIComponent(header));
    } catch {
        return null;
    }
}

/**
 * Parses the `X-ST-Settings-Saved` header.
 * @param {Response} response
 * @returns {any}
 */
export const settingsSavedOf = response => jsonHeader(response, 'X-ST-Settings-Saved');

/**
 * Shows quota and moderation details from an error body, then throws `{ error: { message } }`.
 * @param {any} body
 * @param {any} [settingsSaved]
 * @returns {never}
 */
function failWith(body, settingsSaved = null) {
    if (body?.quota_error) {
        renderTemplateAsync('quotaError').then((html) => Popup.show.text('Quota Error', html));
    }
    const message = errorMessageOf(body);
    if (message.includes('requires moderation')) {
        const reasons = `Reasons: ${body?.error?.metadata?.reasons?.join(', ') ?? '(N/A)'}`;
        toastr.info(body?.error?.metadata?.flagged_input ?? '(N/A)', reasons, { timeOut: 10000 });
    }
    throw { error: { message }, settings_saved: settingsSaved, ...(body?.settings_not_saved ? { settings_conflict: body.conflictingKeys ?? null } : {}) };
}

/**
 * @param {Response} response
 * @returns {() => AsyncGenerator<StreamedReply, void, void>}
 */
function streamOf(response) {
    const reader = new ResumableCompactStreamReader(response, '/api/generation/generate/resume', getRequestHeaders);
    return async function* streamData() {
        const decoder = new CompactStreamDecoder();
        let text = '';
        /** @type {string[]} */
        const swipes = [];
        /** @type {StreamedReply['state']} */
        const state = { reasoning: '', toolCallHandoff: null, toolCallAborted: false };
        let index = 0;
        /** @type {import('./logprobs.js').TokenLogprobs | null} */
        let probabilities = null;
        while (true) {
            const { done, value } = await reader.read();
            const events = done ? decoder.flush() : (value?.length ? decoder.push(value) : []);
            /** @type {import('./logprobs.js').TokenLogprobs|null} */
            let logprobs = null;
            for (const event of events) {
                if ('index' in event) {
                    index = event.index;
                } else if ('probabilities' in event) {
                    probabilities = event.probabilities;
                } else if ('content' in event) {
                    if (index > 0) {
                        swipes[index - 1] = (swipes[index - 1] ?? '') + event.content;
                    } else {
                        text += event.content;
                        logprobs = probabilities;
                    }
                    probabilities = null;
                } else if ('reasoning' in event) {
                    state.reasoning += event.reasoning;
                } else if ('control' in event) {
                    const control = event.control;
                    if (typeof control?.reply?.mes === 'string') state.reply = control.reply;
                    if (control?.prompt_summary) {
                        await eventSource.emit(event_types.GENERATION_PROMPT, control.prompt_summary);
                    }
                    if (control?.stored) {
                        state.stored = control.stored;
                        reportStored(control.stored);
                    } else if (control?.tool_call_handoff) {
                        state.toolCallHandoff = control.tool_call_handoff;
                    } else if (control?.tool_call_aborted) {
                        state.toolCallAborted = true;
                    } else if (control?.worker_name) {
                        state.workerName = `Generated by Horde worker: ${control.worker_name} [${control.model}]`;
                    } else if (control?.warnings) {
                        showTokenizerWarnings(control.warnings);
                    } else if (control?.error) {
                        failWith(control);
                    }
                }
            }
            if (events.length) yield { text, swipes, logprobs, toolCalls: [], state };
            if (done) return;
        }
    };
}

/**
 * POSTs a generation request. The server builds the prompt and picks the backend; the reply comes back streamed
 * (compact-v1) or whole.
 * @param {object} body Chat, position, turn type, and client-only state.
 * @param {AbortSignal} signal
 * @param {string} [url] Raw generation route, which replies to given text instead of the chat.
 * @returns {Promise<SentGeneration>}
 */
export async function sendGeneration(body, signal, url = GENERATE_URL) {
    const generationId = beginServerGeneration();
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: { ...getRequestHeaders(), 'X-Generation-Id': generationId },
            cache: 'no-cache',
            body: JSON.stringify(body),
            signal,
        });
    } catch (error) {
        endServerGeneration(generationId);
        takeInStoppedReply(generationId);
        throw error;
    }
    return answerOf(response, generationId);
}

/**
 * Waits for turn `n` of a round and reads it from its start.
 * @param {string} round
 * @param {number} n
 * @param {AbortSignal} signal
 * @returns {Promise<SentGeneration | null>} null when the round ended before it
 */
export async function nextTurnOf(round, n, signal) {
    const response = await fetch(`/api/generation/round/${encodeURIComponent(round)}/${n}`, { headers: getRequestHeaders(), cache: 'no-cache', signal });
    if (response.status === 204 || response.status === 404) return null;
    return answerOf(response, beginServerGeneration(response.headers.get('X-Generation-Id') ?? undefined));
}

/**
 * @param {Response} response
 * @param {string} generationId
 * @returns {Promise<SentGeneration>}
 */
async function answerOf(response, generationId) {
    reportStoredHeader(response);
    const turn = jsonHeader(response, 'X-ST-Turn');
    const connection = response.headers.get('X-ST-Connection') ?? '';
    const settingsSaved = settingsSavedOf(response);
    if (response.ok && response.headers.get('X-ST-Stream-Format') === 'compact-v1') {
        streamServerGeneration(generationId);
        return { connection, stream: streamOf(response), data: null, generationId, settingsSaved, turn };
    }
    try {
        const data = await response.json().catch(() => ({ error: { message: response.statusText } }));
        reportStored(data?.stored);
        if (!response.ok || data?.error) failWith(data, settingsSaved);
        if (data?.prompt_summary) await eventSource.emit(event_types.GENERATION_PROMPT, data.prompt_summary);
        showTokenizerWarnings(data.warnings);
        return { connection, stream: null, data, generationId, settingsSaved, turn };
    } catch (error) {
        takeInStoppedReply(generationId);
        throw error;
    } finally {
        endServerGeneration(generationId);
    }
}

/** @type {(stop: import('./generation-stop.js').StopResult|null) => void} */
let onStoppedReplyStored = () => { };

/**
 * @param {(stop: import('./generation-stop.js').StopResult|null) => void} handler
 */
export function onStoppedReply(handler) {
    onStoppedReplyStored = handler;
}

/**
 * @param {string} generationId or a round's id
 */
export function takeInStoppedReply(generationId) {
    takeStopResult(generationId)?.then(stop => onStoppedReplyStored(stop));
}

/**
 * @param {WholeReply} whole Reply of a structured-output generation.
 * @param {{ returnInvalidJson?: boolean }} [options]
 * @returns {string} Normalized JSON. Invalid JSON yields the raw text if `returnInvalidJson`, else `{}`.
 */
export function replyJson(whole, { returnInvalidJson = false } = {}) {
    const text = whole?.reply?.mes ?? whole?.generated?.text ?? '';
    try {
        return JSON.stringify(JSON.parse(text) ?? {});
    } catch {
        return returnInvalidJson ? text : '{}';
    }
}

/**
 * Drains a stream into a `WholeReply`, for turns not rendered while streaming.
 * @param {() => AsyncGenerator<StreamedReply, void, void>} stream
 * @returns {Promise<WholeReply>}
 */
export async function wholeReplyOf(stream) {
    /** @type {StreamedReply|null} */
    let last = null;
    for await (const part of stream()) last = part;
    return {
        generated: {
            text: last?.text ?? '',
            reasoning: last?.state.reasoning ?? '',
            signature: null,
            logprobs: null,
            ...(last?.state.workerName ? { title: last.state.workerName } : {}),
        },
        ...(last?.state.reply ? { reply: last.state.reply } : {}),
    };
}
