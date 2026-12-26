import { describe, test, expect, beforeEach, afterEach, jest } from 'bun:test';
import fs from 'node:fs';
import { characterActions } from './character-actions.fixture.js';
import { emptyUser } from './converted-user.fixture.js';

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
/** @type {Awaited<ReturnType<typeof characterActions>>} */
let characters;
/** @type {string} */
let alice;

beforeEach(async () => {
    user = await emptyUser('st-write-failure-test-');
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    characters = await characterActions(user);
    alice = (await characters.make('Alice', { description: 'stored' })).character;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

/**
 * @param {() => Promise<any>} change
 * @returns {Promise<boolean>} whether it failed while nothing could be stored
 */
async function failsUnstored(change) {
    const { store } = user.store.lib;
    const { commit } = store;
    store.commit = async () => { throw new Error('injected write failure'); };
    try {
        return typeof (await change())?.rejected === 'string';
    } catch {
        return true;
    } finally {
        store.commit = commit;
    }
}

const imageFiles = () => fs.readdirSync(user.directories.characters).sort();

describe('characters with store.commit failing', () => {
    test('a text edit fails', async () => {
        expect(await failsUnstored(() => characters.describe(alice, 'edited'))).toBe(true);
        expect((await characters.card(alice)).data.description).toBe('stored');
    });

    test('a rename fails', async () => {
        expect(await failsUnstored(() => characters.act('characters.rename', { character: alice, name: 'Bob', pastMessages: false }))).toBe(true);
        expect((await characters.card(alice)).name).toBe('Alice');
    });

    test('a new character fails without leaving an image', async () => {
        const before = imageFiles();
        const image = { bytes: fs.readFileSync(new URL('../public/img/ai4.png', import.meta.url)), name: 'a.png' };
        expect(await failsUnstored(() => characters.make('Carol', { image }))).toBe(true);
        expect(imageFiles()).toEqual(before);
    });

    test('a duplicate fails without leaving a copy', async () => {
        const before = imageFiles();
        expect(await failsUnstored(() => characters.act('characters.duplicate', { character: alice }))).toBe(true);
        expect(imageFiles()).toEqual(before);
    });
});
