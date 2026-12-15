import fs from 'node:fs';
import { displayedMacroValues } from '../message-macros.js';
import path from 'node:path';

import express from 'express';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import bytes from 'bytes';

import { getConfigValue, generateTimestamp, isPlainObject, removeOldBackups } from '../util.js';
import { getAllUserHandles, getUserDirectories } from '../users.js';
import { getFileNameValidationFunction } from '../middleware/validateFileName.js';
import { CHAR_LORE_PATH, getStringHash, seedKeyHashes, setAtPath, settingsWithoutCharLore } from '../../public/scripts/hash-utils.js';
import { pageSettings, pageSettingsHash, pageWrite, withServerOwned } from '../settings-hash.js';
import {
    readAllSettings,
    valuesAtPaths,
    readAllSettingsAsJson,
    writeSettingsKeys,
    writeAllSettings,
    writeNamedSettings,
    settingsExist,
} from '../settings-store.js';
import { requestStore, storeRoute, userStore } from '../user-stores.js';
import { listBundles } from '../bundle-store.js';
import { settingsDocumentOf } from '../settings-documents.js';
import { openSettingsDocument } from '../settings-document.js';
import { cardTokenCounts } from '../card-token-counts.js';
import { settingsTexts, shownTextCounts, textCounts } from '../text-token-counts.js';
import { readSettingsFor, settingsContextOf, stateSettingFor } from '../settings-reads.js';
import { deviceHeaderOf, deviceIdOf } from '../request-session.js';
import { LEVELS } from '../settings-cascade.js';
import { changeDevice, deviceSeen, listDevices, registerDevice } from '../settings-places.js';
import { VIEW_SETTINGS } from '../../public/scripts/setting-schemas.js';
import { PAGE_SETTINGS } from '../../public/scripts/page-setting-names.js';
import { wholeCharacter } from './characters.js';

const ENABLE_ACCOUNTS = !!getConfigValue('enableUserAccounts', false, 'boolean');
const ENABLE_REQUEST_COMPRESSION = !!getConfigValue('performance.requestCompression.enabled', false, 'boolean');
const REQUEST_COMPRESSION_MIN = bytes.parse(getConfigValue('performance.requestCompression.minPayloadSize', '256kb'));
const REQUEST_COMPRESSION_MAX = bytes.parse(getConfigValue('performance.requestCompression.maxPayloadSize', '8mb'));
const REQUEST_COMPRESSION_TIMEOUT = Number(getConfigValue('performance.requestCompression.timeout', 3000, 'number'));

// 10 minutes
const AUTOSAVE_INTERVAL = 10 * 60 * 1000;

/**
 * Per user: when their settings were last backed up by an autosave, the one waiting for the interval to pass, and
 * their directories as the latest request had them.
 * @type {Map<string, { last: number, timer: NodeJS.Timeout | null, directories: import('../users.js').UserDirectoryList }>}
 */
const AUTOSAVES = new Map();

/**
 * Backs up a user's settings at most once every 10 minutes: now, if the last was longer ago, else once the 10 minutes
 * are up. A waiting backup doesn't keep the process running.
 * @param {string} handle User handle
 * @param {import('../users.js').UserDirectoryList} directories The user's directories (the request's)
 * @returns {void}
 */
export function triggerAutoSave(handle, directories) {
    const entry = AUTOSAVES.get(handle) ?? { last: -Infinity, timer: null, directories };
    entry.directories = directories;
    AUTOSAVES.set(handle, entry);
    if (entry.timer !== null) return;
    const run = () => {
        entry.timer = null;
        entry.last = Date.now();
        backupUserSettings(handle, true, entry.directories).catch(err => console.error('Autosave failed', err));
    };
    const wait = entry.last + AUTOSAVE_INTERVAL - Date.now();
    if (wait <= 0) {
        run();
        return;
    }
    entry.timer = setTimeout(run, wait);
    entry.timer.unref();
}

/**
 * Drops a user's autosave: a waiting one never runs.
 * @param {string} handle User handle
 */
