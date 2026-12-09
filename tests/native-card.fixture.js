import fs from 'node:fs';
import encode from '../src/png/encode.js';

/** @param {string} format */
export function nativeCard(format) {
    const data = Buffer.from('chara\0' + Buffer.from(JSON.stringify({ name: 'Ghost' })).toString('base64'));
    if (format === 'jpeg') {
        const image = fs.readFileSync(new URL('../default/content/backgrounds/royal.jpg', import.meta.url));
        const header = Buffer.from([0xff, 0xfe, 0, 0]);
        header.writeUInt16BE(data.length + 2, 2);
        return { image, card: Buffer.concat([image.subarray(0, 2), header, data, image.subarray(2)]) };
    }
    const image = Buffer.from('UklGRkAAAABXRUJQVlA4IDQAAADQAQCdASoCAAIAAAAAJYgCdLoB+AADsAD+/7PWD/5Nl8my+TZf8my/+/1Xv6r39V/tCAAA', 'base64');
    const text = encode([{ name: 'tEXt', data }]).subarray(8);
    const header = Buffer.alloc(8);
    header.write('PNGC');
    header.writeUInt32LE(text.length, 4);
    const card = Buffer.concat([image, header, text, Buffer.alloc(text.length % 2)]);
    card.writeUInt32LE(card.length - 8, 4);
    return { image, card };
}
