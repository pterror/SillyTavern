import { getRequestHeaders } from './request-headers.js';
import { CompactStreamDecoder, ResumableCompactStreamReader } from './llamacpp-compact-stream.js';
import { showTokenizerWarnings } from './tokenizer-notices.js';
import { renderTemplateAsync } from './templates.js';
import { Popup } from './popup.js';
import { t } from './i18n.js';

const GENERATE_URL = '/api/generation/generate';

/**
 * @typedef {object} StreamedReply
 * @property {string} text
 * @property {ReplyAnswer} [reply]
 */

/**
 * @typedef {object} ReplyAnswer The server's `reply` object. Same shape in a whole response and the stream's `reply`
 *   control frame.
 * @property {string} mes With reasoning already split out.
 */

/**
 * @typedef {object} Generated Raw output parsed from the backend response.
 * @property {string} text
 */

/**
 * @typedef {object} WholeReply A non-streamed response body, or a stream collected by `wholeReplyOf`.
 * @property {Generated} [generated]
 * @property {ReplyAnswer} [reply]
 */

/**
 * @typedef {object} SentGeneration
 * @property {(() => AsyncGenerator<StreamedReply, void, void>) | null} stream Set when the server streams.
 * @property {any} data Non-streamed body: a `WholeReply`.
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
 * Shows quota and moderation details from an error body, then throws `{ error: { message } }`.
 * @param {any} body
 * @returns {never}
 */
function failWith(body) {
    if (body?.quota_error) {
        renderTemplateAsync('quotaError').then((html) => Popup.show.text('Quota Error', html));
    }
    const message = errorMessageOf(body);
    if (message.includes('requires moderation')) {
        const reasons = `Reasons: ${body?.error?.metadata?.reasons?.join(', ') ?? '(N/A)'}`;
        toastr.info(body?.error?.metadata?.flagged_input ?? '(N/A)', reasons, { timeOut: 10000 });
    }
    throw { error: { message } };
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
        /** @type {ReplyAnswer | undefined} */
        let reply;
        let index = 0;
        while (true) {
            const { done, value } = await reader.read();
            const events = done ? decoder.flush() : (value?.length ? decoder.push(value) : []);
            for (const event of events) {
                if ('index' in event) {
                    index = event.index;
                } else if ('content' in event) {
                    // Choices after the first are other versions of the reply.
                    if (index === 0) text += event.content;
                } else if ('control' in event) {
                    const control = event.control;
                    if (typeof control?.reply?.mes === 'string') reply = control.reply;
                    if (control?.warnings) {
                        showTokenizerWarnings(control.warnings);
                    } else if (control?.error) {
                        failWith(control);
                    }
                }
            }
            if (events.length) yield { text, reply };
            if (done) return;
        }
    };
}

/**
 * POSTs a generation request. The server builds the prompt and picks the backend; the reply comes back streamed
 * (compact-v1) or whole.
 * @param {object} body Chat, position, turn type, and client-only state.
 * @param {string} [url] Raw generation route, which replies to given text instead of the chat.
 * @returns {Promise<SentGeneration>}
 */
export async function sendGeneration(body, url = GENERATE_URL) {
    const response = await fetch(url, {
        method: 'POST',
        headers: getRequestHeaders(),
        cache: 'no-cache',
        body: JSON.stringify(body),
    });
    if (response.ok && response.headers.get('X-ST-Stream-Format') === 'compact-v1') return { stream: streamOf(response), data: null };
    const data = await response.json().catch(() => ({ error: { message: response.statusText } }));
    if (!response.ok || data?.error) failWith(data);
    showTokenizerWarnings(data.warnings);
    return { stream: null, data };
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
        },
        ...(last?.reply ? { reply: last.reply } : {}),
    };
}