export function cancelAutoSave(handle) {
    const entry = AUTOSAVES.get(handle);
    if (entry?.timer) clearTimeout(entry.timer);
    AUTOSAVES.delete(handle);
}

/**
 * Settings as the page and backups read them: upstream's `world_info.charLore` filled in from the characters' links
 * (no settings file holds it), when any character has extra links. The settings hashes leave it out.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {Record<string, any>} settings
 * @returns {Promise<Record<string, any>>}
 */
export async function withCharLore(lib, settings) {
    const charLore = await lib.charLore();
    if (charLore.length === 0) return settings;
    const [top, mid, last] = CHAR_LORE_PATH;
    const wis = isPlainObject(settings[top]) ? settings[top] : {};
    const worldInfo = isPlainObject(wis[mid]) ? wis[mid] : {};
    return { ...settings, [top]: { ...wis, [mid]: { ...worldInfo, [last]: charLore } } };
}

/**
 * Logs one line when a settings save carried a `charLore` (not stored: characters' links are changed by
 * `/api/worldinfo/additional-books` only) that differs from the links of the characters it names.
 * @param {import('express').Request} request
 * @param {unknown} charLore What the save carried (undefined: none).
 */
async function reportIgnoredCharLore(request, charLore) {
    if (charLore === undefined) return;
    try {
        const { lib } = await requestStore(request);
        if (await lib.charLoreDiffers(charLore)) {
            console.warn('[settings] A save carried world_info.charLore that differs from the characters\' links: it was ignored. /api/worldinfo/additional-books changes them.');
        }
    } catch (err) {
        console.error('Could not compare a saved charLore with the characters\' links', err);
    }
}

/**
 * Gets backup file prefix for user settings.
 * @param {string} handle User handle
 * @returns {string} File prefix
 */
export function getSettingsBackupFilePrefix(handle) {
    return `settings_${handle}_`;
}

async function backupSettings() {
    try {
        const userHandles = await getAllUserHandles();

        for (const handle of userHandles) {
            await backupUserSettings(handle, true);
        }
    } catch (err) {
        console.error('Could not backup settings file', err);
    }
}

/**
 * Snapshots the reconstructed flat settings object (from the sharded settings/ store), not a raw file copy.
 * Tag definitions/assignments are never included - they live in the metadata store, not settings.
 * @param {string} handle
 * @param {boolean} preventDuplicates
 * @param {import('../users.js').UserDirectoryList} [userDirectories] The user's directories, when the caller has them.
 */
async function backupUserSettings(handle, preventDuplicates, userDirectories = getUserDirectories(handle)) {
    if (!fs.existsSync(userDirectories.root)) {
        return;
    }
    await openSettingsDocument(userDirectories, handle);

    if (!settingsExist(userDirectories)) {
        return;
    }

    let snapshotContent;
    try {
        const { lib } = await userStore(userDirectories, handle);
        snapshotContent = JSON.stringify(await withCharLore(lib, JSON.parse(readAllSettingsAsJson(userDirectories))), null, 4);
    } catch (err) {
        console.error('Could not read settings for backup', err);
        return;
    }

    if (preventDuplicates && isDuplicateBackup(handle, snapshotContent, userDirectories)) {
        return;
    }

    const backupFile = path.join(userDirectories.backups, `${getSettingsBackupFilePrefix(handle)}${generateTimestamp()}.json`);
    writeFileAtomicSync(backupFile, snapshotContent, 'utf8');
    removeOldBackups(userDirectories.backups, `settings_${handle}`);
}

export function isDuplicateBackup(handle, content, userDirectories = getUserDirectories(handle)) {
    const latestBackup = getLatestBackup(handle, userDirectories);
    if (!latestBackup || !fs.existsSync(latestBackup)) {
        return false;
    }
    return fs.readFileSync(latestBackup, 'utf8') === content;
}

/**
 * Gets the latest backup file for a user: the one whose name carries the newest timestamp. File times aren't
 * reliable for this (a copied or restored backups folder gets fresh ctimes in arbitrary order), so they are
 * only used for a name without a parseable timestamp.
 * @param {string} handle User handle
 * @param {import('../users.js').UserDirectoryList} [userDirectories] The user's directories, when the caller has them.
 * @returns {string|null} Latest backup file. Null if no backup exists.
 */
