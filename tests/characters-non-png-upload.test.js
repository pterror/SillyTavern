import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { avatarPathOf } from '../src/character-avatars.js';
import { computeAvatarIdentityHashFromImageBuffer } from '../src/character-card-parser.js';
import { characterActions } from './character-actions.fixture.js';
import { emptyUser } from './converted-user.fixture.js';

const ROOT = path.join(import.meta.dirname, '..');
const WEBP_1X1 = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
/** @type {Awaited<ReturnType<typeof characterActions>>} */
let characters;
/** @type {{ character: string, avatar: string }} */
let alice;

beforeEach(async () => {
    user = await emptyUser('st-non-png-upload-test-');
    characters = await characterActions(user);
    alice = await characters.make('Alice', { description: 'before' });
});

afterEach(() => user.close());

/**
 * @param {Buffer} bytes
 * @param {string} name
 */
async function pictured(bytes, name) {
    expect(await characters.act('characters.picture', { character: alice.character, crop: null }, { bytes, name })).toEqual({ changed: [] });
    expect((await characters.card(alice.character)).data.description).toBe('before');
    return fs.readFileSync(/** @type {string} */ (await avatarPathOf(user.store.lib, user.directories, alice.avatar)));
}

describe('characters.picture', () => {
    test.each([
        ['new.jpg', fs.readFileSync(path.join(ROOT, 'default/content/backgrounds/_black.jpg'))],
        ['new.webp', WEBP_1X1],
    ])('keeps %s byte for byte', async (name, bytes) => {
        expect((await pictured(bytes, name)).equals(bytes)).toBe(true);
    });

    test('keeps the picture of a png', async () => {
        const bytes = fs.readFileSync(path.join(ROOT, 'public/img/user-default.png'));
        expect(computeAvatarIdentityHashFromImageBuffer(await pictured(bytes, 'new.png'))).toBe(computeAvatarIdentityHashFromImageBuffer(bytes));
    });
});
