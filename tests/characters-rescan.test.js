import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';


/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;

beforeAll(async () => {
    user = await (await import('./converted-user.fixture.js')).convertedUser('characters-rescan-');
});

afterAll(async () => {
    await user.close();
});

/** @param {string} name */
async function cardPng(name) {
    const { write } = await import('../src/character-card-parser.js');
    const image = fs.readFileSync(path.join(process.cwd(), '..', 'public', 'img', 'ai4.png'));
    const card = { spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, description: 'dropped in', first_mes: 'Hello.' } };
    return write(image, JSON.stringify(card));
}

describe('characters folder scan on watch start', () => {
    test('repairs old WebP and JPEG filenames and preserves the entity and original bytes', async () => {
        const { nativeCard } = await import('./native-card.fixture.js');
        const { avatarPathOf } = await import('../src/character-avatars.js');
        const { TYPE } = await import('../src/library-codes.js');
        const { watchDroppedCharacters } = await import('../src/endpoints/characters.js');
        const { directories, store: { lib } } = user;
        const formats = ['webp', 'jpeg'];
        const keys = formats.map(format => `legacy-${format}.png`);
        for (const [i, key] of keys.entries()) {
            await lib.writeCard({ avatar: key }, JSON.stringify({ name: key }));
            fs.writeFileSync(path.join(directories.characters, key), nativeCard(formats[i]).card);
        }
        const ids = await lib.ids(TYPE.character, keys);
        const watch = watchDroppedCharacters(directories);
        try {
            await watch.first;
            expect(await lib.ids(TYPE.character, keys)).toEqual(ids);
            for (const [i, key] of keys.entries()) {
                const file = await avatarPathOf(lib, directories, key);
                expect(path.extname(file)).toBe(`.${formats[i]}`);
                expect(fs.readFileSync(file).equals(nativeCard(formats[i]).card)).toBe(true);
                expect(fs.existsSync(path.join(directories.characters, key))).toBe(false);
            }
        } finally {
            await watch.close();
        }
    });

    test('imports dropped and changed files and keeps converted ones', async () => {
        const { TYPE } = await import('../src/library-codes.js');
        const { watchDroppedCharacters } = await import('../src/endpoints/characters.js');
        const { deleteCharacters } = await import('../src/bin.js');
        const lib = user.store.lib;
        const deleted = await lib.ids(TYPE.character, ['Bob.png', 'Cara.png']);
        await deleteCharacters(user.store, user.directories, deleted, { along: {}, actor: { user: 'u', session: null } });
        fs.writeFileSync(path.join(user.directories.characters, 'Cara.png'), await cardPng('New Cara'));
        fs.writeFileSync(path.join(user.directories.characters, 'Dropped.png'), await cardPng('Dropped'));

        const watch = watchDroppedCharacters(user.directories);
        try {
            await watch.first;
        } finally {
            await watch.close();
        }
        const ids = await lib.ids(TYPE.character, ['Bob.png', 'Cara.png', 'Dropped.png']);
        expect(ids[0]).toBeNull();
        expect(ids[1]).not.toBeNull();
        expect(ids[2]).not.toBeNull();
    });
});
