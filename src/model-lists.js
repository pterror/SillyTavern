import fs from 'node:fs';
import path from 'node:path';
import { MODEL_SETTING, SERVER_CONTEXT_TYPES, limitRecord } from '@st/settings/model-limits';

/** `reportedContextList` values. */
const REPORTED_CONTEXT_LISTS = [...SERVER_CONTEXT_TYPES, 'novel'];

/** @typedef {import('@st/settings/model-limits').ModelRecord} ModelRecord */

/** @type {Map<string, { version: number, lists: Map<string, readonly ModelRecord[]> }>} */
const users = new Map();

/** @param {{ root: string }} directories */
const userOf = directories => {
    let user = users.get(directories.root);
    if (!user) users.set(directories.root, user = { version: 0, lists: new Map() });
    return user;
};

/**
 * @param {{ root: string }} directories
 * @param {string} source
 */
const fileOf = (directories, source) => path.join(directories.root, 'model-lists', `${source}.json`);

/** Chat completion sources, and the lists holding a reported context size (`reportedContextList`). */
const kept = (/** @type {string} */ source) => Object.hasOwn(MODEL_SETTING, source) || REPORTED_CONTEXT_LISTS.includes(source);

/**
 * @param {{ root: string }} directories
 * @param {string} source chat completion source, or a `reportedContextList`
 * @returns {readonly ModelRecord[]}
 */
export function modelListOf(directories, source) {
    if (!kept(source)) return [];
    const user = userOf(directories);
    let list = user.lists.get(source);
    if (!list) {
        try {
            const fileModels = JSON.parse(fs.readFileSync(fileOf(directories, source), 'utf8'));
            list = Array.isArray(fileModels) ? fileModels : [];
        } catch (error) {
            if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') console.warn(`[model lists] ${source} unreadable, using empty list:`, error);
            list = [];
        }
        user.lists.set(source, list);
    }
    return list;
}

/**
 * @param {{ root: string }} directories
 */
export const modelListsVersion = directories => userOf(directories).version;

/**
 * @param {{ root: string }} directories
 * @param {string} source
 * @param {unknown[]} records
 * @returns {Promise<boolean>}
 */
export function rememberModelList(directories, source, records) {
    if (!kept(source)) return Promise.resolve(false);
    const list = records.filter(record => record !== null && typeof record === 'object').map(record => limitRecord(/** @type {ModelRecord} */ (record)));
    const file = fileOf(directories, source);
    // Writes to one file run one at a time: two at once would share its `.tmp`, and the second rename would find it gone.
    const write = (writes.get(file) ?? Promise.resolve(false)).catch(() => false).then(() => store(directories, source, file, list));
    writes.set(file, write);
    void write.finally(() => writes.get(file) === write && writes.delete(file)).catch(() => {});
    return write;
}

/** @type {Map<string, Promise<boolean>>} The last write queued per model list file. */
const writes = new Map();

/**
 * @param {{ root: string }} directories
 * @param {string} source
 * @param {string} file
 * @param {readonly ModelRecord[]} list
 */
async function store(directories, source, file, list) {
    const text = JSON.stringify(list);
    if (JSON.stringify(modelListOf(directories, source)) === text) return false;
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(`${file}.tmp`, text);
    await fs.promises.rename(`${file}.tmp`, file);
    const user = userOf(directories);
    user.lists.set(source, list);
    user.version++;
    return true;
}

/**
 * @param {{ root: string }} directories
 */
export function forgetModelLists(directories) {
    users.delete(directories.root);
}
