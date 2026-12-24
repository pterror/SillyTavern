import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

// A JPEG card is the picture followed by a CharX archive, as RisuAI exports and imports it (its src/ts/characterCards.ts,
// `charxJpeg`). A JPEG segment holds at most 64 KB, less than many cards.

const CARD = 'card.json';
// card.json has to be a V3 card with the picture as an asset; this is the card as it was, for importing it again.
const OWN_CARD = 'card.sillytavern.json';
const PICTURE = 'assets/icon/image/main.jpeg';

const FILE_HEADER = Buffer.from('PK\x03\x04', 'latin1');
const END_RECORD = Buffer.from('PK\x05\x06', 'latin1');
const END_RECORD_SIZE = 22;
const MAX_ARCHIVE_COMMENT = 0xffff;
const DIRECTORY_ENTRY_SIZE = 46;

/**
 * @param {Buffer} image a JPEG
 * @returns {{ start: number, json: string } | null} the card's JSON and where the archive with it begins; null when
 *   there is none
 */
export function archivedCard(image) {
    const tail = Math.max(0, image.length - END_RECORD_SIZE - MAX_ARCHIVE_COMMENT);
    const found = image.subarray(tail).lastIndexOf(END_RECORD);
    const end = tail + found;
    if (found === -1 || end + END_RECORD_SIZE > image.length) return null;
    const directory = end - image.readUInt32LE(end + 12);
    // Where the archive's offsets count from: its own start, or the file's when they were adjusted to it.
    const base = directory - image.readUInt32LE(end + 16);
    if (base < 0 || directory + DIRECTORY_ENTRY_SIZE > image.length) return null;
    const start = base + image.readUInt32LE(directory + 42);
    if (!image.subarray(start, start + FILE_HEADER.length).equals(FILE_HEADER)) return null;
    const files = unzipSync(image.subarray(base), { filter: file => file.name === CARD || file.name === OWN_CARD });
    const card = files[OWN_CARD] ?? files[CARD];
    return card ? { start, json: strFromU8(card) } : null;
}

/**
 * @param {any} card
 */
function v3Card(card) {
    const data = card.data ?? card;
    const replaced = (/** @type {any} */ asset) => (asset?.type === 'icon' && asset.name === 'main') || /^(?:embedd?ed:\/\/|__asset:)/i.test(String(asset?.uri));
    return {
        ...card,
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            ...data,
            extensions: data.extensions ?? {},
            group_only_greetings: data.group_only_greetings ?? [],
            // `embeded` is how the V3 spec spells it.
            assets: [
                { type: 'icon', name: 'main', uri: `embeded://${PICTURE}`, ext: 'jpeg' },
                ...(Array.isArray(data.assets) ? data.assets.filter((/** @type {any} */ asset) => !replaced(asset)) : []),
            ],
        },
    };
}

/**
 * @param {Buffer} image a JPEG without a card
 * @param {string} json
 * @returns {Buffer}
 */
export function writeJpegCard(image, json) {
    return Buffer.concat([image, zipSync({
        [CARD]: strToU8(JSON.stringify(v3Card(JSON.parse(json)))),
        [OWN_CARD]: strToU8(json),
        [PICTURE]: [image, { level: 0 }],
    })]);
}
