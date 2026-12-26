import express from 'express';

import { storeAsked } from '../../src/reply-turn.js';

/**
 * Wraps a backend's `router` and mounts `generate` at `path`, after the user's message is stored; in the app only a round
 * (`src/rounds.js`) does that.
 * @param {import('express').Router} router
 * @param {import('express').RequestHandler} generate
 * @param {string} [path]
 * @returns {import('express').Router}
 */
export function routerWithGenerate(router, generate, path = '/generate') {
    const withGenerate = express.Router();
    withGenerate.post(path, async (request, response, next) => {
        if (await storeAsked(request, response)) await generate(request, response, next);
    });
    withGenerate.use(router);
    return withGenerate;
}
