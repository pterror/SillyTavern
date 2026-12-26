import { Refused } from '@st/server-ui';
import { DEVICE_HEADER, SESSION_HEADER } from './request-session.js';
import { startRound, stopRound } from './rounds.js';

/**
 * What code made for requests takes for one.
 * @param {Pick<import('@st/server-ui').ViewContext, 'user' | 'actsFor' | 'device'>} context
 * @param {{ history: string, at: string | null, greeting?: { speaker: string, id: number } }} where
 * @param {Record<string, any>} body
 */
function askedBy({ user, actsFor, device }, { history, at, greeting }, body) {
    const headers = new Map([[SESSION_HEADER, actsFor], [DEVICE_HEADER, device ?? undefined]]);
    return {
        user: { directories: user.directories, profile: { handle: user.handle } },
        get: (/** @type {string} */ name) => headers.get(name),
        body: { history, node_id: at, ...(greeting ? { greeting } : {}), ...body },
    };
}

/** @param {import('@st/server-ui').QueryContext} context */
const asking = ({ user, tab }) => tab ?? { user, actsFor: 'none', device: null };

/**
 * Starts replies a tab asks for over its window's connection.
 * @param {import('@st/server-ui').ViewContext} context
 * @param {import('@st/replies/protocol').Start} payload
 * @param {import('./rounds.js').Generate} generate
 */
export function startReply(context, { type, speaker, message, during, ...where }, generate) {
    const { text, sendKey, draft, extra } = message ?? {};
    const asked = askedBy(context, where, {
        type,
        ...(speaker === undefined ? {} : { speaker }),
        ...(message ? { message: { text, extra }, message_ref: sendKey } : {}),
        ...(draft ? { draft_sent: { ...draft.owner, text: draft.text, changes: draft.changes } } : {}),
    });
    return startRound(asked, generate, { during, isForUser: type === 'impersonate' });
}

/**
 * The request for the prompt a reply would get now.
 * @param {import('@st/server-ui').QueryContext} context
 * @param {import('@st/replies/protocol').Queries['replies.prompt']} payload
 */
export const promptRequest = (context, { text, ...where }) =>
    askedBy(asking(context), where, { type: 'normal', ...(text === undefined ? {} : { message: { text } }) });

/**
 * What the model answers to a prompt that goes under the messages, unseen. It is stopped once nobody waits for it.
 * @param {import('@st/server-ui').QueryContext} context
 * @param {import('@st/replies/protocol').Queries['replies.quiet']} payload
 * @param {import('./rounds.js').Generate} generate
 * @returns {Promise<string>}
 * @throws {Refused}
 */
export async function quietReply(context, { prompt, ...where }, generate) {
    const { signal, user } = context;
    if (signal.aborted) return '';
    const round = startRound(askedBy(asking(context), where, { type: 'quiet', quiet_prompt: prompt }), generate, { isAwaited: true });
    const stop = () => void stopRound(round.id, user.handle).catch(error => console.error('Could not stop a reply:', error));
    signal.addEventListener('abort', stop);
    try {
        await round.done;
    } finally {
        signal.removeEventListener('abort', stop);
    }
    if (round.error !== null) throw new Refused(round.error);
    return round.current.unstored?.() ?? '';
}
