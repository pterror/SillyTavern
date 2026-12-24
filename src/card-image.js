import { Jimp, JimpMime } from './jimp.js';
import { nativeCardMime } from './character-card-parser.js';
import { decodeFrames, encodeAnimatedWebp, encodeApng } from './image-frames.js';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Of an image converted to WebP or JPEG, 0–100. */
const QUALITY = 95;

/**
 * @param {Buffer} buffer
 * @param {'png' | 'webp' | 'jpeg'} [format]
 * @returns {Promise<Buffer>} `buffer` itself when it is in `format`; an animated image stays so except as JPEG, which
 *   has its first frame, on white where that is transparent
 */
export async function cardImage(buffer, format = 'png') {
    const mime = buffer.subarray(0, 8).equals(PNG_SIGNATURE) ? 'image/png' : nativeCardMime(buffer);
    if (mime === `image/${format}`) return buffer;
    const decoded = await decodeFrames(buffer);
    if (decoded && format === 'png') return encodeApng(decoded);
    if (decoded && format === 'webp') return encodeAnimatedWebp(decoded, QUALITY);
    const image = decoded
        ? Jimp.fromBitmap({ data: Buffer.from(decoded.frames[0].rgba), width: decoded.width, height: decoded.height })
        : await Jimp.fromBuffer(buffer);
    if (format === 'png') return Buffer.from(await image.getBuffer(JimpMime.png));
    if (format === 'webp') return Buffer.from(await image.getBuffer('image/webp', { quality: QUALITY }));
    const { width, height } = image.bitmap;
    return Buffer.from(await new Jimp({ width, height, color: 0xffffffff }).composite(image).getBuffer(JimpMime.jpeg, { quality: QUALITY, jpegColorSpace: 'ycbcr' }));
}
