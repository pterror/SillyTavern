import { STATEMENT_PREFIX, TYPE } from '../library-codes.js';
import { basedOn, historyWrites } from '../entity-values.js';
import { changing } from '../../engine/changes.js';
import { canonicalStringify } from '../../public/scripts/hash-utils.js';
import { bookKey } from '../world-info-keys.js';
import { draft, without } from './entity-draft.js';
import { BUNDLE_TYPES, USER_LISTS } from './refs.js';
import { FOLLOWS_TEXT_GENERATION } from './capabilities.js';
import { keysOf, readCatalog, readDraft, writeDrafts } from './model-store.js';
import { CHOICE, SELECTION_FIELD, chooseRecord, readChoices, selectionOf } from './book-choices.js';


const CATALOG_TYPES = Object.freeze([
    TYPE.connection, TYPE.connectionProfile, TYPE.proxy, TYPE.persona, TYPE.serverHistory, TYPE.modelTemplateBinding,
    TYPE.regexScript, TYPE.regexPreset, TYPE.globalVariable, TYPE.dataBankFile, TYPE.biasList,
]);

const PAGE = 500;

const STATEMENTS = Object.freeze({
    settings: `${STATEMENT_PREFIX}settings`,
    personas: `${STATEMENT_PREFIX}personas`,
    dataBank: `${STATEMENT_PREFIX}dataBank`,
    quickReplies: `${STATEMENT_PREFIX}quickReplies`,
});

/**
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {import('./settings-compat.js').UserModel} UserModel
 * @typedef {{ bundles?: Record<string, string>, overrides?: Record<string, unknown> }} LevelSettings
 * @typedef {{ personas?: string[], dataBank?: string[], quickReplies?: { items: string[], hidden: string[] }, settings?: LevelSettings }} OwnerStatements
 * @typedef {import('./book-choices.js').Chosen} Chosen
 */

/**
 * @param {UserModel} model
 * @returns {{ selected: string[], personas: Map<string, string> }}
 */
function choicesOf(model) {
    return {
        selected: selectionOf(model.user.overrides[SELECTION_FIELD])?.names ?? [],
        personas: new Map(model.entities.filter(e => e.type === TYPE.persona).map(e => [e.key, typeof e.values.lorebook === 'string' ? e.values.lorebook : ''])),
    };
}

/**
 * @param {UserModel} model
 * @param {Chosen} chosen
 * @returns {UserModel}
 */
