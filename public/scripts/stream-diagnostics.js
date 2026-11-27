/** The most frames the stack probe goes down; a probe that reaches it found at least this many free */
export const PROBE_FRAMES = 10000;
const OPENING_LENGTH = 200;

/**
 * @typedef {object} StreamDrawRecord
 * @property {string} at when the draw began, as an ISO time
 * @property {number} messageId
 * @property {number} stackFramesFree frames the probe found free on the stack when the draw began, up to `probeFrames`
 * @property {number} probeFrames
 * @property {number} textLength
 * @property {string} textOpening the text's first characters
 */

/**
 * @param {number} [limit]
 * @returns {number} how many frames of a minimal function fit on the stack above the caller's, up to `limit`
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
 * @returns {boolean} whether the error is the engine running out of stack: Firefox's "too much recursion" or a RangeError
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
 * @returns {Promise<boolean>} whether it is on the clipboard
 */
async function copy(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (error) {
        console.warn('[stream diagnostics] Could not copy the report:', error);
        return false;
    }
}

/**
 * Shows the report of a draw that ran out of stack in a toast that stays until closed, and copies it; a click on the
 * toast copies it, since a browser may refuse a copy no click asked for.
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
 * @returns {boolean} whether the page was opened with `?streamDiagnostics`, or `localStorage` holds `streamDiagnostics`
 *   as `on`
 */
function turnedOn() {
    try {
        return new URLSearchParams(location.search).has('streamDiagnostics') || localStorage.getItem('streamDiagnostics') === 'on';
    } catch {
        return false;
    }
}

/**
 * Records, for each draw of a streamed reply, how much stack was free when it began and the text it draws; a draw that
 * runs out of stack reports its record with the error. Null when turned off, as it is decided once, when the page loads.
 * @type {{ drawBegins: typeof drawBegins, drawFailed: typeof drawFailed } | null}
 */
export const streamDiagnostics = turnedOn() ? { drawBegins, drawFailed } : null;