function getLatestBackup(handle, userDirectories = getUserDirectories(handle)) {
    const prefix = getSettingsBackupFilePrefix(handle);
    const backupFiles = fs.readdirSync(userDirectories.backups)
        .filter(x => x.startsWith(prefix))
        .map(x => ({ name: x, time: getBackupTime(path.join(userDirectories.backups, x), x.slice(prefix.length)) }));
    const latestBackup = backupFiles.sort((a, b) => b.time - a.time)[0]?.name;
    if (!latestBackup) {
        return null;
    }
    return path.join(userDirectories.backups, latestBackup);
}

/**
 * @param {string} filePath Backup file path
 * @param {string} suffix The file name after the backup prefix, e.g. `20260926-150503.json` (see generateTimestamp())
 * @returns {number} Epoch milliseconds
 */
function getBackupTime(filePath, suffix) {
    const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.json$/.exec(suffix);
    if (match) {
        const [year, month, day, hours, minutes, seconds] = match.slice(1).map(Number);
        return new Date(year, month - 1, day, hours, minutes, seconds).getTime();
    }
    return fs.statSync(filePath).mtimeMs;
}

export const router = express.Router();

/**
 * Optimistic-concurrency guard: compares the client's last-known settings hash (X-Settings-Hash) against the
 * current on-disk hash, rejecting a save whose view is stale. Header absent means skip the check (unconditional
 * overwrite, for backward compatibility).
 */
/**
 * @param {import('express').Request} request
 * @returns {{ document: import('../settings-documents.js').OpenSettingsDocument, context: { avatar: string | null, groupId: string | null }, range: { from: string, to: string } } | null}
 */
function savedIn(request) {
    const header = request.get('X-Settings-Context');
    const document = settingsDocumentOf(request.user.directories);
    if (!header || !document) return null;
    let body;
    try {
        body = JSON.parse(header);
    } catch {
        return null;
    }
    return { document, context: contextOf(body), range: rangeOf(body) };
}

/**
 * @param {import('express').Request} request
 * @param {import('../users.js').UserDirectoryList} directories
 * @returns {Record<string, any>}
 */
function settingsSavedOver(request, directories) {
    const at = savedIn(request);
    return at ? at.document.view(at.context, at.range).settings : readAllSettings(directories);
}

function checkSettingsConflict(request, directories) {
    const expectedHashHeader = request.get('X-Settings-Hash');
    if (expectedHashHeader === undefined) {
        return { ok: true };
    }

    const expectedHash = Number(expectedHashHeader);
    if (!Number.isFinite(expectedHash)) {
        return { ok: true };
    }

    const currentHash = pageSettingsHash(settingsSavedOver(request, directories));
    return { ok: currentHash === expectedHash };
}

/**
 * The counts of the texts the page shows, as the saved settings make them: its text boxes' and the open card's.
 * @param {import('express').Request} request
 * @returns {Promise<{ text_counts?: import('../text-token-counts.js').TextCounts, card_token_counts?: object }>}
 */
async function shownCountsOf(request) {
    try {
        const context = savedIn(request)?.context ?? {};
        const counts = await shownTextCounts(request.user.directories, context);
        const { active_character: avatar } = readSettingsFor(request.user.directories, context, ['active_character']);
        const card = typeof avatar === 'string' && avatar ? await wholeCharacter(request, avatar) : null;
        const cardCounts = card ? await cardTokenCounts(request, { avatar, card }) : null;
        return { ...(counts ? { text_counts: counts } : {}), ...(cardCounts ? { card_token_counts: cardCounts } : {}) };
    } catch (error) {
        console.error('Could not count the shown texts:', error);
        return {};
    }
}

