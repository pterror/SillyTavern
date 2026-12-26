import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {import('express').Router} */
let router;
/** @type {(obj: Record<string, unknown>, keys: string[]) => Record<string, number>} */
let hashSettingsKeys;
/** @type {typeof import('../src/settings-store.js')} */
let settingsStore;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
let tempDir;
let directories;

beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-settings-save-partial-test-'));
    fs.mkdirSync(path.join(tempDir, 'backups'), { recursive: true });
    directories = { root: tempDir, backups: path.join(tempDir, 'backups') };

    ({ hashSettingsKeys } = await import('../public/scripts/hash-utils.js'));
    settingsStore = await import('../src/settings-store.js');
    ({ router } = await import('../src/endpoints/settings.js'));
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = {
            directories,
            profile: { handle: 'test-user' },
        };
        next();
    });
    app.use('/api/settings', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

/**
 * @param {object} keys
 * @param {Record<string, number>} [expectedHashes]
 */
async function postPartialSave(keys, expectedHashes) {
    return fetch(`${baseUrl}/api/settings/save-partial`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(expectedHashes ? { keys, expectedHashes } : { keys }),
    });
}

function writeSettingsFile(obj) {
    fs.rmSync(path.join(tempDir, 'settings'), { recursive: true, force: true });
    fs.rmSync(path.join(tempDir, 'settings.json'), { force: true });
    settingsStore.writeAllSettings(directories, obj);
    return JSON.stringify(obj, null, 4);
}

function readSettingsFile() {
    return settingsStore.readAllSettings(directories);
}

describe('POST /api/settings/save-partial', () => {
    test('merges the sent keys into existing content, leaving other keys untouched', async () => {
        writeSettingsFile({ power_user: { theme: 'dark' }, extension_settings: { foo: 1 }, unrelated: 'kept' });

        const response = await postPartialSave({ power_user: { theme: 'light' } });

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({
            power_user: { theme: 'light' },
            extension_settings: { foo: 1 },
            unrelated: 'kept',
        });
    });

    test('treats a missing settings store as an empty object to merge into', async () => {
        fs.rmSync(path.join(tempDir, 'settings'), { recursive: true, force: true });
        fs.rmSync(path.join(tempDir, 'settings.json'), { force: true });

        const response = await postPartialSave({ power_user: { theme: 'dark' } });

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({ power_user: { theme: 'dark' } });
    });

    test('rejects with 400 when "keys" is missing or not an object', async () => {
        const missing = await fetch(`${baseUrl}/api/settings/save-partial`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        expect(missing.status).toBe(400);

        const arrayBody = await fetch(`${baseUrl}/api/settings/save-partial`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keys: ['not', 'an', 'object'] }),
        });
        expect(arrayBody.status).toBe(400);
    });

    test('proceeds when expectedHashes matches the current value of the touched key', async () => {
        const current = writeSettingsFile({ power_user: { theme: 'dark' }, extension_settings: { foo: 1 } });
        const currentObj = JSON.parse(current);
        const expectedHashes = hashSettingsKeys(currentObj, ['power_user']);

        const response = await postPartialSave({ power_user: { theme: 'light' } }, expectedHashes);

        expect(response.status).toBe(200);
        expect(readSettingsFile().power_user).toEqual({ theme: 'light' });
    });

    test('rejects with 409 and leaves the file untouched when the touched key has changed', async () => {
        writeSettingsFile({ power_user: { theme: 'dark' } });
        const staleHashes = hashSettingsKeys({ power_user: { theme: 'stale belief' } }, ['power_user']);
        const actualContent = writeSettingsFile({ power_user: { theme: 'changed by another tab' } });

        const response = await postPartialSave({ power_user: { theme: 'clobber attempt' } }, staleHashes);

        expect(response.status).toBe(409);
        const body = await response.json();
        expect(body.result).toBe('conflict');
        expect(body.conflictingKeys).toEqual(['power_user']);
        expect(settingsStore.readAllSettingsAsJson(directories)).toBe(actualContent);
    });

    test('ignores a conflicting change to an untouched key', async () => {
        const original = writeSettingsFile({ power_user: { theme: 'dark' }, extension_settings: { foo: 1 } });
        const believedHashes = hashSettingsKeys(JSON.parse(original), ['power_user']);
        writeSettingsFile({ power_user: { theme: 'dark' }, extension_settings: { foo: 999 } });

        const response = await postPartialSave({ power_user: { theme: 'light' } }, believedHashes);

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({ power_user: { theme: 'light' }, extension_settings: { foo: 999 } });
    });
});

describe('POST /api/settings/save-partial concurrent updates', () => {
    test('persists two disjoint concurrent updates', async () => {
        const baseline = writeSettingsFile({ power_user: { theme: 'dark' }, extension_settings: { foo: 1 } });
        const baselineObj = JSON.parse(baseline);
        const hashesA = hashSettingsKeys(baselineObj, ['power_user']);
        const hashesB = hashSettingsKeys(baselineObj, ['extension_settings']);

        const [responseA, responseB] = await Promise.all([
            postPartialSave({ power_user: { theme: 'light' } }, hashesA),
            postPartialSave({ extension_settings: { foo: 2 } }, hashesB),
        ]);

        expect(responseA.status).toBe(200);
        expect(responseB.status).toBe(200);
        expect(readSettingsFile()).toEqual({ power_user: { theme: 'light' }, extension_settings: { foo: 2 } });
    });

    test('accepts only one of two overlapping concurrent updates', async () => {
        const baseline = writeSettingsFile({ power_user: { theme: 'dark' } });
        const baselineObj = JSON.parse(baseline);
        const sharedExpectedHashes = hashSettingsKeys(baselineObj, ['power_user']);

        const [responseA, responseB] = await Promise.all([
            postPartialSave({ power_user: { theme: 'set-by-A' } }, sharedExpectedHashes),
            postPartialSave({ power_user: { theme: 'set-by-B' } }, sharedExpectedHashes),
        ]);

        const statuses = [responseA.status, responseB.status].sort();
        expect(statuses).toEqual([200, 409]);

        const finalState = readSettingsFile();
        expect(['set-by-A', 'set-by-B']).toContain(finalState.power_user.theme);

        const winner = responseA.status === 200 ? 'set-by-A' : 'set-by-B';
        expect(finalState.power_user.theme).toBe(winner);
    });
});

