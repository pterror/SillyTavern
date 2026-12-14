import express from 'express';
import { tabSessionOf } from '../request-session.js';
import { requestStore, storeRoute } from '../user-stores.js';
import { useTab } from '../tab-use.js';

export const router = express.Router();

/** The user acted in the window whose home session the request names (X-ST-Session): it becomes the one used last (`useTab`). */
router.post('/used', storeRoute('recording the tab used last', async (request, response) => {
    const session = tabSessionOf(request);
    if (session === null) return response.status(400).send({ error: 'no tab session' });
    useTab((await requestStore(request)).lib, session);
    return response.sendStatus(204);
}));
