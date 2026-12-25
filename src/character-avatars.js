import fs from 'node:fs';
import path from 'node:path';

import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { DEFAULT_AVATAR_PATH } from './constants.js';
import { deletedPictures, isDeletedPicture } from './deleted-pictures.js';
import { copyCharacterFile } from './local-import-copy.js';
import { stillHash, animatedHash } from './image-identity.js';
import extract from 'png-chunks-extract';
import { cardExtension, nativeCardMime, computeAnimatedHashFromChunks, computeAvatarIdentityHashFromChunks } from './character-card-parser.js';
import { TYPE } from './library-engine.js';

const LANE = -1;

/**
 * A replacement can change the image format while chats still refer to the original key, so such images live under
 * `.avatars/<avatar>/` to keep equal stems from colliding.
 * @param {{ characters: string }} directories
 * @param {string} avatar
 * @param {string} extension
 */
export function imageDestination(directories, avatar, extension) {
    const ext = path.extname(avatar).slice(1).toLowerCase();
    if (ext === extension || (ext === 'jpg' && extension === 'jpeg')) return path.join(directories.characters, avatar);
    return path.join(directories.characters, '.avatars', avatar, `image.${extension}`);
}

/**
 * Moves a legacy image to the `imageDestination` path; the character key still resolves chats and thumbnails.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {{ characters: string }} directories
 * @param {string} avatar
 */
export function repairAvatarExtension(lib, directories, avatar) {
    return inAvatarLane(lib, avatar, async () => {
        const source = path.join(directories.characters, avatar);
        const handle = await fs.promises.open(source, 'r').catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
        });
        if (!handle) return;
        const header = Buffer.alloc(12);
        try {
            await handle.read(header, 0, header.length, 0);
        } finally {
            await handle.close();
        }
        if (!nativeCardMime(header)) return;
        const target = imageDestination(directories, avatar, cardExtension(header, avatar));
        if (target === source) return;
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        try {
            await fs.promises.link(source, target);
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            const from = await fs.promises.stat(source, { bigint: true });
            const to = await fs.promises.stat(target, { bigint: true });
            if (from.dev !== to.dev || from.ino !== to.ino) throw new Error(`Another image already exists at ${target}`);
        }
        await fs.promises.unlink(source);
    });
}

/** @param {{ characters: string }} directories @param {string} avatar */
export function avatarFile(directories, avatar) {
    const file = path.join(directories.characters, avatar);
    if (fs.existsSync(file)) return file;
    for (const ext of ['png', 'webp', 'jpeg']) {
        const candidate = imageDestination(directories, avatar, ext);
        if (candidate !== file && fs.existsSync(candidate)) return candidate;
    }
    return file;
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {{ characters: string }} directories
 * @param {string} avatar
 * @returns {Promise<string | null>} also of a deleted character that chats still show; null if there is no such character
 */
export async function avatarPathOf(lib, directories, avatar) {
    const [id] = await lib.ids(TYPE.character, [avatar]);
    if (id === null) {
        const picture = (await deletedPictures(lib))[avatar];
        const file = avatarFile(directories, avatar);
        const now = await fs.promises.stat(file).catch(() => null);
        if (now === null || !isDeletedPicture(picture, now)) return null;
        return picture.keep ? file : DEFAULT_AVATAR_PATH;
    }
    const file = avatarFile(directories, avatar);
    return fs.existsSync(file) ? file : DEFAULT_AVATAR_PATH;
}

/**
 * The image bytes are stored as given, never rewritten, with their chunk hashes.
 * @param {Buffer} image
 * @returns {{ image: Buffer, avatarIdentityHash: string, animatedHash: string | null }}
 */
export function avatarImage(image) {
    if (nativeCardMime(image)) return { image, avatarIdentityHash: stillHash(image), animatedHash: animatedHash(image) };
    const chunks = extract(new Uint8Array(image));
    return { image, avatarIdentityHash: computeAvatarIdentityHashFromChunks(chunks), animatedHash: computeAnimatedHashFromChunks(chunks) };
}

/**
 * @template T
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {{ characters: string }} directories
 * @param {string} avatar
 * @param {ReturnType<typeof avatarImage>} image
 * @param {() => Promise<T>} write
 * @returns {Promise<T>}
 */
export function writeWithAvatar(lib, directories, avatar, image, write) {
    return lib.serialized(LANE, avatar, async () => {
        const previous = avatarFile(directories, avatar);
        const file = imageDestination(directories, avatar, cardExtension(image.image));
        const next = `${file}.next`;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeFileAtomicSync(next, image.image);
        let result;
        try {
            result = await write();
        } catch (error) {
            fs.rmSync(next, { force: true });
            throw error;
        }
        fs.renameSync(next, file);
        if (previous !== file) fs.rmSync(previous, { force: true });
        return result;
    });
}

/**
 * @template T
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {{ characters: string }} directories
 * @param {string} avatar
 * @param {string} source
 * @param {() => Promise<T>} write
 * @param {{ size: number, mtimeMs: number }} [unchanged]
 * @param {string} [extension]
 * @returns {Promise<T | null>}
 */
export function linkWithAvatar(lib, directories, avatar, source, write, unchanged, extension = path.extname(avatar).slice(1).toLowerCase()) {
    return lib.serialized(LANE, avatar, async () => {
        const previous = avatarFile(directories, avatar);
        const file = imageDestination(directories, avatar, extension);
        if (path.resolve(source) === path.resolve(file)) return await write();
        const next = `${file}.next`;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.rmSync(next, { force: true });
        await copyCharacterFile(source, next, null, { hardlink: false });
        let result;
        try {
            if (unchanged) {
                const now = fs.statSync(source);
                if (now.size !== unchanged.size || now.mtimeMs !== unchanged.mtimeMs) {
                    fs.rmSync(next, { force: true });
                    return null;
                }
            }
            result = await write();
        } catch (error) {
            fs.rmSync(next, { force: true });
            throw error;
        }
        fs.renameSync(next, file);
        if (previous !== file) fs.rmSync(previous, { force: true });
        return result;
    });
}

/**
 * @template T
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} avatar
 * @param {() => Promise<T>} write
 * @returns {Promise<T>}
 */
export function inAvatarLane(lib, avatar, write) {
    return lib.serialized(LANE, avatar, write);
}
