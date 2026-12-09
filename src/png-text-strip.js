import fs from 'node:fs';
import { nativeCardMime, stripNativeCardMetadata } from './character-card-parser.js';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt']);

/**
 * @returns {Transform}
 */
export function stripPngText() {
    let pendingBytes = Buffer.alloc(0);
    let signatureChecked = false;
    let isPng = true;
    let remaining = 0;
    let dropping = false;

    return new Transform({
        transform(chunk, _encoding, done) {
            let input = pendingBytes.length ? Buffer.concat([pendingBytes, chunk]) : chunk;
            pendingBytes = Buffer.alloc(0);
            /** @type {Buffer[]} */
            const out = [];
            if (!signatureChecked) {
                if (input.length < SIGNATURE.length) {
                    pendingBytes = input;
                    return done();
                }
                signatureChecked = true;
                isPng = input.subarray(0, SIGNATURE.length).equals(SIGNATURE);
                if (!isPng) return done(null, input);
                out.push(input.subarray(0, SIGNATURE.length));
                input = input.subarray(SIGNATURE.length);
            }
            if (!isPng) return done(null, input);
            while (input.length) {
                if (remaining > 0) {
                    const take = Math.min(remaining, input.length);
                    if (!dropping) out.push(input.subarray(0, take));
                    remaining -= take;
                    input = input.subarray(take);
                    continue;
                }
                if (input.length < 8) {
                    pendingBytes = Buffer.from(input);
                    break;
                }
                const length = input.readUInt32BE(0);
                const type = input.toString('latin1', 4, 8);
                dropping = TEXT_CHUNKS.has(type);
                if (!dropping) out.push(input.subarray(0, 8));
                remaining = length + 4;
                input = input.subarray(8);
            }
            done(null, out.length ? Buffer.concat(out) : undefined);
        },
        flush(done) {
            done(null, pendingBytes.length ? pendingBytes : undefined);
        },
    });
}

/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {string} file
 */
export async function sendPngWithoutText(req, res, file) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const stat = await handle.stat();
        const header = Buffer.alloc(12);
        await handle.read(header, 0, header.length, 0);
        const mime = nativeCardMime(header);
        res.setHeader('Content-Type', mime ?? 'image/png');
        res.setHeader('Last-Modified', stat.mtime.toUTCString());
        res.setHeader('ETag', `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`);
        if (req.fresh) return res.sendStatus(304);
        if (req.method === 'HEAD') return res.end();
        if (mime) return res.end(stripNativeCardMetadata(await handle.readFile(), mime));
        await pipeline(handle.createReadStream({ autoClose: false }), stripPngText(), res).catch(() => {
            // The page went away mid-image, or the file did: nothing to answer any more.
        });
    } finally {
        await handle.close();
    }
}
