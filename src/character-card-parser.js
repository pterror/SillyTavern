import fs from 'node:fs';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';

import encode from './png/encode.js';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';
import { DEFAULT_AVATAR_PATH } from './constants.js';
import { NO_CARD_DATA } from './character-import-error.js';

/**
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function noCardData(message) {
    return Object.assign(new Error(message), { code: NO_CARD_DATA });
}

/**
 * @param {Array<{name: string, data: Uint8Array}>} chunks
 * @returns {string}
 */
export function computeAvatarIdentityHashFromChunks(chunks) {
    const hash = crypto.createHash('sha256');
    for (const chunk of chunks) {
        if (chunk.name === 'IDAT') hash.update(chunk.data);
    }
    return hash.digest('hex');
}

const FRAME_CHUNKS = new Set(['acTL', 'fcTL', 'IDAT', 'fdAT']);

/**
 * @param {Array<{name: string, data: Uint8Array}>} chunks
 * @returns {string | null}
 */
export function computeAnimatedHashFromChunks(chunks) {
    if (!chunks.some(c => c.name === 'acTL')) return null;
    const hash = crypto.createHash('sha256');
    for (const chunk of chunks) {
        if (!FRAME_CHUNKS.has(chunk.name)) continue;
        hash.update(chunk.name);
        hash.update(chunk.data);
    }
    return hash.digest('hex');
}

/**
 * @returns {string}
 */
export function computeDefaultAvatarIdentityHash() {
    if (defaultAvatarIdentityHashCache === null) {
        const buf = fs.readFileSync(DEFAULT_AVATAR_PATH);
        defaultAvatarIdentityHashCache = computeAvatarIdentityHashFromChunks(extract(new Uint8Array(buf)));
    }
    return defaultAvatarIdentityHashCache;
}
/** @type {string | null} */
let defaultAvatarIdentityHashCache = null;

/**
 * @param {Buffer} image
 * @returns {string}
 */
export function computeAvatarIdentityHashFromImageBuffer(image) {
    return computeAvatarIdentityHashFromChunks(extract(new Uint8Array(image)));
}

/**
 * Writes Character metadata to a PNG image buffer. Always writes a 'chara' chunk holding `data` verbatim,
 * and only that chunk.
 * @param {Buffer} image PNG image buffer
 * @param {string} data Character data to write
 * @returns {Buffer} PNG image buffer with metadata
 */
/**
 * @param {Array<{name: string, data: Uint8Array}>} chunks
 * @param {string} data
 * @returns {Array<{name: string, data: Uint8Array}>}
 */
function spliceCardDataIntoChunks(chunks, data) {
    removeCharaChunks(chunks);

    const base64EncodedData = Buffer.from(data, 'utf8').toString('base64');
    chunks.splice(-1, 0, PNGtext.encode('chara', base64EncodedData));

    return chunks;
}

export const write = (image, data) => {
    const chunks = extract(new Uint8Array(image));
    spliceCardDataIntoChunks(chunks, data);
    const newBuffer = Buffer.from(encode(chunks));
    return newBuffer;
};

/**
 * @param {Array<{name: string, data: Uint8Array}>} chunks
 * @returns {Array<{name: string, data: Uint8Array}>}
 */
function removeCharaChunks(chunks) {
    for (const chunk of chunks.filter(c => c.name === 'tEXt')) {
        const decoded = PNGtext.decode(chunk.data);
        if (decoded.keyword.toLowerCase() === 'chara' || decoded.keyword.toLowerCase() === 'ccv3') {
            chunks.splice(chunks.indexOf(chunk), 1);
        }
    }
    return chunks;
}

/** @param {Buffer} payload */
function unpackPngChunks(payload) {
    const chunks = [];
    for (let pos = 0; pos < payload.length;) {
        if (pos + 12 > payload.length) throw new Error('Truncated embedded PNG chunk');
        const size = payload.readUInt32BE(pos);
        const end = pos + 8 + size;
        if (end + 4 > payload.length) throw new Error('Invalid embedded PNG chunk size');
        if (payload.toString('latin1', pos + 4, pos + 8) === 'tEXt') {
            chunks.push({ name: 'tEXt', data: payload.subarray(pos + 8, end) });
        }
        pos = end + 4;
    }
    return chunks;
}

/** @param {Buffer} image */
function* webpMetadata(image) {
    const limit = image.readUInt32LE(4) + 8;
    if (limit < 12 || limit > image.length) throw new Error('Invalid WebP container size');
    for (let pos = 12; pos < limit;) {
        if (pos + 8 > limit) throw new Error('Truncated WebP chunk');
        const size = image.readUInt32LE(pos + 4);
        const end = pos + 8 + size;
        if (end + size % 2 > limit) throw new Error('Invalid WebP chunk size');
        if (image.toString('latin1', pos, pos + 4) === 'PNGC') {
            yield { start: pos, end: end + size % 2, payload: image.subarray(pos + 8, end), packed: true };
        }
        pos = end + size % 2;
    }
}

/** @param {Buffer} image */
function* jpegMetadata(image) {
    for (let pos = 2; pos < image.length;) {
        const start = pos;
        if (image[pos++] !== 0xff) throw new Error('Invalid JPEG marker');
        while (image[pos] === 0xff) pos++;
        const marker = image[pos++];
        if (marker === 0xda || marker === 0xd9) break;
        if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        const size = image.readUInt16BE(pos);
        if (size < 2 || pos + size > image.length) throw new Error('Invalid JPEG segment size');
        if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) {
            const payload = image.subarray(pos + 2, pos + size);
            if (payload.toString('latin1', 0, 4) === 'PNGC') {
                yield { start, end: pos + size, payload: payload.subarray(4), packed: true };
            } else if (payload.toString('latin1', 0, 6).toLowerCase() === 'chara\0' || payload.toString('latin1', 0, 5).toLowerCase() === 'ccv3\0') {
                yield { start, end: pos + size, payload, packed: false };
            }
        }
        pos += size;
    }
}