router.post('/save', async function (request, response) {
    try {
        const directories = request.user.directories;

        const conflictCheck = checkSettingsConflict(request, directories);
        if (!conflictCheck.ok) {
            return response.status(409).send({
                result: 'conflict',
                error: 'Settings were changed by another session since this client last loaded or saved them.',
            });
        }

        const at = savedIn(request);
        const body = withServerOwned(request.body, settingsSavedOver(request, directories));
        if (at) await at.document.saveIn(at.context, at.range, /** @type {any} */ (settingsWithoutCharLore('', body).value));
        else await writeNamedSettings(directories, body);
        void reportIgnoredCharLore(request, settingsWithoutCharLore('', request.body).charLore);
        triggerAutoSave(request.user.profile.handle, request.user.directories);
        const stored = settingsSavedOver(request, directories);
        const keyHashes = {};
        seedKeyHashes(keyHashes, pageSettings(stored));
        response.send({ result: 'ok', settingsHash: pageSettingsHash(stored), keyHashes, ...await shownCountsOf(request) });
    } catch (err) {
        console.error(err);
        response.send(err);
    }
});

/**
 * Applies settings changes the page sends, by key, refusing those another session changed since the page saw them.
 * @param {import('express').Request} request
 * @param {unknown} sent The changed values, by settings key or path.
 * @param {unknown} expectedHashes The hashes of the values the page changed, by the same keys.
 * @param {unknown} [shown] The macros the page draws in the open chat's messages, whose values the answer carries as
 *   the changed settings fill them in: `{ avatar_url, group_id, at, items: [{ node, speaker, sources }] }`.
 * @returns {Promise<{ status: 200, body: { result: 'ok', settingsHash: number, keyHashes: Record<string, number>, text_counts?: object, card_token_counts?: object, macro_values?: object[] } } | { status: 400 | 409, body: Record<string, unknown> }>}
 */
export async function applySettingsChanges(request, sent, expectedHashes, displayedMacros) {
    const directories = request.user.directories;
    if (typeof sent !== 'object' || sent === null || Array.isArray(sent)) {
        return {
            status: 400,
            body: { result: 'error', error: 'Partial update body must include a "keys" object of top-level settings keys to merge.' },
        };
    }
    const over = settingsSavedOver(request, directories);
    const keys = Object.fromEntries(Object.entries(sent).flatMap(([key, value]) => {
        const write = pageWrite(key, value, over);
        return write ? [[key, write.value]] : [];
    }));

    if (expectedHashes && typeof expectedHashes === 'object' && !Array.isArray(expectedHashes)) {
        const paths = Object.keys(expectedHashes);
        const currentValues = valuesAtPaths(pageSettings(over), paths);
        const conflictingKeys = paths.filter(path => getStringHash(JSON.stringify(currentValues[path], null, 4)) !== expectedHashes[path]);
        if (conflictingKeys.length > 0) {
            return {
                status: 409,
                body: {
                    result: 'conflict',
                    error: 'Some of the settings keys in this update were changed by another session since this client last saw them.',
                    conflictingKeys,
                },
            };
        }
    }

    try {
        const at = savedIn(request);
        if (at) {
            const saved = structuredClone(at.document.view(at.context, at.range).settings);
            for (const [key, given] of Object.entries(keys)) {
                const { value, skip } = settingsWithoutCharLore(key, given);
                if (!skip) setAtPath(saved, key, structuredClone(value));
            }
            await at.document.saveIn(at.context, at.range, saved);
        } else {
            await writeSettingsKeys(directories, keys);
        }
    } catch (err) {
        console.error('Could not write partial settings update', err);
        return { status: 400, body: { result: 'error', error: err.message } };
    }
    const carried = Object.entries(keys).map(([key, value]) => settingsWithoutCharLore(key, value).charLore).find(x => x !== undefined);
    void reportIgnoredCharLore(request, carried);

    triggerAutoSave(request.user.profile.handle, request.user.directories);
    const stored = settingsSavedOver(request, directories);
    const keyHashes = {};
    const known = pageSettings(stored);
    for (const top of new Set(Object.keys(keys).map(key => key.split('.')[0]))) {
        if (Object.hasOwn(known, top)) seedKeyHashes(keyHashes, known[top], top);
    }
    return { status: 200, body: { result: 'ok', settingsHash: pageSettingsHash(stored), keyHashes, ...await shownCountsOf(request), ...await displayedMacroValues(request, displayedMacros) } };
}


