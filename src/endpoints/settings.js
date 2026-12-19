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
import { pageSettings, pageSettingsHash, pageWrite, sentToPage, withServerOwned } from '../settings-hash.js';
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
import { settingsDocumentOf } from '../settings-documents.js';
import { openSettingsDocument } from '../settings-document.js';
import { cardTokenCounts } from '../card-token-counts.js';
import { settingsTexts, shownTextCounts, textCounts } from '../text-token-counts.js';
import { readSettingsFor, settingsContextOf, stateSettingFor } from '../settings-reads.js';
import { personaRecordsOf } from '../persona-records.js';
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
 * Autosave state by user handle: `last` backup time (ms), the pending `timer`, and the latest request's `directories`.
 * @type {Map<string, { last: number, timer: NodeJS.Timeout | null, directories: import('../users.js').UserDirectoryList }>}
 */
const AUTOSAVES = new Map();

/**
 * Backs up a user's settings at most once per AUTOSAVE_INTERVAL: immediately if the last backup is older, else when
 * the interval ends. The timer is unref'd so it doesn't keep the process alive.
 * @param {string} handle User handle
 * @param {import('../users.js').UserDirectoryList} directories from the request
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
 * Cancels a user's pending autosave.
 * @param {string} handle User handle
 */
export function cancelAutoSave(handle) {
    const entry = AUTOSAVES.get(handle);
    if (entry?.timer) clearTimeout(entry.timer);
    AUTOSAVES.delete(handle);
}

/**
 * Adds upstream's `world_info.charLore`, derived from character links (lib.charLore()), for the page and backups. It
 * is not stored and not part of the settings hashes.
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
 * Warns when a save's `charLore` differs from the stored character links. It is ignored: links change only through
 * `/api/worldinfo/additional-books`.
 * @param {import('express').Request} request
 * @param {unknown} charLore from the save; undefined if absent
 */