/** @param {Buffer} image */
export function nativeCardMime(image) {
    if (image.toString('latin1', 0, 4) === 'RIFF' && image.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (image[0] === 0xff && image[1] === 0xd8) return 'image/jpeg';
    return null;
}

/** @param {Buffer} image @param {string} [name] */
export function cardExtension(image, name = '') {
    const mime = nativeCardMime(image);
    if (mime === 'image/jpeg') return /\.jpg$/i.test(name) ? 'jpg' : 'jpeg';
    return mime === 'image/webp' ? 'webp' : 'png';
}

/** @param {Buffer} image @param {string} mime */
function metadataSections(image, mime) {
    return mime === 'image/webp' ? webpMetadata(image) : jpegMetadata(image);
}

/** @param {Buffer} image @param {string} mime */
export function stripNativeCardMetadata(image, mime) {
    const parts = [];
    let pos = 0;
    for (const section of metadataSections(image, mime)) {
        parts.push(image.subarray(pos, section.start));
        pos = section.end;
    }
    if (!pos) return image;
    const end = mime === 'image/webp' ? image.readUInt32LE(4) + 8 : image.length;
    parts.push(image.subarray(pos, end));
    const result = Buffer.concat(parts);
    if (mime === 'image/webp') result.writeUInt32LE(result.length - 8, 4);
    return result;
}

/**
 * Reads character metadata from a PNG, WebP, or JPEG buffer.
 * Supports both V2 (chara) and V3 (ccv3). V3 (ccv3) takes precedence.
 * @param {Buffer} image PNG image buffer
 * @returns {string} Character data
 */
export const read = (image) => {
    const mime = nativeCardMime(image);
    if (mime) {
        const chunks = [];
        for (const { payload, packed } of metadataSections(image, mime)) {
            if (packed) {
                for (const chunk of unpackPngChunks(payload)) chunks.push(chunk);
            } else {
                chunks.push({ name: 'tEXt', data: payload });
            }
        }
        return readFromChunks(chunks, mime === 'image/webp' ? 'WebP' : 'JPEG');
    }
    return readFromChunks(extract(new Uint8Array(image)));
};

/**
 * @param {Array<{name: string, data: Uint8Array}>} chunks
 * @param {string} [format]
 * @returns {string}
 */
export function readFromChunks(chunks, format = 'PNG') {
    const textChunks = chunks.filter((chunk) => chunk.name === 'tEXt').map((chunk) => PNGtext.decode(chunk.data));

    if (textChunks.length === 0) {
        throw noCardData(`${format} metadata does not contain any text chunks.`);
    }

    const ccv3Index = textChunks.findIndex((chunk) => chunk.keyword.toLowerCase() === 'ccv3');

    if (ccv3Index > -1) {
        return Buffer.from(textChunks[ccv3Index].text, 'base64').toString('utf8');
    }

    const charaIndex = textChunks.findIndex((chunk) => chunk.keyword.toLowerCase() === 'chara');

    if (charaIndex > -1) {
        return Buffer.from(textChunks[charaIndex].text, 'base64').toString('utf8');
    }

    throw noCardData(`${format} metadata does not contain any character data.`);
}

/**
 * @param {Buffer} image
 * @returns {string}
 */
/**
 * @param {Array<{name: string, data: Uint8Array}>} chunks
 * @returns {string}
 */
export function readCharaChunkPristineFromChunks(chunks) {
    const textChunks = chunks.filter((chunk) => chunk.name === 'tEXt').map((chunk) => PNGtext.decode(chunk.data));

    if (textChunks.length === 0) {
        throw noCardData('PNG metadata does not contain any text chunks.');
    }

    const charaIndex = textChunks.findIndex((chunk) => chunk.keyword.toLowerCase() === 'chara');
    if (charaIndex > -1) {
        return Buffer.from(textChunks[charaIndex].text, 'base64').toString('utf8');
    }

    const ccv3Index = textChunks.findIndex((chunk) => chunk.keyword.toLowerCase() === 'ccv3');
    if (ccv3Index > -1) {
        return Buffer.from(textChunks[ccv3Index].text, 'base64').toString('utf8');
    }

    throw noCardData('PNG metadata does not contain any character data.');
}

export const readCharaChunkPristine = (image) => readCharaChunkPristineFromChunks(extract(new Uint8Array(image)));

/**
 * @param {string} cardUrl
 * @returns {Promise<string>}
 */
export const parsePristine = async (cardUrl) => {
    const buffer = await fs.promises.readFile(cardUrl);
    return readCharaChunkPristine(buffer);
};

/**
 * Parses a card image and returns the character metadata. Reads via fs.promises, not fs.readFileSync, so
 * batched Promise.all() callers actually overlap disk I/O instead of blocking one file at a time.
 * @param {string} cardUrl Path to the card image
 * @param {string} format File format
 * @returns {Promise<string>} Character data
 */
export const parse = async (cardUrl, format) => {
    let fileFormat = format === undefined ? 'png' : format;

    switch (fileFormat) {
        case 'webp':
        case 'jpg':
        case 'jpeg':
        case 'png': {
            const buffer = await fs.promises.readFile(cardUrl);
            return read(buffer);
        }
    }

    throw new Error('Unsupported format');
};
