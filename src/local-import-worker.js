import './local-import-worker-config.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { parentPort } from 'node:worker_threads';
import extract from 'png-chunks-extract';

import { classifyJsonCandidate, computeCandidateContentIdentityHash, computeContentIdentityHashFromRawText } from './local-import-classify.js';
import { cardExtension, read, readFromChunks, computeAnimatedHashFromChunks, computeAvatarIdentityHashFromChunks } from './character-card-parser.js';
import { stillHash, animatedHash as hashAnimation } from './image-identity.js';

/** @type {Set<number>} the tasks answered 'parsed' whose caller hasn't finished them yet */
const pendingTasks = new Set();

/**
 * @param {Buffer} sourceBuffer
 * @param {string} format
 * @returns {{ rawText: string, chunks: Array<{name: string, data: Uint8Array}> | null }}
 */
function decodeRawText(sourceBuffer, format) {
    if (format === 'png') {
        const chunks = extract(new Uint8Array(sourceBuffer));
        return { rawText: readFromChunks(chunks), chunks };
    }
    if (format !== 'json') return { rawText: read(sourceBuffer), chunks: null };
    return { rawText: sourceBuffer.toString('utf8'), chunks: null };
}

parentPort.on('message', async (msg) => {
    if (msg.type === 'continue') {
        if (pendingTasks.delete(msg.id)) parentPort.postMessage({ id: msg.id, phase: 'done', ok: true });
        return;
    }

    const { id, sourcePath, format, allowIdentityFallback } = msg;
    try {
        const sourceBuffer = fs.readFileSync(sourcePath);
        const contentHash = crypto.createHash('sha256').update(sourceBuffer).digest('hex');

        let jsonClassification = null;
        if (format === 'json') {
            jsonClassification = classifyJsonCandidate(sourceBuffer);
        }

        let decoded = null;
        if (!jsonClassification && ['png', 'webp', 'jpeg', 'json'].includes(format)) {
            decoded = decodeRawText(sourceBuffer, format);
        }

        let identityHash = null;
        if (!jsonClassification && allowIdentityFallback) {
            identityHash = decoded
                ? computeContentIdentityHashFromRawText(decoded.rawText)
                : await computeCandidateContentIdentityHash(sourceBuffer, format);
        }

        const nativeImage = format === 'webp' || format === 'jpeg';
        const avatarIdentityHash = decoded?.chunks ? computeAvatarIdentityHashFromChunks(decoded.chunks) : nativeImage ? stillHash(sourceBuffer) : null;
        const animatedHash = decoded?.chunks ? computeAnimatedHashFromChunks(decoded.chunks) : nativeImage ? hashAnimation(sourceBuffer) : null;

        if (decoded) {
            pendingTasks.add(id);
            parentPort.postMessage({ id, phase: 'parsed', ok: true, contentHash, jsonClassification, identityHash, avatarIdentityHash, animatedHash, rawText: decoded.rawText, imageExtension: format === 'json' ? 'png' : cardExtension(sourceBuffer, sourcePath) });
            return;
        }

        parentPort.postMessage({ id, phase: 'done', ok: true, contentHash, jsonClassification, identityHash, avatarIdentityHash, animatedHash });
    } catch (err) {
        parentPort.postMessage({ id, phase: 'done', ok: false, error: /** @type {any} */ (err)?.message ?? String(err) });
    }
});
