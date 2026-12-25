import { STATEMENT_PREFIX, TYPE } from '../library-codes.js';
import { basedOn, historyWrites } from '../entity-values.js';
import { changing } from '../../engine/changes.js';
import { canonicalStringify } from '../../public/scripts/hash-utils.js';
import { draft } from './entity-draft.js';
import { USER_LISTS } from './refs.js';
import { FOLLOWS_TEXT_GENERATION } from './capabilities.js';
import { keysOf, readCatalog, readDraft, writeDrafts } from './model-store.js';
import { CHOICE, SELECTION_FIELD, chooseRecord, readChoices, selectionOf } from './book-choices.js';
import { VALUE, nameIs, singleOf, singlesOf } from '../settings-cascade.js';

const CATALOG_TYPES = Object.freeze([
    TYPE.connection, TYPE.proxy, TYPE.serverHistory, TYPE.regexScript, TYPE.dataBankFile,
    TYPE.biasList, TYPE.preset,
]);

/** Entity types that make up a user's settings; deleted with the user. */
const MODEL_TYPES = Object.freeze([...Array.from({ length: TYPE.device - TYPE.user + 1 }, (_, i) => TYPE.user + i), TYPE.preset]);

const PAGE = 500;

/** The user's `Statement[]`. */
const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
/** On a character: ids of its files in the data bank. */
const DATA_BANK_FIELD = `${STATEMENT_PREFIX}dataBank`;

/**
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {import('./settings-compat.js').UserModel} UserModel
 * @typedef {import('../settings-cascade.js').Statement} Statement
 */

/** @param {UserModel} model */
export const selectedIn = model => selectionOf(singlesOf(model.user)[SELECTION_FIELD])?.books ?? [];

/**
 * @param {UserModel} model
 * @param {string[]} [selected] ids of the lorebooks selected everywhere
 * @returns {UserModel}
 */
export function withSelected(model, selected) {
    if (!selected) return model;
    const rest = selectionOf(singlesOf(model.user)[SELECTION_FIELD])?.rest ?? {};
    return { ...model, user: { ...model.user, statements: withSelection(model.user.statements, { ...rest, globalSelect: selected }) } };
}

/**
 * Sets the value of the SELECTION_FIELD statement in place, or prepends one.
 * @param {Statement[]} statements
 * @param {unknown} value
 * @returns {Statement[]}
 */
function withSelection(statements, value) {
    const at = statements.findIndex(statement => singleOf(statement) === SELECTION_FIELD);
    if (at === -1) return [{ set: nameIs(SELECTION_FIELD), aspect: VALUE, value }, ...statements];
    return statements.map((statement, i) => (i === at ? { ...statement, value } : statement));
}

/**
 * @param {string | null} statement
 */