describe('POST /api/settings/save-partial dotted-path keys', () => {
    test('sets a nested value without replacing the parent', async () => {
        writeSettingsFile({ power_user: { theme: 'dark', chat_truncation: 1 } });

        const response = await postPartialSave({ 'power_user.chat_truncation': 1.5 });

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({
            power_user: { theme: 'dark', chat_truncation: 1.5 },
        });
    });

    test('creates missing intermediate objects', async () => {
        writeSettingsFile({ unrelated: 'kept' });

        const response = await postPartialSave({ 'power_user.chat_truncation': 1.5 });

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({
            unrelated: 'kept',
            power_user: { chat_truncation: 1.5 },
        });
    });

    test('rejects a dotted key whose nested value changed', async () => {
        writeSettingsFile({ power_user: { theme: 'dark', chat_truncation: 1 } });
        const staleHashes = hashSettingsKeys({ power_user: { theme: 'dark', chat_truncation: 0.8 } }, ['power_user.chat_truncation']);

        const response = await postPartialSave({ 'power_user.chat_truncation': 1.5 }, staleHashes);

        expect(response.status).toBe(409);
        const body = await response.json();
        expect(body.conflictingKeys).toEqual(['power_user.chat_truncation']);
    });

    test('accepts a dotted key when only a sibling changed', async () => {
        const original = writeSettingsFile({ power_user: { theme: 'dark', chat_truncation: 1 } });
        const expectedHashes = hashSettingsKeys(JSON.parse(original), ['power_user.chat_truncation']);
        writeSettingsFile({ power_user: { theme: 'light', chat_truncation: 1 } });

        const response = await postPartialSave({ 'power_user.chat_truncation': 1.5 }, expectedHashes);

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({
            power_user: { theme: 'light', chat_truncation: 1.5 },
        });
    });

    test('applies dotted and top-level keys in one request', async () => {
        writeSettingsFile({ power_user: { theme: 'dark', chat_truncation: 1 }, main_api: 'kobold' });

        const response = await postPartialSave({
            'power_user.chat_truncation': 1.5,
            main_api: 'openai',
        });

        expect(response.status).toBe(200);
        expect(readSettingsFile()).toEqual({
            power_user: { theme: 'dark', chat_truncation: 1.5 },
            main_api: 'openai',
        });
    });

    test('persists concurrent updates to different nested fields', async () => {
        const baseline = writeSettingsFile({ power_user: { theme: 'dark', chat_truncation: 1, token_padding: 2 } });
        const baselineObj = JSON.parse(baseline);
        const hashesA = hashSettingsKeys(baselineObj, ['power_user.chat_truncation']);
        const hashesB = hashSettingsKeys(baselineObj, ['power_user.token_padding']);

        const [responseA, responseB] = await Promise.all([
            postPartialSave({ 'power_user.chat_truncation': 2 }, hashesA),
            postPartialSave({ 'power_user.token_padding': 5 }, hashesB),
        ]);

        expect(responseA.status).toBe(200);
        expect(responseB.status).toBe(200);
        expect(readSettingsFile()).toEqual({
            power_user: { theme: 'dark', chat_truncation: 2, token_padding: 5 },
        });
    });
});

// Last: with a store, the settings are in it and no longer in files.
describe('POST /api/settings/save-partial with a store', () => {
    test('returns text_counts for the shown texts, the saved sysprompt included', async () => {
        const { textCountKey } = await import('../public/scripts/text-count-key.js');
        // The persona's description is counted, which is in the library.
        const stores = await import('../src/user-stores.js');
        const engineBinding = (await import('../engine/load.js')).loadEngine().binding;
        stores.setStoreEngine(() => engineBinding);
        const connection = { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ooba', server_urls: { ooba: '' } } };
        const countsAfterSave = async (/** @type {Record<string, any>} */ keys) => {
            const response = await postPartialSave(keys);
            expect(response.status).toBe(200);
            return (await response.json()).text_counts.counts;
        };
        writeSettingsFile({ ...connection });
        const defaults = Object.keys(await countsAfterSave({ power_user: { tokenizer: 'gpt2', sysprompt: { content: '' } } }));
        writeSettingsFile({ ...connection, power_user: { tokenizer: 'gpt2', sysprompt: { content: 'Be brief.' } } });

        const counts = await countsAfterSave({ power_user: { tokenizer: 'gpt2', sysprompt: { content: 'Be very brief.' } } });

        expect(Object.keys(counts).sort()).toEqual([...defaults, textCountKey('Be very brief.')].sort());
        expect(Object.values(counts).every(count => Number.isInteger(count) && count > 0)).toBe(true);
        await stores.closeUserStores();
    });
});
