import { describe, test, expect, beforeAll } from 'bun:test';
import { Buffer } from 'node:buffer';
import encode from '../src/png/encode.js';

const BLANK_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
);

/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {typeof import('png-chunks-extract').default} */
let extract;
/** @type {typeof import('png-chunk-text')} */
let PNGtext;

beforeAll(async () => {
    cardParser = await import('../src/character-card-parser.js');
    ({ default: extract } = await import('png-chunks-extract'));
    PNGtext = (await import('png-chunk-text')).default ?? await import('png-chunk-text');
});

/**
 * @param {Buffer} buffer
 * @returns {Record<string, string>}
 */
function readTextChunks(buffer) {
    const chunks = extract(new Uint8Array(buffer));
    /** @type {Record<string, string>} */
    const result = {};
    for (const chunk of chunks.filter(c => c.name === 'tEXt')) {
        const decoded = PNGtext.decode(chunk.data);
        result[decoded.keyword.toLowerCase()] = decoded.text;
    }
    return result;
}

describe('png/encode.js CRC32', () => {

});

describe('write()', () => {
    test('writes only a chara chunk for a v2 card', () => {
        const data = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Ghost', data: { name: 'Ghost' } });
        const buffer = cardParser.write(BLANK_PNG, data);
        const chunks = readTextChunks(buffer);

        expect(chunks.chara).toBeDefined();
        expect(chunks.ccv3).toBeUndefined();

        const decodedChara = JSON.parse(Buffer.from(chunks.chara, 'base64').toString('utf8'));
        expect(decodedChara.spec).toBe('chara_card_v2');
        expect(decodedChara.spec_version).toBe('2.0');
    });

    test('writes only a chara chunk for a V1 card', () => {
        const data = JSON.stringify({ name: 'Ghost' });
        const buffer = cardParser.write(BLANK_PNG, data);
        const chunks = readTextChunks(buffer);

        expect(chunks.chara).toBeDefined();
        expect(chunks.ccv3).toBeUndefined();
    });

    test('writes only a chara chunk for a v3 card', () => {
        const data = JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', name: 'Ghost', data: { name: 'Ghost' } });
        const buffer = cardParser.write(BLANK_PNG, data);
        const chunks = readTextChunks(buffer);

        expect(chunks.chara).toBeDefined();
        expect(chunks.ccv3).toBeUndefined();
    });

    test('round-trips a v3 card through read()', () => {
        const data = JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', name: 'Ghost', data: { name: 'Ghost' } });
        const buffer = cardParser.write(BLANK_PNG, data);
        expect(JSON.parse(cardParser.read(buffer))).toEqual(JSON.parse(data));
    });

    test('preserves an unrelated tEXt chunk on rewrite', () => {
        const encoded = PNGtext.encode('comment', 'not a character card field');
        const chunks = extract(new Uint8Array(BLANK_PNG));
        chunks.splice(-1, 0, encoded);
        const withComment = Buffer.from(encode(chunks));

        const buffer = cardParser.write(withComment, JSON.stringify({ name: 'Ghost' }));
        const textChunks = readTextChunks(buffer);
        expect(textChunks.comment).toBe('not a character card field');
        expect(textChunks.chara).toBeDefined();
    });
});

/**
 * @param {object} pristineData
 * @returns {Buffer}
 */
function buildOldStylePng(pristineData) {
    const pristineBase64 = Buffer.from(JSON.stringify(pristineData), 'utf8').toString('base64');
    const bumped = { ...pristineData, spec: 'chara_card_v3', spec_version: '3.0' };
    const bumpedBase64 = Buffer.from(JSON.stringify(bumped), 'utf8').toString('base64');

    const chunks = extract(new Uint8Array(BLANK_PNG));
    chunks.splice(-1, 0, PNGtext.encode('chara', pristineBase64));
    chunks.splice(-1, 0, PNGtext.encode('ccv3', bumpedBase64));
    return Buffer.from(encode(chunks));
}

