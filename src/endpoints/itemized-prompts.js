import express from 'express';

import { describeTokenizer } from '../tokenizer-resolve.js';
import { openTokenizer } from './tokenizers-current.js';
import { importUpstreamItemizations } from '../upstream-itemizations.js';
import { upstreamDataImported } from '../upstream-import.js';
import { requestStore } from '../user-stores.js';
import { settingsContextOf } from '../settings-reads.js';
import { tokenizerStateFor } from '../connection-counts.js';

export const router = express.Router();

const IMPORT_MAX_CHATS = 200;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

router.post('/import-upstream', async function (request, response) {
    try {
        const chats = request.body?.chats;
        if (!Array.isArray(chats) || chats.length > IMPORT_MAX_CHATS) return response.sendStatus(400);
        for (const c of chats) {
            if (!isPlainObject(c) || typeof c.chat_id !== 'string' || c.chat_id === '' || !Array.isArray(c.entries)) return response.sendStatus(400);
        }
        await upstreamDataImported(request.user.directories);
        const settingsContext = await settingsContextOf(request.user.directories, { request });
        // Counted with the tokenizer of the connection in use.
        const state = tokenizerStateFor(request.user.directories, settingsContext);
        if (!state) return response.status(400).send({ error: 'No connection selected for token counting.' });
        const tokenizer = await openTokenizer(state, request.user.directories, { settingsContext });
        const counter = await tokenizer.storedCounter();
        const results = await importUpstreamItemizations(await requestStore(request), request.user.directories.root, chats, {
            count: state.api === 'openai' ? text => counter.countChatMessage([{ content: text }]) : counter.countText,
            tokenizer: () => describeTokenizer(state, tokenizer.resolved, tokenizer.outcome),
        });
        tokenizer.writeTokenCounts().catch(error => console.error('Failed to store token counts:', error));
        return response.send({ results });
    } catch (error) {
        console.error('Error importing upstream itemized prompts:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/clear', async function (request, response) {
    try {
        await (await requestStore(request)).chats.clearItemizations();
        return response.sendStatus(200);
    } catch (error) {
        console.error('Error clearing prompt itemizations:', error);
        return response.status(500).send({ error: true });
    }
});