async function reportIgnoredCharLore(request, charLore) {
    if (charLore === undefined) return;
    try {
        const { lib } = await requestStore(request);
        if (await lib.charLoreDiffers(charLore)) {
            console.warn('[settings] ignored world_info.charLore in save: differs from character links (use /api/worldinfo/additional-books)');
        }
    } catch (err) {
        console.error('[settings] cannot compare charLore with character links:', err);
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
 * Snapshots the flat settings object rebuilt from the settings/ store, not a file copy. Excludes tags, which live in
 * the metadata store.
 * @param {string} handle
 * @param {boolean} preventDuplicates
 * @param {import('../users.js').UserDirectoryList} [userDirectories]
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
 * Latest backup by the timestamp in its file name. File times are only a fallback for unparseable names: a copied or
 * restored backups folder gets fresh times in arbitrary order.
 * @param {string} handle User handle
 * @param {import('../users.js').UserDirectoryList} [userDirectories]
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
 * Optimistic concurrency: a save whose X-Settings-Hash doesn't match the stored hash is rejected. Without the header
 * the save is unconditional (backward compatibility).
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
 * Token counts, under the saved settings, of the page's text boxes and the open card.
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
 * Applies settings changes by key; 409 for keys whose hash no longer matches `expectedHashes`.
 * @param {import('express').Request} request
 * @param {unknown} sent new values by settings key or path
 * @param {unknown} expectedHashes prior value hashes, by the same keys
 * @param {unknown} [shown] macros shown in the open chat, re-evaluated under the new settings for `macro_values`:
 *   `{ avatar_url, group_id, at, items: [{ node, speaker, sources }] }`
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
 * Middleware that applies settings changes carried with an action before the action reads settings, and reports the
 * result in a header. Refused changes fail the action.
 * @param {string} rejected the clause shown to the user when the changes are refused, e.g. "the message was not sent"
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
            console.error('Could not apply carried settings changes:', error);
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
    const world_names = (await (await requestStore(request)).lib.books.list()).map(book => book.file_id);

    const keyHashes = {};
    seedKeyHashes(keyHashes, pageSettings(JSON.parse(settings)));
    const { lib } = await requestStore(request);
    const device = deviceHeaderOf(request);
    if (device) deviceSeen(lib, device, request.get('User-Agent') ?? '').catch(error => console.error('Could not mark the device seen:', error));
    const filled = JSON.stringify(await withCharLore(lib, sentToPage(JSON.parse(settings))), null, 4);
    const document = settingsDocumentOf(directories);
    const view = document ? document.resolve((await settingsContextOf(directories, { request })).places ?? [], [...PAGE_SETTINGS], VIEW_SETTINGS) : {};
    const counts = await textCounts(directories, {}, settingsTexts(JSON.parse(settings), personaRecordsOf(directories))).catch((error) => {
        console.error('Could not count the shown texts:', error);
        return null;
    });

    response.send({
        settings: filled,
        view,
        settingsHash: pageSettingsHash(JSON.parse(settings)),
        keyHashes,
        libraryChangesSeq: await lib.changesEnd(),
        world_names,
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
 * Resolves settings for the request's tab, device and line: those in `names` plus those matching `set` (a predicate
 * over setting metadata), each with its source level, place and preset.
 */
router.post('/resolve', storeRoute('resolving settings', async (request, response) => {
    const { names = [], set = false } = request.body ?? {};
    if (!isNames(names)) return response.status(400).send({ error: 'names must be an array of setting names' });
    if (typeof set !== 'boolean' && (set === null || typeof set !== 'object')) return response.status(400).send({ error: 'set must be a boolean or a metadata predicate' });
    const { directories } = request.user;
    const document = settingsDocumentOf(directories);
    if (!document) return response.status(503).send({ error: 'settings not open' });
    const context = await settingsContextOf(directories, { ...ownerOfBody(request), request });
    response.send({ values: document.resolve(context.places ?? [], names, set) });
}));

/**
 * Sets a setting at `level`/`place` if given, else where its current value comes from, else where its schema says.
 * Omitting `value` removes the statement. Responds with the newly resolved value.
 */
router.post('/state', storeRoute('stating a setting', async (request, response) => {
    const { name, value, level, place } = request.body ?? {};
    if (typeof name !== 'string' || name === '') return response.status(400).send({ error: 'name is required' });
    if (level !== undefined && (typeof level !== 'string' || !['user', ...LEVELS].includes(level))) return response.status(400).send({ error: `no level ${level}` });
    if (place !== undefined && typeof place !== 'string') return response.status(400).send({ error: 'place must be a string' });
    if (!settingsDocumentOf(request.user.directories)) return response.status(503).send({ error: 'settings not open' });
    try {
        response.send({ value: await stateSettingFor(request, name, value, { level, place, ...ownerOfBody(request) }) });
    } catch (error) {
        if (/^no .* place|needs the/.test(String(error?.message))) return response.status(400).send({ error: error.message });
        throw error;
    }
}));

/**
 * Lists the user's devices, including deleted ones; `current` is the request's device or null.
 */
router.post('/devices', storeRoute('listing the devices', async (request, response) => {
    const { lib } = await requestStore(request);
    response.send({ current: deviceHeaderOf(request), devices: await listDevices(lib) });
}));

/** Registers the request's device if it isn't known yet. */
router.post('/devices/register', storeRoute('recording the device', async (request, response) => {
    const device = deviceHeaderOf(request);
    if (!device) return response.status(400).send({ error: 'missing device header' });
    const { lib } = await requestStore(request);
    await registerDevice(lib, device, request.get('User-Agent') ?? '');
    response.send({ devices: await listDevices(lib) });
}));

/** Renames (`name`), deletes (`deleted: true`) or restores (`deleted: false`) a device. */
router.post('/devices/change', storeRoute('changing a device', async (request, response) => {
    const { id, name, deleted } = request.body ?? {};
    const device = deviceIdOf(id);
    if (!device) return response.status(400).send({ error: 'invalid device id' });
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) return response.status(400).send({ error: 'name must be a non-empty string' });
    if (deleted !== undefined && typeof deleted !== 'boolean') return response.status(400).send({ error: 'deleted must be a boolean' });
    const { lib } = await requestStore(request);
    if (!await changeDevice(lib, device, { ...(name === undefined ? {} : { name: name.trim() }), ...(deleted === undefined ? {} : { deleted }) })) return response.status(404).send({ error: 'no such device' });
    response.send({ devices: await listDevices(lib) });
}));

/** Server history: each server connected to, by connection kind (`label`), with its last connection time. */
router.post('/servers', storeRoute('reading the server history', async (request, response) => {
    const document = settingsDocumentOf(request.user.directories);
    response.send({ servers: document ? document.servers() : [] });
}));

/** Records a connection to server `url` (`label`) with the current time. */
router.post('/servers/connected', storeRoute('recording a server connected to', async (request, response) => {
    const { label, url } = request.body ?? {};
    if (typeof label !== 'string' || label === '' || typeof url !== 'string' || url === '') return response.status(400).send({ error: 'label and url must be non-empty strings' });
    const document = settingsDocumentOf(request.user.directories);
    if (!document) return response.status(409).send({ error: 'settings not open' });
    await document.serverConnected(label, url);
    response.send({ servers: document.servers() });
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
