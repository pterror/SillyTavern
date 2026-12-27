import express from 'express';

import { storeAsked } from '../../src/reply-turn.js';

/**
 * A router with `generate` at `path`, run after the user's message is stored; in the app only a round
 * (`src/rounds.js`) does that.
 * @param {import('express').RequestHandler} generate
 * @param {string} [path]
 * @returns {import('express').Router}
 */
export function routerWithGenerate(generate, path = '/generate') {
    const withGenerate = express.Router();
    withGenerate.post(path, async (request, response, next) => {
        if (await storeAsked(request, response)) await generate(request, response, next);
    });
    return withGenerate;
}
