/* global BigInt */
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/**
 * What the page does to characters, for one user.
 * @param {{ directories: any, store: import('../src/user-stores.js').UserStore }} user a fixture user (`converted-user.fixture.js`)
 */
export async function characterActions({ directories, store: { lib } }) {
    const { charactersFeature } = await import('../packages/features/characters/server.ts');
    const { characterPorts } = await import('../src/library-ports.js');
    const { characterWork } = await import('../src/character-work.js');
    const { makeCharacter, requestOf } = await import('../src/endpoints/characters.js');
    const { ports } = characterWork({ jobsChanged() {}, userNameOf: async () => 'Me' });
    const feature = charactersFeature({ ...characterPorts({ historiesDeleted: async () => {} }), ...ports });

    /** A file as the server keeps an upload. */
    const uploadOf = (/** @type {Buffer} */ bytes, /** @type {string} */ name) => {
        const file = path.join(fs.mkdtempSync(path.join(testTmpdir(), 'st-character-upload-')), 'upload');
        fs.writeFileSync(file, bytes);
        return { path: file, name, type: '', size: bytes.length };
    };
    return {
        /**
         * @param {string} type
         * @param {object} payload
         * @param {{ bytes: Buffer, name: string }} [file]
         * @returns {Promise<any>} what the action resolves to; `rejected` is why it was refused
         */
        act(type, payload, file) {
            const context = { user: { handle: 'u', directories }, session: 's', actsFor: 's', device: null, chat: null, upload: file ? uploadOf(file.bytes, file.name) : null };
            return /** @type {any} */ (feature.actions)[type](context, payload);
        },
        /**
         * @param {string} name
         * @param {{ description?: string, image?: { bytes: Buffer, name: string }, crop?: any }} [o]
         * @returns {Promise<{ character: string, avatar: string }>}
         */
        async make(name, { description = '', image, crop } = {}) {
            const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, description, data: { name, description, extensions: {} } });
            const id = await makeCharacter(requestOf({ directories, handle: 'u' }), {
                card, crop, ...(image ? { image: uploadOf(image.bytes, image.name).path, imageName: image.name } : {}),
            });
            const [avatar] = await lib.avatars([id]);
            return { character: String(id), avatar: String(avatar) };
        },
        describe: (/** @type {string} */ character, /** @type {string} */ description) =>
            lib.editCardField(BigInt(character), 'description', () => ({ value: description }), { user: 'u', session: null }),
        /** @returns {Promise<any>} its card */
        card: async (/** @type {string} */ character) => (await lib.cards([BigInt(character)]))[0],
        /** @returns {Promise<any>} its row in the list */
        row: async (/** @type {string} */ character) => /** @type {any} */ ((await lib.rows([BigInt(character)]))[0])?.item,
    };
}