describe('readCharaChunkPristine()', () => {
    test('returns the chara chunk and ignores ccv3', () => {
        const pristineData = { spec: 'chara_card_v2', spec_version: '2.0', name: 'Ghost', data: { name: 'Ghost' } };
        const buffer = buildOldStylePng(pristineData);

        expect(JSON.parse(cardParser.read(buffer)).spec).toBe('chara_card_v3');

        const pristine = JSON.parse(cardParser.readCharaChunkPristine(buffer));
        expect(pristine).toEqual(pristineData);
        expect(pristine.spec).toBe('chara_card_v2');
    });

    test('falls back to ccv3 without a chara chunk', () => {
        const data = JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', name: 'Ghost' });
        const chunks = extract(new Uint8Array(BLANK_PNG));
        chunks.splice(-1, 0, PNGtext.encode('ccv3', Buffer.from(data, 'utf8').toString('base64')));
        const buffer = Buffer.from(encode(chunks));

        expect(cardParser.readCharaChunkPristine(buffer)).toBe(data);
    });

    test('throws on a PNG without character data chunks', () => {
        expect(() => cardParser.readCharaChunkPristine(BLANK_PNG)).toThrow();
    });
});

describe('computeAvatarIdentityHashFromChunks()', () => {
    test('ignores edits to tEXt chunks', () => {
        const withCardA = cardParser.write(BLANK_PNG, JSON.stringify({ name: 'Alice' }));
        const withCardB = cardParser.write(BLANK_PNG, JSON.stringify({ name: 'Bob', spec: 'chara_card_v3', extra: 'field' }));

        const hashA = cardParser.computeAvatarIdentityHashFromChunks(extract(new Uint8Array(withCardA)));
        const hashB = cardParser.computeAvatarIdentityHashFromChunks(extract(new Uint8Array(withCardB)));

        expect(hashA).toBe(hashB);
    });

    test('changes when the pixel data differs', () => {
        const cardData = JSON.stringify({ name: 'Same Text' });

        const chunksA = extract(new Uint8Array(BLANK_PNG));
        const withCardA = cardParser.write(BLANK_PNG, cardData);

        const differentImageChunks = extract(new Uint8Array(BLANK_PNG));
        const idat = differentImageChunks.find(c => c.name === 'IDAT');
        idat.data = new Uint8Array(idat.data);
        idat.data[0] ^= 0xff;
        const differentImage = Buffer.from(encode(differentImageChunks));
        const withCardB = cardParser.write(differentImage, cardData);

        const hashA = cardParser.computeAvatarIdentityHashFromChunks(extract(new Uint8Array(withCardA)));
        const hashB = cardParser.computeAvatarIdentityHashFromChunks(extract(new Uint8Array(withCardB)));

        expect(hashA).not.toBe(hashB);
        expect(chunksA.length).toBeGreaterThan(0);
    });

    test('caches computeDefaultAvatarIdentityHash() of the default asset', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { fileURLToPath } = await import('node:url');
        const { DEFAULT_AVATAR_PATH } = await import('../src/constants.js');
        const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
        const buf = fs.readFileSync(path.join(repoRoot, DEFAULT_AVATAR_PATH));
        const expected = cardParser.computeAvatarIdentityHashFromChunks(extract(new Uint8Array(buf)));

        const originalCwd = process.cwd();
        process.chdir(repoRoot);
        try {
            expect(cardParser.computeDefaultAvatarIdentityHash()).toBe(expected);
            expect(cardParser.computeDefaultAvatarIdentityHash()).toBe(expected);
        } finally {
            process.chdir(originalCwd);
        }
    });
});

describe('embedded image cards', () => {
    const text = Buffer.from('chara\0' + Buffer.from('{"name":"Test"}').toString('base64'));

    test('reads a PNG text chunk from a WebP PNGC chunk after an odd-length RIFF chunk', () => {
        const chunk = Buffer.from(encode([{ name: 'tEXt', data: text }])).subarray(8);
        const header = Buffer.from('RIFF....WEBPJUNK....x\0PNGC....', 'latin1');
        header.writeUInt32LE(1, 16);
        header.writeUInt32LE(chunk.length, 26);
        const image = Buffer.concat([header, chunk, Buffer.alloc(chunk.length % 2)]);
        image.writeUInt32LE(image.length - 8, 4);
        expect(JSON.parse(cardParser.read(image)).name).toBe('Test');
        expect(() => cardParser.read(image.subarray(0, -1))).toThrow();
    });

    test('reads a keyed JPEG comment before the image scan', () => {
        const marker = Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, 0]);
        marker.writeUInt16BE(text.length + 2, 4);
        expect(JSON.parse(cardParser.read(Buffer.concat([marker, text, Buffer.from([0xff, 0xda])]))).name).toBe('Test');
    });
});
