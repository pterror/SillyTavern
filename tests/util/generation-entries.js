import { stopRound } from '../../src/rounds.js';

/** @type {Map<string, import('express').Response>} */
const answers = new Map();

/**
 * Notes which response a generation is answered with, for `entryOf`.
 * @type {import('express').RequestHandler}
 */
export function noteGeneration(request, response, next) {
    const id = request.get('X-Generation-Id');
    if (id) answers.set(id, response);
    next();
}

/**
 * @param {string} id a generation's, asked for through `noteGeneration`
 * @returns {import('../../src/generation-stop.js').StopEntry}
 */
export const entryOf = id => answers.get(id)?.locals.generationStop;

/**
 * Stops generation `:id` as the page's action does, for tests that reach the server over HTTP.
 * @type {import('express').RequestHandler}
 */
export async function stopGeneration(request, response) {
    const result = await stopRound(request.params.id, request.user?.profile?.handle);
    response.status(result.state === 'unknown' ? 404 : 200).json(result);
}