export function withChosen(model, chosen) {
    let { user, entities } = model;
    if (chosen.selected) {
        const rest = selectionOf(user.overrides[SELECTION_FIELD])?.rest ?? {};
        user = { ...user, overrides: { ...user.overrides, [SELECTION_FIELD]: { ...rest, globalSelect: chosen.selected } } };
    }
    if (chosen.personas.size) {
        entities = entities.map(e => (e.type === TYPE.persona && chosen.personas.has(e.key) ? { ...e, values: { ...e.values, lorebook: chosen.personas.get(e.key) } } : e));
    }
    return { ...model, user, entities };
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
 * @param {UserModel['statements']} statements
 * @returns {Map<string, { type: number, key: string, says: OwnerStatements }>}
 */
function ownersOf(statements) {
    /** @type {Map<string, { type: number, key: string, says: OwnerStatements }>} */
    const owners = new Map();
    const at = (/** @type {'character' | 'group'} */ kind, /** @type {string} */ key) => {
        const id = `${kind}:${key}`;
        if (!owners.has(id)) owners.set(id, { type: kind === 'group' ? TYPE.group : TYPE.character, key, says: {} });
        return /** @type {OwnerStatements} */ (owners.get(id)?.says);
    };
    for (const { owner, personas } of statements.personasConnected ?? []) at(owner.type, owner.id).personas = personas;
    for (const { avatar, files } of statements.dataBank?.characters ?? []) at('character', avatar).dataBank = files;
    for (const { avatar, items, hidden } of statements.quickReplies?.characters ?? []) at('character', avatar).quickReplies = { items, hidden };
    for (const [owner, settings] of Object.entries(statements.levels ?? {})) {
        const colon = owner.indexOf(':');
        at(/** @type {'character' | 'group'} */ (owner.slice(0, colon)), owner.slice(colon + 1)).settings = settings;
    }
    return owners;
}

/**
 * @param {string} handle
 * @param {UserModel} model
 * @param {Map<string, { type: number, key: string }>} owners
 * @returns {EntityDraft}
 */
export function userDraftOf(handle, model, owners) {
    const { user, statements } = model;
    /** @type {Record<string, unknown>} */
    const values = {};
    for (const [field, value] of Object.entries(user.overrides)) {
        const selection = field === SELECTION_FIELD ? selectionOf(value) : null;
        if (!selection) values[`o:${field}`] = value;
        else if (Object.keys(selection.rest).length) values[`o:${field}`] = selection.rest;
    }
    for (const [group, ref] of Object.entries(user.bundles)) values[`b:${group}`] = ref;
    const slot = (/** @type {string} */ name, /** @type {unknown} */ value) => {
        if (value !== undefined) values[`s:${name}`] = value;
    };
    slot('textGeneration', statements.textGeneration);
    for (const [family, key] of Object.entries(statements.remembered ?? {})) slot(`remembered.${family}`, key);
    for (const [name, statement] of Object.entries(statements.capabilities ?? {})) slot(`capability.${name}`, capabilityValue(statement));
    slot('proxy', statements.proxy);
    slot('profile', statements.profile);
    slot('persona', statements.persona);
    slot('currentPersona', statements.currentPersona);
    slot('regexPreset', statements.regexPreset);
    slot('username', statements.username);
    slot('disabledElsewhere', statements.dataBank?.disabledElsewhere);
    slot('sources', statements.sources);
    for (const [type, keys] of Object.entries(statements.order ?? {})) slot(`order.${type}`, keys);
    for (const [key, value] of Object.entries(model.ext)) values[`ext:${key}`] = value;
    for (const [key, value] of Object.entries(model.unknown)) values[`key:${key}`] = value;
    const ownerList = (/** @type {number} */ type) => [...owners.values()].filter(h => h.type === type).map(h => h.key);
    /** @type {Record<number, string[] | undefined>} */
    const lists = {
        [USER_LISTS.regexScripts]: statements.regexScripts,
        [USER_LISTS.regexPresets]: statements.regexPresets,
        [USER_LISTS.proxies]: model.entities.filter(e => e.type === TYPE.proxy).map(e => e.key),
        [USER_LISTS.dataBank]: statements.dataBank?.user,
        [USER_LISTS.quickReplySets]: statements.quickReplies?.user.items,
        [USER_LISTS.quickReplyHidden]: statements.quickReplies?.user.hidden,
        [USER_LISTS.characters]: ownerList(TYPE.character),
        [USER_LISTS.groups]: ownerList(TYPE.group),
    };
    if (statements.dataBank) values['s:dataBank'] = true;
    return draft(TYPE.user, handle, values, /** @type {Record<number, string[]>} */ (Object.fromEntries(Object.entries(lists).filter(([, items]) => items !== undefined))));
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @param {UserModel} model
 * @param {{ actor?: import('../world-info-engine.js').Actor | null, bundles?: EntityDraft[], previous?: UserModel }} [options]
 * @returns {Promise<{ warnings: string[], kept: string[], chosen: Chosen }>}
 */
export async function writeUserModel(lib, handle, model, { actor = null, bundles = [], previous } = {}) {
    /** @type {string[]} */
    const warnings = [];
    const owners = ownersOf(model.statements);
    const ownerIds = await lib.store.libraryIds([...owners.values()].map(h => [h.type, h.key]));
    /** @type {{ type: number, key: string, says: OwnerStatements }[]} */
    const orphans = [];
    [...owners.entries()].forEach(([id, owner], i) => {
        if (ownerIds[i] !== null) return;
        orphans.push(owner);
        owners.delete(id);
        if (!previous?.kept?.includes(owner.key)) warnings.push(`${owner.key} isn't in the library: the statements made at it are kept as they came`);
    });
    /** @type {[number, string][]} */
    const refs = [];
    for (const { type, key, says } of owners.values()) {
        refs.push([type, key]);
        for (const avatar of says.personas ?? []) refs.push([TYPE.persona, avatar]);
        for (const url of says.dataBank ?? []) refs.push([TYPE.dataBankFile, url]);
        for (const name of [...(says.quickReplies?.items ?? []), ...(says.quickReplies?.hidden ?? [])]) refs.push([TYPE.quickReplySet, name]);
        for (const [group, ref] of Object.entries(says.settings?.bundles ?? {})) refs.push([BUNDLE_TYPES[group], ref]);
    }
    const user = userDraftOf(handle, model, owners);
    if (orphans.length) user.values['s:orphans'] = orphans;
    const id = (/** @type {EntityDraft} */ d) => `${d.type}:${d.key}`;
    const before = new Map((previous?.entities ?? []).map(d => [id(d), canonicalStringify(d)]));
    const changed = previous ? model.entities.filter(d => before.get(id(d)) !== canonicalStringify(d)) : model.entities;
    const kept = new Set(model.entities.map(id));
    const gone = (previous?.entities ?? []).filter(d => !kept.has(id(d)));
    const next = choicesOf(model);
    const was = previous ? choicesOf(previous) : null;
    const selectedChanged = was ? JSON.stringify(was.selected) !== JSON.stringify(next.selected) : next.selected.length > 0;
    const personasChanged = [...next.personas].filter(([avatar, name]) => (was?.personas.get(avatar) ?? '') !== name);
    /** @type {{ id: bigint, avatar: string | null, lorebookNames: string[] }[]} */
    const chose = [];
    const stored = (/** @type {EntityDraft} */ d) => (d.type === TYPE.persona && Object.hasOwn(d.values, 'lorebook') ? { ...d, values: without(d.values, ['lorebook']) } : d);
    await writeDrafts(lib, [...bundles, ...changed.map(stored), user], {
        actor, warnings, refs,
        extra: async (ids, stamp) => {
            chose.length = 0;
            const choices = [];
            const userId = ids.get(`${TYPE.user}:${handle}`);
            if (selectedChanged && userId !== undefined) {
                choices.push(chooseRecord(userId, CHOICE.selected, next.selected));
                chose.push({ id: userId, avatar: null, lorebookNames: next.selected });
            }
            for (const [avatar, name] of personasChanged) {
                const persona = ids.get(`${TYPE.persona}:${avatar}`);
                if (persona === undefined) continue;
                choices.push(chooseRecord(persona, CHOICE.lorebook, name ? [name] : []));
                chose.push({ id: persona, avatar, lorebookNames: name ? [name] : [] });
            }
            const writes = historyWrites(stamp);
            const deletedIds = await lib.store.libraryIds(gone.flatMap(partsAndSelf).map(d => [d.type, d.key]));
            const removed = deletedIds.filter(x => x !== null).map(entity => ({ kind: 'histEntityDelete', entity, ...stamp() }));
            const idOf = (/** @type {number} */ type, /** @type {string} */ key) => ids.get(`${type}:${key}`);
            const records = [];
            for (const { type, key, says } of owners.values()) {
                const owner = idOf(type, key);
                if (owner === undefined) continue;
                const [stored] = await lib.entities([owner]);
                const ref = (/** @type {number} */ t, /** @type {string[]} */ keys) => keys.map(k => idOf(t, k)).filter(id => id !== undefined).map(String);
                /** @type {[string, unknown][]} */
                const next = [
                    [STATEMENTS.personas, says.personas && ref(TYPE.persona, says.personas)],
                    [STATEMENTS.dataBank, says.dataBank && ref(TYPE.dataBankFile, says.dataBank)],
                    [STATEMENTS.quickReplies, says.quickReplies && { items: ref(TYPE.quickReplySet, says.quickReplies.items), hidden: ref(TYPE.quickReplySet, says.quickReplies.hidden) }],
                    [STATEMENTS.settings, says.settings && {
                        bundles: Object.fromEntries(Object.entries(says.settings.bundles ?? {})
                            .map(([group, key]) => [group, idOf(BUNDLE_TYPES[group], key)])
                            .filter(([, id]) => id !== undefined)
                            .map(([group, id]) => [group, String(id)])),
                        overrides: says.settings.overrides ?? {},
                    }],
                ];
                for (const [field, value] of next) {
                    const was = stored?.values.find(v => v.field === field)?.json;
                    if (value === undefined) {
                        if (was !== undefined) records.push(...basedOn(stored, writes.delete(owner, field)));
                        continue;
                    }
                    const json = JSON.stringify(value);
                    if (json !== was) records.push(...basedOn(stored, writes.json(owner, field, json, was)));
                }
            }
            return [...records, ...removed, ...choices];
        },
    });
    /** @type {Chosen} */
    const chosen = { personas: new Map() };
    const choicesByOwner = chose.length ? await readChoices(lib, chose.map(c => c.id)) : new Map();
    for (const { id: owner, avatar, lorebookNames } of chose) {
        const names = choicesByOwner.get(owner)?.get(avatar === null ? CHOICE.selected : CHOICE.lorebook) ?? [];
        for (const name of lorebookNames) {
            if (names.includes(bookKey(name))) continue;
            warnings.push(avatar === null
                ? `${SELECTION_FIELD}.globalSelect names ${JSON.stringify(name)}, which is no lorebook; left out`
                : `persona ${JSON.stringify(avatar)}: its lorebook ${JSON.stringify(name)} is no lorebook; left out`);
        }
        if (avatar === null) chosen.selected = names;
        else chosen.personas.set(avatar, names[0] ?? '');
    }
    return { warnings, kept: orphans.map(o => o.key), chosen };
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
    const level = { level: 'user', bundles: {}, overrides: {} };
    /** @type {Record<string, any>} */
    const statements = { remembered: {}, capabilities: {} };
    /** @type {unknown} */
    let disabledElsewhere;
    /** @type {{ type: number, key: string, says: OwnerStatements }[]} */
    let orphans = [];
    /** @type {Record<string, unknown>} */
    const ext = {};
    /** @type {Record<string, unknown>} */
    const unknown = {};
    for (const [field, value] of Object.entries(user.values)) {
        const name = field.slice(field.indexOf(':') + 1);
        if (field.startsWith('o:')) level.overrides[name] = value;
        else if (field.startsWith('b:')) level.bundles[name] = /** @type {string} */ (value);
        else if (field.startsWith('ext:')) ext[name] = value;
        else if (field.startsWith('key:')) unknown[name] = value;
        else if (name.startsWith('remembered.')) statements.remembered[name.slice('remembered.'.length)] = value;
        else if (name.startsWith('capability.')) statements.capabilities[name.slice('capability.'.length)] = capabilityOf(value);
        else if (name === 'disabledElsewhere') disabledElsewhere = value;
        else if (name.startsWith('order.')) (statements.order ??= {})[name.slice('order.'.length)] = value;
        else if (name === 'orphans') orphans = /** @type {any[]} */ (value);
        else if (name !== 'dataBank') statements[name] = value;
    }
    const list = (/** @type {number} */ n) => /** @type {string[] | undefined} */ (user.lists?.[n]);
    if (list(USER_LISTS.regexScripts)) statements.regexScripts = list(USER_LISTS.regexScripts);
    if (list(USER_LISTS.regexPresets)) statements.regexPresets = list(USER_LISTS.regexPresets);
    if (user.values['s:dataBank'] === true) {
        statements.dataBank = { user: list(USER_LISTS.dataBank) ?? [], characters: [], disabledElsewhere: disabledElsewhere ?? [] };
    }
    if (list(USER_LISTS.quickReplySets)) {
        statements.quickReplies = { user: { items: list(USER_LISTS.quickReplySets), hidden: list(USER_LISTS.quickReplyHidden) ?? [] }, characters: [] };
    }
    statements.personasConnected = [];

    const owners = [
        ...(list(USER_LISTS.characters) ?? []).map(key => ({ type: TYPE.character, kind: 'character', key })),
        ...(list(USER_LISTS.groups) ?? []).map(key => ({ type: TYPE.group, kind: 'group', key })),
    ];
    for (const owner of owners) {
        const entity = await lib.entity(owner.type, owner.key);
        if (!entity) continue;
        const json = (/** @type {string} */ field) => {
            const v = entity.values.find(x => x.field === field)?.json;
            return v === undefined ? undefined : JSON.parse(v);
        };
        const personas = json(STATEMENTS.personas);
        const files = json(STATEMENTS.dataBank);
        const qr = json(STATEMENTS.quickReplies);
        const settings = json(STATEMENTS.settings);
        const keys = await keysOf(lib, [...(personas ?? []), ...(files ?? []), ...(qr?.items ?? []), ...(qr?.hidden ?? []), ...Object.values(settings?.bundles ?? {})].map(id => BigInt(/** @type {string} */ (id))));
        const named = (/** @type {string[]} */ ids) => ids.map(id => keys.get(id)).filter(k => k !== undefined);
        if (personas) statements.personasConnected.push({ owner: { type: owner.kind, id: owner.key }, personas: named(personas) });
        if (files) (statements.dataBank ??= { user: [], characters: [], disabledElsewhere: [] }).characters.push({ avatar: owner.key, files: named(files) });
        if (qr) (statements.quickReplies ??= { user: { items: [], hidden: [] }, characters: [] }).characters.push({ avatar: owner.key, items: named(qr.items), hidden: named(qr.hidden) });
        if (settings) {
            (statements.levels ??= {})[`${owner.kind}:${owner.key}`] = {
                bundles: Object.fromEntries(Object.entries(settings.bundles ?? {}).map(([group, id]) => [group, keys.get(String(id))]).filter(([, key]) => key !== undefined)),
                overrides: settings.overrides ?? {},
            };
        }
    }
    for (const { type, key, says } of orphans) {
        if (says.personas) statements.personasConnected.push({ owner: { type: type === TYPE.group ? 'group' : 'character', id: key }, personas: says.personas });
        if (says.dataBank) (statements.dataBank ??= { user: [], characters: [], disabledElsewhere: [] }).characters.push({ avatar: key, files: says.dataBank });
        if (says.quickReplies) (statements.quickReplies ??= { user: { items: [], hidden: [] }, characters: [] }).characters.push({ avatar: key, ...says.quickReplies });
        if (says.settings) (statements.levels ??= {})[`${type === TYPE.group ? 'group' : 'character'}:${key}`] = says.settings;
    }
    const chosen = await storedChoices(lib, handle, level, entities);
    return { user: level, entities, ext, unknown, elsewhere: {}, statements, secrets: [], warnings: chosen.warnings, kept: orphans.map(o => o.key), choicesByName: chosen.byName };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @param {UserModel['user']} level
 * @param {EntityDraft[]} entities
 * @returns {Promise<{ byName: boolean, warnings: string[] }>}
 */
async function storedChoices(lib, handle, level, entities) {
    /** @type {string[]} */
    const warnings = [];
    let byName = false;
    const personas = entities.filter(e => e.type === TYPE.persona);
    const [userId] = await lib.ids(TYPE.user, [handle]);
    const personaIds = personas.length ? await lib.ids(TYPE.persona, personas.map(p => p.key)) : [];
    const choicesByOwner = await readChoices(lib, [userId, ...personaIds].filter(id => id !== null));
    const stored = level.overrides[SELECTION_FIELD];
    const selection = selectionOf(stored);
    const named = selection !== null && (typeof stored !== 'object' || Array.isArray(stored) || Object.hasOwn(/** @type {object} */ (stored), 'globalSelect'));
    if (named) byName = true;
    const selected = named ? /** @type {{ names: string[] }} */ (selection).names : (userId === null ? undefined : choicesByOwner.get(userId)?.get(CHOICE.selected)) ?? [];
    level.overrides[SELECTION_FIELD] = { ...(selection?.rest ?? {}), globalSelect: selected };
    const oldIds = personas.map(p => p.values.lorebook).filter(v => typeof v === 'string' && /^[1-9]\d*$/.test(v));
    /** @type {{ id: bigint, key: string | null, defined: boolean }[]} */
    const resolved = oldIds.length ? await lib.store.worldQuery('resolved', { ids: oldIds.map(v => BigInt(/** @type {string} */ (v))) }) : [];
    const oldNames = new Map(oldIds.map((v, i) => [v, resolved[i]?.defined ? resolved[i].key : null]));
    personas.forEach((persona, i) => {
        if (Object.hasOwn(persona.values, 'lorebook')) {
            byName = true;
            const old = persona.values.lorebook;
            const name = typeof old === 'string' ? oldNames.get(old) : undefined;
            if (old !== '' && !name) warnings.push(`persona ${JSON.stringify(persona.key)}: its lorebook ${JSON.stringify(old)} is no lorebook; left out`);
            persona.values.lorebook = name ?? '';
            return;
        }
        const id = personaIds[i];
        persona.values.lorebook = (id === null ? undefined : choicesByOwner.get(id)?.get(CHOICE.lorebook)?.[0]) ?? '';
    });
    return { byName, warnings };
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
    for (let type = TYPE.user; type <= TYPE.device; type++) {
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
    for (const [list, type] of [[USER_LISTS.characters, TYPE.character], [USER_LISTS.groups, TYPE.group]]) {
        for (const key of /** @type {string[]} */ (user?.lists?.[list] ?? [])) {
            const owner = await lib.entity(type, key);
            for (const field of Object.values(STATEMENTS)) {
                if (owner?.values.some(v => v.field === field)) records.push(...basedOn(owner, writes.delete(owner.id, field)));
            }
        }
    }
    for (const id of ids) records.push({ kind: 'histEntityDelete', entity: id, ...stamp() });
    if (records.length) await lib.store.commit(records);
    return ids.length;
}
