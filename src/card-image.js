import { Jimp, JimpMime } from './jimp.js';
import { decodeFrames, encodeApng } from './image-frames.js';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * @param {Buffer} buffer
 * @returns {Promise<Buffer>}
 */
export async function cardImage(buffer) {
    if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return buffer;
    const frames = await decodeFrames(buffer);
    if (frames) return encodeApng(frames);
    const image = await Jimp.fromBuffer(buffer);
    return Buffer.from(await image.getBuffer(JimpMime.png));
}
