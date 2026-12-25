/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { Buffer } from 'node:buffer';

const BLANK_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
);

/** @type {import('../src/character-card-parser.js').write} */
let writeCard;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/library-codes.js').TYPE} */
/** @type {import('express').Router} */
let router;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {

    ({ router } = await import('../src/endpoints/characters.js'));
    ({ write: writeCard } = await import('../src/character-card-parser.js'));
    fixture = await import('./converted-user.fixture.js');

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
    user = await fixture.emptyUser('st-characters-duplicate-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

async function writeTestCharacter(avatar) {
    const json = JSON.stringify({ name: 'Ghost', spec: 'chara_card_v2' });
    await fixture.writeCardWithImage(user, avatar, json, writeCard(BLANK_PNG, json));
    return fixture.characterIn(user.store, avatar);
}

async function duplicate(character) {
    const response = await fetch(`${baseUrl}/api/characters/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ character }),
    });
    expect(response.status).toBe(200);
    const [{ item }] = await user.store.lib.rows([BigInt((await response.json()).character)]);
    return item.avatar;
}

describe('/api/characters/duplicate', () => {
    test('increments a plain numeric suffix', async () => {
        expect(await duplicate(await writeTestCharacter('Ghost_1.png'))).toBe('Ghost_2.png');
    });

    test('does not wedge on a suffix long enough to lose float precision', async () => {
        const name = `Ghost_${'9'.repeat(24)}`;
        const character = await writeTestCharacter(`${name}.png`);
        expect(await duplicate(character)).toBe(`${name}_1.png`);
        expect(await duplicate(character)).toBe(`${name}_2.png`);
    }, 10_000);
});
