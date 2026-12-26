/**
 * Files attached to messages.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { wireOwnerOf } from './chat-drafts.js';
import { MEDIA_EXTENSIONS } from './constants.js';
import { saveUserImageFile } from './endpoints/images.js';
import { imageMetadata } from './image-identity.js';
import { clientRelativePath } from './util.js';
import { changeWaitingFiles } from './waiting-files.js';

/** @typedef {import('@st/chats/protocol').WaitingFile} WaitingFile */

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {import('@st/server-ui').Upload} upload
 * @returns {Promise<WaitingFile | { refused: string }>}
 */
async function stored({ directories, store }, { path: file, name, type, size }) {
    const created = Date.now();
    const filename = `${created}_${randomUUID().slice(0, 8)}`;
    const media = /^(image|video|audio)\//.exec(type)?.[1];
    if (media === undefined) {
        const target = path.join(directories.files, `${filename}.txt`);
        await fs.promises.copyFile(file, target);
        return { list: 'files', entry: { url: clientRelativePath(directories.root, target), size, name, created } };
    }
    const format = path.extname(name).slice(1).toLowerCase();
    if (!MEDIA_EXTENSIONS.includes(format)) return { refused: 'This kind of file can\'t be shown.' };
    const buffer = await fs.promises.readFile(file);
    if (media === 'image' && await imageMetadata(buffer, { color: false }).then(() => false, () => true)) return { refused: 'This picture can\'t be read.' };
    const { path: url } = await saveUserImageFile(directories, store.lib, { buffer, format, filename });
    return { list: 'media', entry: { url, type: media, title: name, source: 'upload' } };
}

/**
 * Stores the uploaded file: a picture, video or sound as it is, any other as text, which it must be.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {{ history: string, waits: boolean }} asked `waits`: it goes with what is typed at the end the tab is at
 * @param {{ upload: import('@st/server-ui').Upload | null }} context
 * @returns {Promise<import('@st/chats/server').Written>}
 */
export async function attachFile(chat, { waits }, { upload }) {
    if (!upload) return { refused: 'Choose a file.' };
    const { store, tree, session } = chat;
    const file = await stored(chat, upload);
    if ('refused' in file) return file;
    if (waits) {
        const owner = await wireOwnerOf(store, await store.chats.endOwner({ tree, actor: session.reader() }));
        if (owner === null) return { refused: 'What this was attached under is gone.' };
        await changeWaitingFiles(store.lib, tree, owner, { add: [file] });
    }
    return { outcome: file };
}
