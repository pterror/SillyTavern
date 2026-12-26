import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import { avatarPathOf } from '../src/character-avatars.js';
import { characterActions } from './character-actions.fixture.js';
import { emptyUser } from './converted-user.fixture.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
/** @type {Awaited<ReturnType<typeof characterActions>>} */
let characters;

beforeEach(async () => {
    user = await emptyUser('st-broken-avatar-test-');
    characters = await characterActions(user);
});

afterEach(() => user.close());

const files = () => fs.readdirSync(user.directories.characters).sort();
const UNREADABLE = /couldn't read my-avatar\.webp as an image/;

describe.each([
    ['not an image', Buffer.from('this is not an image at all')],
    ['a broken png', Buffer.concat([PNG_SIGNATURE, Buffer.from('garbage after the signature')])],
])('a picture that is %s', (_label, bytes) => {
    const image = { bytes, name: 'my-avatar.webp' };

    test('makes no character', async () => {
        const before = files();
        await expect(characters.make('Bob', { image })).rejects.toThrow(UNREADABLE);
        expect((await user.store.lib.query({ includeTotal: true })).total).toBe(0);
        expect(files()).toEqual(before);
    });

    test('is refused by characters.picture, which keeps the one before', async () => {
        const good = fs.readFileSync(new URL('../public/img/ai4.png', import.meta.url));
        const { character, avatar } = await characters.make('Alice', { image: { bytes: good, name: 'a.png' } });
        const { rejected } = await characters.act('characters.picture', { character, crop: null }, image);
        expect(rejected).toMatch(UNREADABLE);
        expect(fs.readFileSync(/** @type {string} */ (await avatarPathOf(user.store.lib, user.directories, avatar))).equals(good)).toBe(true);
    });
});
