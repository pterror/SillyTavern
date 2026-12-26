/**
 * @typedef {object} TokenizerWarning
 * @property {string} kind
 * @property {string} key
 * @property {string} message
 * @property {string[]} [entries]
 */

const SEEN_NOTICES_KEY = 'tokenizerNoticesSeen';

const ONCE_PER_SESSION_KINDS = new Set(['fallback-copy', 'estimate']);

/**
 * @returns {string[]|null}
 */
function readSeenNotices() {
    try {
        const raw = sessionStorage.getItem(SEEN_NOTICES_KEY);
        if (raw === null) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * @param {string[]} shown
 */
function writeSeenNotices(seenNoticeIds) {
    try {
        sessionStorage.setItem(SEEN_NOTICES_KEY, JSON.stringify(seenNoticeIds));
    } catch {
        // sessionStorage unavailable: notices won't be deduplicated.
    }
}

/**
 * @param {TokenizerWarning[]|unknown} warnings
 */
export function showTokenizerWarnings(warnings) {
    if (!Array.isArray(warnings)) return;

    for (const warning of warnings) {
        if (typeof warning?.message !== 'string') continue;

        if (ONCE_PER_SESSION_KINDS.has(warning.kind)) {
            const id = `${warning.kind}|${warning.key}`;
            const seenNoticeIds = readSeenNotices();
            if (seenNoticeIds) {
                if (seenNoticeIds.includes(id)) continue;
                seenNoticeIds.push(id);
                writeSeenNotices(seenNoticeIds);
            }
        }

        toastr.warning(warning.message);
    }
}
