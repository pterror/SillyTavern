import { imageSize } from 'image-size';

// A WebP card holds the card's JSON in its EXIF UserComment: SillyTavern 1.x exported and imported this, and Agnai
// (web/pages/Character/card-utils.ts) imports it.

const EXIF_IFD = 0x8769;
const USER_COMMENT = 0x9286;
const ASCII = 'ASCII\0\0\0';
const EXIF_FLAG = 0x08;
const ALPHA_FLAG = 0x10;
// The chunks that make up the picture; the metadata chunks come after them.
const PICTURE_CHUNKS = new Set(['ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L']);

/**
 * @typedef {{ id: string, start: number, end: number, payload: Buffer }} Chunk `end` is after the padding
 */

/**
 * @param {Buffer} image a WebP
 * @returns {Chunk[]}
 */
export function webpChunks(image) {
    const limit = image.readUInt32LE(4) + 8;
    if (limit < 12 || limit > image.length) throw new Error('Invalid WebP container size');
    const chunks = [];
    for (let pos = 12; pos < limit;) {
        if (pos + 8 > limit) throw new Error('Truncated WebP chunk');
        const size = image.readUInt32LE(pos + 4);
        const end = pos + 8 + size;
        if (end + size % 2 > limit) throw new Error('Invalid WebP chunk size');
        chunks.push({ id: image.toString('latin1', pos, pos + 4), start: pos, end: end + size % 2, payload: image.subarray(pos + 8, end) });
        pos = end + size % 2;
    }
    return chunks;
}

/**
 * @param {Buffer} exif
 * @returns {Buffer | null}
 */
function userComment(exif) {
    // Some writers put JPEG's prefix before the TIFF header.
    const tiff = exif.toString('latin1', 0, 6) === 'Exif\0\0' ? exif.subarray(6) : exif;
    const little = tiff.toString('latin1', 0, 2) === 'II';
    const u16 = (/** @type {number} */ at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const u32 = (/** @type {number} */ at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
    const entry = (/** @type {number} */ directory, /** @type {number} */ tag) => {
        const count = u16(directory);
        for (let i = 0; i < count; i++) {
            const at = directory + 2 + i * 12;
            if (u16(at) === tag) return { count: u32(at + 4), value: u32(at + 8) };
        }
        return null;
    };
    try {
        const inner = entry(u32(4), EXIF_IFD);
        const comment = inner && entry(inner.value, USER_COMMENT);
        return comment && tiff.subarray(comment.value, comment.value + comment.count);
    } catch (error) {
        if (error instanceof RangeError) return null;
        throw error;
    }
}

/**
 * @param {Buffer} exif an EXIF chunk's payload
 * @returns {string | null} the card's JSON; null when there is none
 */
export function exifCard(exif) {
    const comment = userComment(exif);
    if (comment === null) return null;
    const text = comment.subarray(comment.toString('latin1', 0, 8) === ASCII ? 8 : 0).toString('utf8');
    // SillyTavern wrote the JSON's UTF-8 bytes as decimal numbers.
    const json = /^\d{1,3}(,\d{1,3})+$/.test(text) ? Buffer.from(text.split(',').map(Number)).toString('utf8') : text;
    try {
        // Image generators keep JSON of their own in the comment.
        const card = JSON.parse(json);
        return card?.spec !== undefined || card?.name !== undefined ? json : null;
    } catch {
        return null;
    }
}

/**
 * @param {string} json
 */
function cardExif(json) {
    // Readers differ in how they decode the comment, so everything else is escaped.
    const ascii = json.replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const comment = Buffer.from(ASCII + ascii, 'latin1');
    const directory = (/** @type {number} */ tag, /** @type {number} */ type, /** @type {number} */ count, /** @type {number} */ value) => {
        const bytes = Buffer.alloc(18);
        bytes.writeUInt16LE(1, 0);
        bytes.writeUInt16LE(tag, 2);
        bytes.writeUInt16LE(type, 4);
        bytes.writeUInt32LE(count, 6);
        bytes.writeUInt32LE(value, 10);
        return bytes;
    };
    const header = Buffer.from('II*\0\x08\0\0\0', 'latin1');
    const LONG = 4;
    const UNDEFINED = 7;
    return Buffer.concat([header, directory(EXIF_IFD, LONG, 1, 26), directory(USER_COMMENT, UNDEFINED, comment.length, 44), comment]);
}

/**
 * @param {string} id
 * @param {Buffer} payload
 */
function chunk(id, payload) {
    const header = Buffer.alloc(8);
    header.write(id, 'latin1');
    header.writeUInt32LE(payload.length, 4);
    return Buffer.concat([header, payload, Buffer.alloc(payload.length % 2)]);
}

/**
 * The header a WebP needs to hold metadata; a simple one, a lone VP8 or VP8L chunk, has none.
 * @param {Buffer} image
 * @param {Chunk} first
 */
function extendedHeader(image, { id, payload }) {
    if (id === 'VP8X') return Buffer.from(payload);
    const { width, height } = imageSize(image);
    const header = Buffer.alloc(10);
    // After VP8L's signature byte come 14 bits each of width and height, then whether it has alpha.
    if (id === 'VP8L' && payload[4] & 0x10) header[0] = ALPHA_FLAG;
    header.writeUIntLE(width - 1, 4, 3);
    header.writeUIntLE(height - 1, 7, 3);
    return header;
}

/**
 * @param {Buffer} image a WebP
 * @param {string} json
 * @returns {Buffer} the image with the card as its EXIF, in place of any it had
 */
export function writeWebpCard(image, json) {
    const chunks = webpChunks(image);
    const header = extendedHeader(image, chunks[0]);
    header[0] |= EXIF_FLAG;
    const raw = (/** @type {Chunk[]} */ some) => some.map(c => image.subarray(c.start, c.end));
    const result = Buffer.concat([
        image.subarray(0, 12),
        chunk('VP8X', header),
        ...raw(chunks.filter(c => PICTURE_CHUNKS.has(c.id))),
        chunk('EXIF', cardExif(json)),
        ...raw(chunks.filter(c => !PICTURE_CHUNKS.has(c.id) && c.id !== 'VP8X' && c.id !== 'EXIF')),
    ]);
    result.writeUInt32LE(result.length - 8, 4);
    return result;
}

/**
 * Marks a WebP whose EXIF chunk was removed as having none.
 * @param {Buffer} image changed in place
 */
export function clearExifFlag(image) {
    if (image.toString('latin1', 12, 16) === 'VP8X') image[20] &= ~EXIF_FLAG;
}
