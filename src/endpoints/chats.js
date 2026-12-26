/**
 * The start of a window. Everything else about chats goes through `packages/features/chats`.
 */
import express from 'express';

import { requireSessionHeader } from '../request-session.js';
import { tabs, uiUser } from '../ui-wiring.js';

export const router = express.Router();
router.use(requireSessionHeader);

const TAB_SESSION_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Starts a window's page (`startWindow`). `session`: existing home session; null for a new window, which duplicates the
 * window whose home is `from` when given. Responds with the home session, the chat tab's session and the account.
 */
router.post('/session/start', async function (request, response) {
    try {
        const { session = null, from = null } = request.body ?? {};
        const isKey = (/** @type {unknown} */ key) => key === null || (typeof key === 'string' && TAB_SESSION_KEY.test(key));
        if (!isKey(session) || !isKey(from) || (session !== null && from !== null)) {
            return response.status(400).send({ error: 'invalid window start' });
        }
        const started = await tabs.startWindow(uiUser(request), { home: session, from });
        return response.send({ session: started.home, chat: started.chat, account: request.user.profile.handle });
    } catch (error) {
        console.error('Starting a window failed:', error);
        return response.sendStatus(500);
    }
});