function capabilityValue(statement) {
    if (statement === null) return null;
    return statement === FOLLOWS_TEXT_GENERATION ? { follows: FOLLOWS_TEXT_GENERATION } : statement;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function capabilityOf(value) {
    if (value && typeof value === 'object' && /** @type {any} */ (value).follows === FOLLOWS_TEXT_GENERATION) return FOLLOWS_TEXT_GENERATION;
    return typeof value === 'string' ? value : null;
}

/**
 * @param {EntityDraft} d
 * @returns {EntityDraft[]}
 */
function partsAndSelf(d) {
    return [d, ...Object.values(d.lists ?? {}).flat().filter(item => typeof item === 'object').flatMap(item => partsAndSelf(/** @type {EntityDraft} */ (item)))];
}

/**
 * Characters with files of their own in the data bank.
 * @param {UserModel['statements']} statements
 * @returns {Map<string, string[]>} file urls by avatar
 */
const dataBanksOf = statements => new Map((statements.dataBank?.characters ?? []).map((/** @type {{ avatar: string, files: string[] }} */ { avatar, files }) => [avatar, files]));

/**
 * @param {string} handle
 * @param {UserModel} model
 * @param {string[]} characters avatars of those with files of their own in the data bank
 * @returns {EntityDraft}
 */
export function userDraftOf(handle, model, characters) {
    const { user, statements } = model;
    // Selected books are stored as choices (book-choices.js); the selection's other options stay a statement.
    const stated = user.statements.flatMap((statement) => {
        const selection = singleOf(statement) === SELECTION_FIELD ? selectionOf(statement.value) : null;
        if (!selection) return [statement];
        return Object.keys(selection.rest).length ? [{ ...statement, value: selection.rest }] : [];
    });
    /** @type {Record<string, unknown>} */
    const values = stated.length ? { [SETTINGS_FIELD]: stated } : {};
    const slot = (/** @type {string} */ name, /** @type {unknown} */ value) => {
        if (value !== undefined) values[`s:${name}`] = value;
    };
    for (const [name, statement] of Object.entries(statements.capabilities ?? {})) slot(`capability.${name}`, capabilityValue(statement));
    slot('proxy', statements.proxy);
    slot('username', statements.username);
    slot('disabledElsewhere', statements.dataBank?.disabledElsewhere);
    slot('sources', statements.sources);
    for (const [type, keys] of Object.entries(statements.order ?? {})) slot(`order.${type}`, keys);
    for (const [key, value] of Object.entries(model.ext)) values[`ext:${key}`] = value;
    for (const [key, value] of Object.entries(model.unknown)) values[`key:${key}`] = value;
    /** @type {Record<number, string[] | undefined>} */
    const lists = {
        [USER_LISTS.regexScripts]: statements.regexScripts,
        [USER_LISTS.proxies]: model.entities.filter(e => e.type === TYPE.proxy).map(e => e.key),
        [USER_LISTS.dataBank]: statements.dataBank?.user,
        [USER_LISTS.characters]: characters,
    };
    if (statements.dataBank) values['s:dataBank'] = true;
    return draft(TYPE.user, handle, values, /** @type {Record<number, string[]>} */ (Object.fromEntries(Object.entries(lists).filter(([, items]) => items !== undefined))));
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @param {UserModel} model
 * @param {{ actor?: import('../world-info-engine.js').Actor | null, previous?: UserModel }} [options]
 * @returns {Promise<{ warnings: string[], kept: string[], selected?: string[] }>} `selected`: what `withSelected`
 *   takes, when the write changed it
 */
export async function writeUserModel(lib, handle, model, { actor = null, previous } = {}) {
    /** @type {string[]} */
    const warnings = [];
    const banks = dataBanksOf(model.statements);
    const avatars = [...banks.keys()];
    const found = await lib.ids(TYPE.character, avatars);
    /** @type {{ key: string, files: string[] }[]} */
    const orphans = [];
    avatars.forEach((avatar, i) => {
        if (found[i] !== null) return;
        orphans.push({ key: avatar, files: banks.get(avatar) ?? [] });
        banks.delete(avatar);
        if (!previous?.kept?.includes(avatar)) warnings.push(`${avatar}: not in library; kept its data bank files unchanged`);
    });
    /** @type {[number, string][]} */
    const refs = [...banks].flatMap(([avatar, files]) => [[TYPE.character, avatar], ...files.map(url => /** @type {[number, string]} */ ([TYPE.dataBankFile, url]))]);
    const user = userDraftOf(handle, model, [...banks.keys()]);
    if (orphans.length) user.values['s:orphans'] = orphans;
    const id = (/** @type {EntityDraft} */ d) => `${d.type}:${d.key}`;
    const before = new Map((previous?.entities ?? []).map(d => [id(d), canonicalStringify(d)]));
    const written = previous ? model.entities.filter(d => before.get(id(d)) !== canonicalStringify(d)) : model.entities;
    const kept = new Set(model.entities.map(id));
    const gone = (previous?.entities ?? []).filter(d => !kept.has(id(d)));
    const books = selectedIn(model);
    const selecting = previous ? JSON.stringify(selectedIn(previous)) !== JSON.stringify(books) : books.length > 0;
    /** @type {bigint | undefined} */
    let userId;
    await writeDrafts(lib, [...written, user], {
        actor, warnings, refs,
        extra: async (ids, stamp) => {
            userId = ids.get(`${TYPE.user}:${handle}`);
            const writes = historyWrites(stamp);
            const deletedIds = await lib.store.libraryIds(gone.flatMap(partsAndSelf).map(d => [d.type, d.key]));
            /** @type {object[]} */
            const records = deletedIds.filter(x => x !== null).map(entity => ({ kind: 'histEntityDelete', entity, ...stamp() }));
            const had = dataBanksOf(previous?.statements ?? {});
            for (const avatar of new Set([...had.keys(), ...banks.keys()])) {
                const [owner] = await lib.ids(TYPE.character, [avatar]);
                if (owner === null) continue;
                const [stored] = await lib.entities([owner], { fields: [DATA_BANK_FIELD], lists: [] });
                const was = stored?.values.find(v => v.field === DATA_BANK_FIELD)?.json;
                const files = banks.get(avatar);
                const json = files && JSON.stringify(files.map(url => ids.get(`${TYPE.dataBankFile}:${url}`)).filter(x => x !== undefined).map(String));
                if (json === was) continue;
                records.push(...basedOn(stored, json === undefined ? writes.delete(owner, DATA_BANK_FIELD) : writes.json(owner, DATA_BANK_FIELD, json, was)));
            }
            if (selecting && userId !== undefined) records.push(chooseRecord(userId, CHOICE.selected, books.filter(book => /^\d+$/.test(book))));
            return records;
        },
    });
    const result = { warnings, kept: orphans.map(o => o.key) };
    if (!selecting || userId === undefined) return result;
    const selected = await selectedOf(lib, userId);
    for (const book of books) if (!selected.includes(book)) warnings.push(noSuchSelected(book));
    return { ...result, selected };
}

/** @param {string} book */
export const noSuchSelected = book => `world_info_settings.world_info.globalSelect names ${JSON.stringify(book)}, which is no lorebook; left out`;

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint} user
 * @returns {Promise<string[]>} ids of the lorebooks the user has selected everywhere
 */
export async function selectedOf(lib, user) {
    return (await readChoices(lib, [user])).get(user)?.get(CHOICE.selected) ?? [];
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @returns {Promise<UserModel | null>}
 */
export async function readUserModel(lib, handle) {
    const user = await readDraft(lib, TYPE.user, handle);
    if (!user) return null;
    /** @type {EntityDraft[]} */
    const entities = [];
    for (const type of CATALOG_TYPES) {
        let after = null;
        for (;;) {
            const page = await readCatalog(lib, type, { after, limit: PAGE });
            entities.push(...page.drafts);
            if (!page.more) break;
            after = page.last;
        }
    }
    const proxyOrder = /** @type {string[]} */ (user.lists?.[USER_LISTS.proxies] ?? []);
    entities.sort((a, b) => (a.type === TYPE.proxy && b.type === TYPE.proxy ? proxyOrder.indexOf(a.key) - proxyOrder.indexOf(b.key) : 0));

    /** @type {UserModel['user']} */
    const level = { level: 'user', statements: [] };
    /** @type {Record<string, any>} */
    const statements = { capabilities: {} };
    /** @type {unknown} */
    let disabledElsewhere;
    /** @type {{ key: string, files: string[] }[]} */
    let orphans = [];
    /** @type {Record<string, unknown>} */
    const ext = {};
    /** @type {Record<string, unknown>} */
    const unknown = {};
    for (const [field, value] of Object.entries(user.values)) {
        const name = field.slice(field.indexOf(':') + 1);
        if (field === SETTINGS_FIELD) level.statements = Array.isArray(value) ? value : [];
        else if (field.startsWith('ext:')) ext[name] = value;
        else if (field.startsWith('key:')) unknown[name] = value;
        else if (name.startsWith('capability.')) statements.capabilities[name.slice('capability.'.length)] = capabilityOf(value);
        else if (name === 'disabledElsewhere') disabledElsewhere = value;
        else if (name.startsWith('order.')) (statements.order ??= {})[name.slice('order.'.length)] = value;
        else if (name === 'orphans') orphans = /** @type {any[]} */ (value);
        else if (name !== 'dataBank') statements[name] = value;
    }
    const list = (/** @type {number} */ n) => /** @type {string[] | undefined} */ (user.lists?.[n]);
    if (list(USER_LISTS.regexScripts)) statements.regexScripts = list(USER_LISTS.regexScripts);
    if (user.values['s:dataBank'] === true) {
        statements.dataBank = { user: list(USER_LISTS.dataBank) ?? [], characters: [], disabledElsewhere: disabledElsewhere ?? [] };
    }

    const bankOf = (/** @type {string} */ avatar, /** @type {string[]} */ files) => {
        (statements.dataBank ??= { user: [], characters: [], disabledElsewhere: [] }).characters.push({ avatar, files });
    };
    for (const avatar of list(USER_LISTS.characters) ?? []) {
        const json = (await lib.entity(TYPE.character, avatar))?.values.find(v => v.field === DATA_BANK_FIELD)?.json;
        if (json === undefined) continue;
        const ids = /** @type {string[]} */ (JSON.parse(json));
        const urls = await keysOf(lib, ids.map(BigInt));
        bankOf(avatar, ids.map(id => urls.get(id)).filter(url => url !== undefined));
    }
    for (const { key, files } of orphans) bankOf(key, files);
    const [userId] = await lib.ids(TYPE.user, [handle]);
    const { rest = {} } = selectionOf(singlesOf(level)[SELECTION_FIELD]) ?? {};
    level.statements = withSelection(level.statements, { ...rest, globalSelect: await selectedOf(lib, userId) });
    return { user: level, entities, ext, unknown, elsewhere: {}, statements, warnings: [], kept: orphans.map(o => o.key) };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @returns {Promise<number>}
 */
export function deleteUserModel(lib, handle) {
    return changing(() => deleteUserModelOnce(lib, handle));
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @returns {Promise<number>}
 */
async function deleteUserModelOnce(lib, handle) {
    const user = await readDraft(lib, TYPE.user, handle);
    /** @type {bigint[]} */
    const ids = [];
    for (const type of MODEL_TYPES) {
        let after = null;
        for (;;) {
            const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
            ids.push(...entities.map(e => e.id));
            if (!more || entities.length === 0) break;
            after = entities[entities.length - 1].key;
        }
    }
    /** @type {object[]} */
    const records = [];
    const stamp = await lib.stamper(null, records);
    const writes = historyWrites(stamp);
    for (const avatar of /** @type {string[]} */ (user?.lists?.[USER_LISTS.characters] ?? [])) {
        const owner = await lib.entity(TYPE.character, avatar);
        if (owner?.values.some(v => v.field === DATA_BANK_FIELD)) records.push(...basedOn(owner, writes.delete(owner.id, DATA_BANK_FIELD)));
    }
    for (const id of ids) records.push({ kind: 'histEntityDelete', entity: id, ...stamp() });
    if (records.length) await lib.store.commit(records);
    return ids.length;
}
