/** Stack probe depth limit; a result equal to it means at least this many frames were free. */
export const PROBE_FRAMES = 10000;
const OPENING_LENGTH = 200;

/**
 * @typedef {object} StreamDrawRecord
 * @property {string} at draw start, ISO 8601
 * @property {number} messageId
 * @property {number} stackFramesFree at draw start, capped at `probeFrames`
 * @property {number} probeFrames
 * @property {number} textLength
 * @property {string} textOpening first OPENING_LENGTH characters
 */

/**
 * @param {number} [limit]
 * @returns {number} minimal frames that fit on the stack above the caller, capped at `limit`
 */
export function stackFramesFree(limit = PROBE_FRAMES) {
    let depth = 0;
    const down = () => {
        depth++;
        if (depth < limit) down();
    };
    try {
        down();
    } catch {
        return depth;
    }
    return depth;
}

/**
 * @param {unknown} error
 * @returns {boolean} true for a RangeError or Firefox's InternalError "too much recursion"
 */
function isStackOverflow(error) {
    if (error instanceof RangeError) return true;
    const { name, message } = /** @type {{ name?: unknown, message?: unknown }} */ (error ?? {});
    return name === 'InternalError' || /too much recursion/i.test(String(message ?? ''));
}

/**
 * @param {number} messageId
 * @param {string} text
 * @returns {StreamDrawRecord}
 */
function drawBegins(messageId, text) {
    return {
        at: new Date().toISOString(),
        messageId,
        stackFramesFree: stackFramesFree(),
        probeFrames: PROBE_FRAMES,
        textLength: text.length,
        textOpening: text.slice(0, OPENING_LENGTH),
    };
}

/**
 * @param {StreamDrawRecord} record
 * @param {unknown} error
 * @returns {string}
 */
function overflowReport(record, error) {
    const { name, message, stack } = /** @type {{ name?: unknown, message?: unknown, stack?: unknown }} */ (error ?? {});
    return JSON.stringify({
        report: 'SillyTavern stream draw ran out of stack',
        userAgent: navigator.userAgent,
        draw: record,
        stackFramesFreeAfterFailure: stackFramesFree(),
        error: { name: String(name ?? ''), message: String(message ?? error), stack: String(stack ?? '') },
    }, null, 2);
}

/**
 * @param {string} text
 * @returns {Promise<boolean>} whether the copy succeeded
 */
async function copy(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (error) {
        console.warn('[stream diagnostics] clipboard write failed', error);
        return false;
    }
}

/**
 * On stack overflow, copies the report and shows it in a sticky toast. Clicking the toast copies again, since browsers
 * may refuse clipboard writes without a user gesture.
 * @param {StreamDrawRecord} record
 * @param {unknown} error
 */
function drawFailed(record, error) {
    if (!isStackOverflow(error)) return;
    const report = overflowReport(record, error);
    console.error('[stream diagnostics]', report);
    void copy(report).then(copied => {
        const toast = toastr.error(report, copied ? 'Stream ran out of stack (report copied)' : 'Stream ran out of stack (click to copy the report)', {
            timeOut: 0,
            extendedTimeOut: 0,
            closeButton: true,
            onclick: () => void copy(report),
        });
        toast?.find('.toast-message').css({ 'white-space': 'pre-wrap', 'max-height': '60vh', 'overflow': 'auto' });
    });
}

/**
 * @returns {boolean} true with `?streamDiagnostics` in the URL or `localStorage.streamDiagnostics === 'on'`
 */
function turnedOn() {
    try {
        return new URLSearchParams(location.search).has('streamDiagnostics') || localStorage.getItem('streamDiagnostics') === 'on';
    } catch {
        return false;
    }
}

/**
 * Records free stack and text at each streamed-reply draw, and reports the record if the draw overflows the stack.
 * Null when disabled; checked once at page load.
 * @type {{ drawBegins: typeof drawBegins, drawFailed: typeof drawFailed } | null}
 */
export const streamDiagnostics = turnedOn() ? { drawBegins, drawFailed } : null;
