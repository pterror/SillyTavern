import { describe, test, expect, beforeEach } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/settings-store.js')} */
let store;
let tempDir;
let directories;

beforeEach(async () => {
    if (!store) {
        store = await import('../src/settings-store.js');
    }
    tempDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-settings-store-test-'));
    directories = { root: tempDir };
});

function settingsDir() {
    return path.join(tempDir, 'settings');
}

function legacyFile() {
    return path.join(tempDir, 'settings.json');
}

describe('writeSettingsKeys', () => {
    test('leaves other key files untouched', () => {
        store.writeAllSettings(directories, { power_user: { theme: 'dark' }, extension_settings: { foo: 1 } });

        const extensionSettingsFile = path.join(settingsDir(), 'extension_settings.json');
        const before = fs.statSync(extensionSettingsFile).mtimeMs;

        fs.utimesSync(extensionSettingsFile, new Date(0), new Date(0));

        store.writeSettingsKeys(directories, { power_user: { theme: 'light' } });

        const after = fs.statSync(extensionSettingsFile).mtimeMs;
        expect(after).toBe(new Date(0).getTime());
        expect(after).not.toBe(before);
        expect(store.readAllSettings(directories).extension_settings).toEqual({ foo: 1 });
    });

    test('creates only the written key file', () => {
        store.writeAllSettings(directories, { power_user: { theme: 'dark' }, extension_settings: { foo: 1 } });
        store.writeSettingsKeys(directories, { power_user: { theme: 'light' } });

        expect(fs.existsSync(legacyFile())).toBe(false);
        expect(fs.readdirSync(settingsDir()).sort()).toEqual(['extension_settings.json', 'power_user.json']);
    });

    test('rewrites only the top-level file of a dotted path', () => {
        store.writeAllSettings(directories, { power_user: { theme: 'dark', font_scale: 1 }, oai_settings: { model: 'gpt' } });

        const oaiFile = path.join(settingsDir(), 'oai_settings.json');
        fs.utimesSync(oaiFile, new Date(0), new Date(0));

        store.writeSettingsKeys(directories, { 'power_user.font_scale': 2 });

        expect(fs.statSync(oaiFile).mtimeMs).toBe(new Date(0).getTime());
        expect(store.readAllSettings(directories)).toEqual({
            power_user: { theme: 'dark', font_scale: 2 },
            oai_settings: { model: 'gpt' },
        });
    });
});

describe('settings-store legacy migration', () => {
    test('splits a legacy settings.json into key files on first read', () => {
        fs.writeFileSync(legacyFile(), JSON.stringify({ power_user: { theme: 'dark' }, main_api: 'kobold' }, null, 4), 'utf8');

        const result = store.readAllSettings(directories);

        expect(result).toEqual({ power_user: { theme: 'dark' }, main_api: 'kobold' });
        expect(fs.existsSync(legacyFile())).toBe(false);
        expect(fs.readdirSync(settingsDir()).sort()).toEqual(['main_api.json', 'power_user.json']);
    });

    test('splits a legacy settings.json on first write', () => {
        fs.writeFileSync(legacyFile(), JSON.stringify({ power_user: { theme: 'dark' }, main_api: 'kobold' }, null, 4), 'utf8');

        store.writeSettingsKeys(directories, { main_api: 'openai' });

        expect(fs.existsSync(legacyFile())).toBe(false);
        expect(store.readAllSettings(directories)).toEqual({ power_user: { theme: 'dark' }, main_api: 'openai' });
    });

    test('reads an empty object without settings', () => {
        expect(store.settingsExist(directories)).toBe(false);
        expect(store.readAllSettings(directories)).toEqual({});
        expect(store.readAllSettingsAsJson(directories)).toBe('{}');
    });
});

describe('writeAllSettings', () => {
    test('removes the file of a key missing from the new object', () => {
        store.writeAllSettings(directories, { power_user: { theme: 'dark' }, extension_settings: { foo: 1 } });
        store.writeAllSettings(directories, { power_user: { theme: 'dark' } });

        expect(store.readAllSettings(directories)).toEqual({ power_user: { theme: 'dark' } });
        expect(fs.existsSync(path.join(settingsDir(), 'extension_settings.json'))).toBe(false);
    });
});

describe('deleteAllSettings', () => {
    test('removes both the sharded directory and any legacy file', () => {
        store.writeAllSettings(directories, { power_user: { theme: 'dark' } });
        expect(fs.existsSync(settingsDir())).toBe(true);

        store.deleteAllSettings(directories);

        expect(fs.existsSync(settingsDir())).toBe(false);
        expect(fs.existsSync(legacyFile())).toBe(false);
        expect(store.settingsExist(directories)).toBe(false);
    });
});

describe('isValidSettingsKey', () => {
    test('stores a "__proto__" key as an ordinary file', () => {
        const keys = JSON.parse('{"__proto__": {"polluted": true}}');
        expect(() => store.writeSettingsKeys(directories, keys)).not.toThrow();

        const result = store.readAllSettings(directories);
        const descriptor = Object.getOwnPropertyDescriptor(result, '__proto__');
        expect(descriptor).toBeDefined();
        expect(descriptor.enumerable).toBe(true);
        expect(descriptor.value).toEqual({ polluted: true });
        expect(Object.keys(result)).toContain('__proto__');
    });

    test('rejects a path-traversal-shaped key outright', () => {
        expect(() => store.writeSettingsKeys(directories, { '../evil': 1 })).toThrow();
        expect(() => store.writeSettingsKeys(directories, { 'a/../../evil': 1 })).toThrow();
    });

    test('accepts real settings keys and rejects unsafe ones', () => {
        for (const key of ['power_user', 'extension_settings', 'oai_settings', 'world_info_settings', 'active_character']) {
            expect(store.isValidSettingsKey(key)).toBe(true);
        }
        for (const key of ['../evil', 'a/b', '', 'a.b', 'a b']) {
            expect(store.isValidSettingsKey(key)).toBe(false);
        }
    });
});
