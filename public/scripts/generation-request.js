import { getRequestHeaders } from './request-headers.js';
import { CompactStreamDecoder, ResumableCompactStreamReader } from './llamacpp-compact-stream.js';
import { showTokenizerWarnings } from './tokenizer-notices.js';
import { renderTemplateAsync } from './templates.js';
import { Popup } from './popup.js';
import { t } from './i18n.js';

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
 * @returns {Promise<string>}
 */
async function streamedText(response) {
    const reader = new ResumableCompactStreamReader(response, '/api/generation/generate/resume', getRequestHeaders);
    const decoder = new CompactStreamDecoder();
    let text = '';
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
                const { control } = event;
                if (control?.warnings) showTokenizerWarnings(control.warnings);
                else if (control?.error) failWith(control);
            }
        }
        if (done) return text;
    }
}

/**
 * Asks the selected connection for a reply to given text.
 * @param {object} body of `/api/generation/raw`
 * @returns {Promise<string>}
 */
export async function generatedText(body) {
    const response = await fetch('/api/generation/raw', {
        method: 'POST',
        headers: getRequestHeaders(),
        cache: 'no-cache',
        body: JSON.stringify(body),
    });
    if (response.ok && response.headers.get('X-ST-Stream-Format') === 'compact-v1') return streamedText(response);
    const data = await response.json().catch(() => ({ error: { message: response.statusText } }));
    if (!response.ok || data?.error) failWith(data);
    showTokenizerWarnings(data.warnings);
    return data.generated?.text ?? '';
}
