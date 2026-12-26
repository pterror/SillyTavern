import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import * as cardParser from '../src/character-card-parser.js';
import { avatarFile } from '../src/character-avatars.js';
import { characterActions } from './character-actions.fixture.js';
import { emptyUser } from './converted-user.fixture.js';

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
/** @type {Awaited<ReturnType<typeof characterActions>>} */
let characters;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {
    const { router } = await import('../src/endpoints/characters.js');
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await emptyUser('st-residency-test-');
    characters = await characterActions(user);
});

afterEach(() => user.close());

const image = { bytes: fs.readFileSync(new URL('../public/img/ai4.png', import.meta.url)), name: 'avatar.png' };
const makeAlice = () => characters.make('Alice', { description: 'original', image });
const fileOf = (/** @type {string} */ avatar) => avatarFile(user.directories, avatar);
const NO_CARD = 'PNG metadata does not contain any';

function fileStamp(avatar) {
    const { mtimeMs, size } = fs.statSync(fileOf(avatar));
    return { mtimeMs, size };
}

async function exported(character, format) {
    const response = await fetch(`${baseUrl}/api/characters/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ character, format }),
    });
    expect(response.status).toBe(200);
    return Buffer.from(await response.arrayBuffer());
}

describe('edits of the card', () => {
    test('are in the store and leave the picture\'s file alone', async () => {
        const { character, avatar } = await makeAlice();
        const before = fileStamp(avatar);

        await characters.describe(character, 'v2');
        await characters.describe(character, 'v3');
        await characters.act('characters.rename', { character, name: 'Alicia', pastMessages: false });

        expect(fileStamp(avatar)).toEqual(before);
        await expect(cardParser.parse(fileOf(avatar), 'png')).rejects.toThrow(NO_CARD);
        const card = await characters.card(character);
        expect([card.name, card.data.name, card.data.description]).toEqual(['Alicia', 'Alicia', 'v3']);
    });

    test('are in a PNG and a JSON export, which leave the file alone', async () => {
        const { character, avatar } = await makeAlice();
        await characters.describe(character, 'EDITED');
        const before = fileStamp(avatar);

        expect(JSON.parse(cardParser.read(await exported(character, 'png'))).data.description).toBe('EDITED');
        expect(JSON.parse(String(await exported(character, 'json'))).data.description).toBe('EDITED');
        expect(fileStamp(avatar)).toEqual(before);
    });

    test('are in a duplicate, whose picture has no card', async () => {
        const { character } = await makeAlice();
        await characters.describe(character, 'EDITED');

        const { outcome } = await characters.act('characters.duplicate', { character });
        await expect(cardParser.parse(fileOf((await characters.row(outcome.character)).avatar), 'png')).rejects.toThrow(NO_CARD);
        expect((await characters.card(outcome.character)).data.description).toBe('EDITED');
    });
});