/**
 * A step that applies the settings changes the page carried with an action before anything is read from the settings,
 * and names the answer to them in a header; refused changes refuse the action.
 * @param {string} rejected what the page is told did not happen when the changes are refused
 * @returns {import('express').RequestHandler}
 */
export function carriedSettings(rejected) {
    return async function applyCarriedSettings(request, response, next) {
        const carried = request.body?.settings_changes;
        if (carried === undefined || carried === null) return next();
        delete request.body.settings_changes;
        try {
            const applied = await applySettingsChanges(request, carried?.keys, carried?.expectedHashes, carried?.displayedMacros);
            if (applied.status !== 200) {
                return response.status(applied.status).send({ ...applied.body, settings_not_saved: true, error: { message: `The settings changed in another tab or device, so ${rejected}.` } });
            }
            response.setHeader('X-ST-Settings-Saved', encodeURIComponent(JSON.stringify(applied.body)));
            return next();
        } catch (error) {
            console.error('Could not apply the settings changes the action carried:', error);
            return response.status(500).send({ settings_not_saved: true, error: { message: `The settings changes could not be saved, so ${rejected}.` } });
        }
    };
}

router.post('/save-partial', async function (request, response) {
    try {
        const { keys: sent, expectedHashes, displayed_macros: displayedMacros } = request.body ?? {};
        const applied = await applySettingsChanges(request, sent, expectedHashes, displayedMacros);
        return response.status(applied.status).send(applied.body);
    } catch (err) {
        console.error(err);
        response.send(err);
    }
});

/**
 * @param {any} body
 */
function contextOf(body) {
    return {
        avatar: typeof body?.avatar === 'string' && body.avatar ? body.avatar : null,
        groupId: typeof body?.group_id === 'string' && body.group_id ? body.group_id : null,
    };
}

/**
 * @param {any} body
 */
function rangeOf(body) {
    return { from: typeof body?.range?.from === 'string' ? body.range.from : 'default', to: typeof body?.range?.to === 'string' ? body.range.to : 'character' };
}

router.post('/get', storeRoute('reading settings', async (request, response) => {
    let settings;
    try {
        settings = readAllSettingsAsJson(request.user.directories);
    } catch (e) {
        return response.sendStatus(500);
    }

    const { directories } = request.user;
    const presets = async (/** @type {string} */ group) => {
        const listed = await listBundles(directories, group, { order: 'locale' });
        return { texts: listed.map(entry => entry.text), names: listed.map(entry => entry.name) };
    };
    const parsed = async (/** @type {string} */ group) => (await listBundles(directories, group)).map(entry => entry.file);
    const { texts: novelai_settings, names: novelai_setting_names } = await presets('preset.novel');
    const { texts: openai_settings, names: openai_setting_names } = await presets('preset.openai');
    const { texts: textgenerationwebui_presets, names: textgenerationwebui_preset_names } = await presets('preset.textgenerationwebui');
    const { texts: koboldai_settings, names: koboldai_setting_names } = await presets('preset.kobold');

    const world_names = (await (await requestStore(request)).lib.books.list()).map(book => book.file_id);

    const themes = await parsed('theme');
    const instruct = await parsed('template.instruct');
    const context = await parsed('template.context');
    const sysprompt = await parsed('template.sysprompt');
    const reasoning = await parsed('template.reasoning');

    const keyHashes = {};
    seedKeyHashes(keyHashes, pageSettings(JSON.parse(settings)));
    const { lib } = await requestStore(request);
    const device = deviceHeaderOf(request);
    if (device) deviceSeen(lib, device, request.get('User-Agent') ?? '').catch(error => console.error('Could not mark the device seen:', error));
    const filled = JSON.stringify(await withCharLore(lib, JSON.parse(settings)), null, 4);
    const document = settingsDocumentOf(directories);
    const view = document ? document.resolve((await settingsContextOf(directories, { request })).places ?? [], [...PAGE_SETTINGS], VIEW_SETTINGS) : {};
    const counts = await textCounts(directories, {}, settingsTexts(JSON.parse(settings))).catch((error) => {
        console.error('Could not count the shown texts:', error);
        return null;
    });

    response.send({
        settings: filled,
        view,
        settingsHash: pageSettingsHash(JSON.parse(settings)),
        keyHashes,
        libraryChangesSeq: await lib.changesEnd(),
        koboldai_settings,
        koboldai_setting_names,
        world_names,
        novelai_settings,
        novelai_setting_names,
        openai_settings,
        openai_setting_names,
        textgenerationwebui_presets,
        textgenerationwebui_preset_names,
        themes,
        instruct,
        context,
        sysprompt,
        reasoning,
        ...(counts ? { text_counts: counts } : {}),
        enable_accounts: ENABLE_ACCOUNTS,
        request_compression: {
            enabled: ENABLE_REQUEST_COMPRESSION,
            minPayloadSize: REQUEST_COMPRESSION_MIN || 0,
            maxPayloadSize: REQUEST_COMPRESSION_MAX || 0,
            timeout: REQUEST_COMPRESSION_TIMEOUT || 0,
        },
    });
}));

