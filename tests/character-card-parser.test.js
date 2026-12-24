import { describe, test, expect, beforeAll } from 'bun:test';
import { Buffer } from 'node:buffer';
import encode from '../src/png/encode.js';
import { nativeCard } from './native-card.fixture.js';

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
});

describe('read() on WebP and JPEG cards', () => {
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

describe('writeInFormat() on WebP and JPEG', () => {
    const json = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Zoë', data: { name: 'Zoë', extensions: {}, assets: [{ type: 'icon', name: 'main', uri: 'ccdefault:' }, { type: 'background', name: 'sea', uri: 'https://example.com/sea.png' }] } });

    test.each(['webp', 'jpeg'])('replaces the card a %s had', format => {
        const { card } = nativeCard(format);
        const once = cardParser.writeInFormat(card, json);
        expect(JSON.parse(cardParser.read(once))).toEqual(JSON.parse(json));
        expect(cardParser.writeInFormat(once, json).equals(once)).toBe(true);
    });

    test('a JPEG carries a CharX archive with the V3 card and the picture as its main icon', async () => {
        const { unzipSync } = await import('fflate');
        const { image, card } = nativeCard('jpeg');
        const written = cardParser.writeInFormat(card, json);
        expect(written.subarray(0, image.length).equals(image)).toBe(true);
        const files = unzipSync(written.subarray(image.length));
        const v3 = JSON.parse(Buffer.from(files['card.json']).toString());
        expect(v3).toMatchObject({ spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Zoë', group_only_greetings: [] } });
        expect(v3.data.assets).toEqual([
            { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.jpeg', ext: 'jpeg' },
            { type: 'background', name: 'sea', uri: 'https://example.com/sea.png' },
        ]);
        expect(Buffer.from(files['assets/icon/image/main.jpeg']).equals(image)).toBe(true);
    });

    test('reads a JPEG with another tool\'s CharX archive', async () => {
        const { strToU8, zipSync } = await import('fflate');
        const { image } = nativeCard('jpeg');
        const archive = zipSync({ 'assets/other/image/a.png': new Uint8Array(9), 'card.json': strToU8('{"spec":"chara_card_v3","data":{"name":"Test"}}') });
        const written = Buffer.concat([image, archive]);
        expect(JSON.parse(cardParser.read(written)).data.name).toBe('Test');
        expect(cardParser.stripNativeCardMetadata(written, 'image/jpeg').equals(image)).toBe(true);
    });

    test('reads SillyTavern 1.x\'s WebP exports, whose EXIF comment is the JSON\'s bytes as numbers', () => {
        // The EXIF as piexifjs writes it: big-endian, the comment without a character code.
        const comment = Buffer.from([...Buffer.from('{"name":"Zoë"}')].join(','));
        const exif = Buffer.concat([Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x87\x69\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0\0\x01\x92\x86\0\x07\0\0\0', 'latin1'), Buffer.from([comment.length]), Buffer.from('\0\0\0\x2c\0\0\0\0', 'latin1'), comment]);
        const header = Buffer.from('EXIF....', 'latin1');
        header.writeUInt32LE(exif.length, 4);
        const card = Buffer.concat([nativeCard('webp').image, header, exif, Buffer.alloc(exif.length % 2)]);
        card.writeUInt32LE(card.length - 8, 4);
        expect(JSON.parse(cardParser.read(card)).name).toBe('Zoë');
    });

    test('an image generator\'s JSON in a WebP\'s EXIF comment is no card', () => {
        const generated = cardParser.writeInFormat(nativeCard('webp').image, '{"prompt":"a ghost"}');
        expect(() => cardParser.read(generated)).toThrow(expect.objectContaining({ code: 'NO_CARD_DATA' }));
        expect(cardParser.stripNativeCardMetadata(generated, 'image/webp')).toBe(generated);
    });
});
