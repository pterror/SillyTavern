import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { Buffer } from 'node:buffer';
import { write as writeCard } from '../src/character-card-parser.js';
import { characterActions } from './character-actions.fixture.js';
import { characterIn, emptyUser, writeCardWithImage } from './converted-user.fixture.js';

const BLANK_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
);

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
/** @type {Awaited<ReturnType<typeof characterActions>>} */
let characters;

beforeEach(async () => {
    user = await emptyUser('st-characters-duplicate-test-');
    characters = await characterActions(user);
});

afterEach(() => user.close());

async function writeTestCharacter(avatar) {
    const json = JSON.stringify({ name: 'Ghost', spec: 'chara_card_v2' });
    await writeCardWithImage(user, avatar, json, writeCard(BLANK_PNG, json));
    return characterIn(user.store, avatar);
}

async function duplicate(character) {
    const { outcome } = await characters.act('characters.duplicate', { character });
    return (await characters.row(outcome.character)).avatar;
}

describe('characters.duplicate', () => {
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