/**
 * @param {import('express').Request} request
 */
function ownerOfBody(request) {
    const body = request.body ?? {};
    return {
        avatar: typeof body.avatar_url === 'string' && body.avatar_url ? body.avatar_url : null,
        groupId: typeof body.group_id === 'string' && body.group_id ? body.group_id : null,
    };
}

const isNames = (/** @type {unknown} */ v) => Array.isArray(v) && v.every(x => typeof x === 'string' && x !== '');

/**
 * Settings as they resolve for the request's tab, device and line: each named one and each stated one in `set` (a
 * predicate over a setting's metadata), with the level, place and preset it came from.
 */
router.post('/resolve', storeRoute('resolving settings', async (request, response) => {
    const { names = [], set = false } = request.body ?? {};
    if (!isNames(names)) return response.status(400).send({ error: 'names is a list of setting names' });
    if (typeof set !== 'boolean' && (set === null || typeof set !== 'object')) return response.status(400).send({ error: 'set is a predicate over settings\' metadata' });
    const { directories } = request.user;
    const document = settingsDocumentOf(directories);
    if (!document) return response.status(503).send({ error: 'The settings aren\'t open' });
    const context = await settingsContextOf(directories, { ...ownerOfBody(request), request });
    response.send({ values: document.resolve(context.places ?? [], names, set) });
}));

/**
 * States a setting: at the level (and place) given, else at the place supplying its value, else where its schema
 * says. No value takes the statement back. Answers the setting as it now resolves.
 */
router.post('/state', storeRoute('stating a setting', async (request, response) => {
    const { name, value, level, place } = request.body ?? {};
    if (typeof name !== 'string' || name === '') return response.status(400).send({ error: 'name is a setting name' });
    if (level !== undefined && (typeof level !== 'string' || !['user', ...LEVELS].includes(level))) return response.status(400).send({ error: `no level ${level}` });
    if (place !== undefined && typeof place !== 'string') return response.status(400).send({ error: 'place is a place id' });
    if (!settingsDocumentOf(request.user.directories)) return response.status(503).send({ error: 'The settings aren\'t open' });
    try {
        response.send({ value: await stateSettingFor(request, name, value, { level, place, ...ownerOfBody(request) }) });
    } catch (error) {
        if (/^no .* place|needs the/.test(String(error?.message))) return response.status(400).send({ error: error.message });
        throw error;
    }
}));

/**
 * The user's devices, deleted ones too, and the device the request is from (`current`, null when it names none).
 */
router.post('/devices', storeRoute('listing the devices', async (request, response) => {
    const { lib } = await requestStore(request);
    response.send({ current: deviceHeaderOf(request), devices: await listDevices(lib) });
}));

/** Makes the record of the device the request is from, as a new device, when it has none. */
router.post('/devices/register', storeRoute('recording the device', async (request, response) => {
    const device = deviceHeaderOf(request);
    if (!device) return response.status(400).send({ error: 'the request names no device' });
    const { lib } = await requestStore(request);
    await registerDevice(lib, device, request.get('User-Agent') ?? '');
    response.send({ devices: await listDevices(lib) });
}));

