import { DEVICE_HEADER, SESSION_HEADER } from './request-session.js';
import { startRound } from './rounds.js';

/**
 * Starts replies a tab asks for over its window's connection.
 * @param {import('@st/server-ui').ViewContext} context
 * @param {import('@st/replies/protocol').Start} payload
 * @param {import('./rounds.js').Generate} generate
 */
export function startReply({ user, actsFor, device }, { history, type, at, greeting, speaker, message, during }, generate) {
    const headers = new Map([[SESSION_HEADER, actsFor], [DEVICE_HEADER, device ?? undefined]]);
    const { text, sendKey, draft, extra } = message ?? {};
    return startRound({
        user: { directories: user.directories, profile: { handle: user.handle } },
        get: name => headers.get(name),
        body: {
            type, history, node_id: at,
            ...(greeting ? { greeting } : {}),
            ...(speaker === undefined ? {} : { speaker }),
            ...(message ? { message: { text, extra }, message_ref: sendKey } : {}),
            ...(draft ? { draft_sent: { ...draft.owner, text: draft.text, changes: draft.changes } } : {}),
        },
    }, generate, { during, isForUser: type === 'impersonate' });
}
