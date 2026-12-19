import express from 'express';

/**
 * Wraps a backend's `router` and mounts `generate` at `path`; in the app that handler is reachable only through
 * /api/generation.
 * @param {import('express').Router} router
 * @param {import('express').RequestHandler} generate
 * @param {string} [path]
 * @returns {import('express').Router}
 */
export function routerWithGenerate(router, generate, path = '/generate') {
    const withGenerate = express.Router();
    withGenerate.post(path, generate);
    withGenerate.use(router);
    return withGenerate;
}