/** Renames (`name`), deletes (`deleted: true`) or restores (`deleted: false`) a device. */
router.post('/devices/change', storeRoute('changing a device', async (request, response) => {
    const { id, name, deleted } = request.body ?? {};
    const device = deviceIdOf(id);
    if (!device) return response.status(400).send({ error: 'id is a device id' });
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) return response.status(400).send({ error: 'name is a name' });
    if (deleted !== undefined && typeof deleted !== 'boolean') return response.status(400).send({ error: 'deleted is true or false' });
    const { lib } = await requestStore(request);
    if (!await changeDevice(lib, device, { ...(name === undefined ? {} : { name: name.trim() }), ...(deleted === undefined ? {} : { deleted }) })) return response.status(404).send({ error: 'no such device' });
    response.send({ devices: await listDevices(lib) });
}));

router.post('/get-snapshots', async (request, response) => {
    try {
        const snapshots = fs.readdirSync(request.user.directories.backups);
        const userFilesPattern = getSettingsBackupFilePrefix(request.user.profile.handle);
        const userSnapshots = snapshots.filter(x => x.startsWith(userFilesPattern));

        const result = userSnapshots.map(x => {
            const stat = fs.statSync(path.join(request.user.directories.backups, x));
            return { date: stat.ctimeMs, name: x, size: stat.size };
        });

        response.json(result);
    } catch (error) {
        console.error(error);
        response.sendStatus(500);
    }
});

router.post('/load-snapshot', getFileNameValidationFunction('name'), async (request, response) => {
    try {
        const userFilesPattern = getSettingsBackupFilePrefix(request.user.profile.handle);

        if (!request.body.name || !request.body.name.startsWith(userFilesPattern)) {
            return response.status(400).send({ error: 'Invalid snapshot name' });
        }

        const snapshotName = request.body.name;
        const snapshotPath = path.join(request.user.directories.backups, snapshotName);

        if (!fs.existsSync(snapshotPath)) {
            return response.sendStatus(404);
        }

        const content = fs.readFileSync(snapshotPath, 'utf8');

        response.send(content);
    } catch (error) {
        console.error(error);
        response.sendStatus(500);
    }
});

router.post('/make-snapshot', async (request, response) => {
    try {
        await backupUserSettings(request.user.profile.handle, false, request.user.directories);
        response.sendStatus(204);
    } catch (error) {
        console.error(error);
        response.sendStatus(500);
    }
});

router.post('/restore-snapshot', getFileNameValidationFunction('name'), async (request, response) => {
    try {
        const userFilesPattern = getSettingsBackupFilePrefix(request.user.profile.handle);

        if (!request.body.name || !request.body.name.startsWith(userFilesPattern)) {
            return response.status(400).send({ error: 'Invalid snapshot name' });
        }

        const snapshotName = request.body.name;
        const snapshotPath = path.join(request.user.directories.backups, snapshotName);

        if (!fs.existsSync(snapshotPath)) {
            return response.sendStatus(404);
        }

        const snapshotContent = fs.readFileSync(snapshotPath, 'utf8');
        const snapshotSettings = JSON.parse(snapshotContent);

        await writeAllSettings(request.user.directories, snapshotSettings);

        if (snapshotSettings && typeof snapshotSettings === 'object'
            && (Object.hasOwn(snapshotSettings, 'tags') || Object.hasOwn(snapshotSettings, 'tag_map'))) {
            const { lib } = await requestStore(request);
            if (settingsDocumentOf(request.user.directories)) {
                await lib.tags.importSettingsSource(`settings tags import (${snapshotName})`, snapshotSettings);
            } else {
                await lib.tags.restartSettingsImport();
                lib.tags.importSettingsTags(request.user.directories)
                    .catch(err => console.error('Could not run the settings tags import', err));
            }
        }

        response.sendStatus(204);
    } catch (error) {
        console.error(error);
        response.sendStatus(500);
    }
});

/**
 * Initializes the settings endpoint
 */
export async function init() {
    await backupSettings();
}
