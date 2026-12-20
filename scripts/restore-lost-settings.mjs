#!/usr/bin/env node
// For each user folder under data/ (ST_DATA_ROOT overrides, for tests) with upstream originals in settings.before-model/:
// restores what check-lost-settings.mjs finds lost, against the model today's importer makes of those originals:
// - regex scripts and presets the store lacks are made; preset values it lacks are stated; switches presets lost
//   switch their counterparts on again
// - a user-level or preset value that differs is restored unless the user wrote it: the newest history write that
//   changed it (or the statement or switch giving it) is the user's if it is neither the converter session's nor the
//   first write of the field. Restored as the import holds it: a user statement, else the import's preset switched on
//   first at the user level (removing the user's statement), else the default
// - user-level connection settings that differ are the user's current choice and are left
// And in every user folder with a store/, originals or not: each stored proxy (the drawer's old proxy list) becomes a
// preset stating connection/url and connection/proxy_password, as the importer makes them (proxyPresets), unless a
// preset states it already; the proxy and the drawer's selected proxy are dropped.
// Reads no chats. Writes as the converter's session. Idempotent. Stop the server first.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = process.env.ST_DATA_ROOT ?? path.join(ROOT, 'data');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR } = await import('../src/user-stores.js');
const { LibraryEngine } = await import('../src/library-engine.js');
const { STATEMENT_PREFIX, TYPE } = await import('../src/library-codes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { changed, singleOf, singles, singlesOf } = await import('../src/settings-cascade.js');
const { presetDraft, presetOf, presetsIn, switchStatement } = await import('../src/settings-model/presets.js');
const { APP_DEFAULT, isAppDefault, proxyPresets } = await import('../src/settings-model/settings-compat.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { readUserModel, writeUserModel } = await import('../src/settings-model/user-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { FILES_ASIDE } = await import('../src/settings-store.js');
const { schemaOf, settingNames } = await import('../public/scripts/setting-schemas.js');
const { CONNECTION_SECRET, CONNECTION_TYPE } = await import('../public/scripts/settings.js');
const { SERVER_HINT, SWITCH, counterpartOf, enabledPresets, isDefault, plainName, presetsOf, readUpstream, resolverOf, same, switchedKeys, upstreamOf } = await import('./lost-settings.mjs');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */
/** @typedef {import('./lost-settings.mjs').Preset} Preset */

const PAGE = 500;
const SHORT = 60;
/** User-level passes at most: a pass after the first follows the switches the one before added. */
const PASSES = 4;
/** Writes as the converter's session, as the other repair scripts do. */
const CONVERTER_SESSION = 'convert-settings-statements';
/** User entity field holding the user level's statements (user-store.js). */
const USER_LIST = `${STATEMENT_PREFIX}settings`;
const q = JSON.stringify;

/** @param {string} name @param {unknown} value */
function shown(name, value) {
    const text = typeof value === 'string' && value !== '' && !/[\s"]/.test(value) ? value : q(value) ?? 'undefined';
    return `${name} ${text.length > SHORT ? `${text.slice(0, SHORT)}…` : text}`;
}
/** `name` and its value, except for secrets; APP_DEFAULT as the default, or "(default)" for a derived one. @param {string} name @param {unknown} value */
const stated = (name, value) => {
    if (name === CONNECTION_SECRET.name) return name;
    if (!isAppDefault(value)) return shown(name, value);
    return schemaOf(name)?.default === undefined ? `${name} (default)` : shown(name, schemaOf(name)?.default);
};

/** @param {string} name */
const isConnection = name => schemaOf(name)?.connection !== undefined;

/** @param {Statement[]} statements @param {string} name */
const singleIn = (statements, name) => singlesOf({ statements: Array.isArray(statements) ? statements : [] })[name];
/** @param {Statement[]} statements @param {string} key */
const switchIn = (statements, key) => (Array.isArray(statements) ? statements : []).find(s => s.set === true && s.aspect === `${SWITCH}${key}`)?.value;

/**
 * `statements` with `name` stated `value`: in place if stated, else last.
 * @param {Statement[]} statements
 * @param {string} name
 * @param {unknown} value
 */
function withSingle(statements, name, value) {
    const at = statements.findIndex(s => singleOf(s) === name);
    if (at === -1) return [...statements, ...singles({ [name]: value })];
    return statements.map((s, i) => (i === at ? { ...s, value: structuredClone(value) } : s));
}

/**
 * Writes of one entity field, newest first, each read as needed.
 * @param {any} lib
 * @param {bigint | undefined} entity
 * @param {string} field
 */
function historyOf(lib, entity, field) {
    /** @type {Promise<{ id: bigint, kind: string, session: bigint | null }[]> | undefined} */
    let changes;
    /** @type {Map<number, Promise<unknown>>} */
    const values = new Map();
    const list = () => (changes ??= (async () => {
        const out = [];
        if (entity === undefined) return out;
        /** @type {bigint | undefined} */
        let before;
        for (;;) {
            const page = await lib.store.worldQuery('history', { entity, field, ...(before === undefined ? {} : { before }), limit: PAGE });
            out.push(...page.changes);
            if (!page.more || !page.changes.length) return out;
            before = page.changes[page.changes.length - 1].id;
        }
    })());
    const valueAt = async (/** @type {number} */ i) => {
        const all = await list();
        if (i >= all.length || all[i].kind === 'delete') return undefined;
        if (!values.has(i)) {
            values.set(i, lib.store.worldQuery('historyValue', { entity, field, id: all[i].id }).then((/** @type {any} */ found) => {
                if (found === null) return undefined;
                return found.json ? JSON.parse(found.value) : found.value;
            }));
        }
        return values.get(i);
    };
    return {
        /**
         * The newest write that changed `pick` of the value: its change id, and whether it was a conversion (the
         * converter session's or the field's first write). Undefined if no write ever gave `pick` a value.
         * @param {(value: any) => unknown} pick
         * @param {bigint | null} converter converter session id
         */
        async lastChange(pick, converter) {
            const all = await list();
            for (let i = 0; i < all.length; i++) {
                const after = pick(await valueAt(i));
                const before = i + 1 < all.length ? pick(await valueAt(i + 1)) : undefined;
                if (same(after, before)) continue;
                return { id: all[i].id, conversion: (converter !== null && all[i].session === converter) || i === all.length - 1 };
            }
            return undefined;
        },
    };
}

/**
 * Stored proxies -> presets (`proxyPresets`); the proxies and the selected proxy are dropped.
 * @param {any} lib
 * @param {string} handle
 * @param {(line: string) => void} say
 */
async function proxiesToPresets(lib, handle, say) {
    const model = await readUserModel(lib, handle);
    if (!model) return;
    const proxies = model.entities.filter(e => e.type === TYPE.proxy);
    if (proxies.length === 0 && model.statements.proxy === undefined) return;
    const drafts = proxyPresets(proxies.map(e => ({ name: e.key, ...e.values })), presetsIn(model.entities), hint => keyOf(handle, hint));
    for (const draft of drafts) say(`created preset ${q(presetOf(draft).name)}`);
    for (const proxy of proxies) say(`removed proxy ${q(proxy.key)}`);
    const statements = { ...model.statements };
    delete statements.proxy;
    const next = { ...model, statements, entities: [...model.entities.filter(e => e.type !== TYPE.proxy), ...drafts] };
    const written = await writeUserModel(lib, handle, next, { previous: model, actor: { user: handle, session: CONVERTER_SESSION } });
    for (const warning of written.warnings) console.error(`warning: ${warning}`);
}

/**
 * @param {any} lib
 * @param {string} handle
 * @param {string} root user folder
 * @param {(line: string) => void} say
 */
async function restore(lib, handle, root, say) {
    const now = await readUserModel(lib, handle);
    const imported = upstreamOf(handle, root);
    if (!now || !imported) return;
    const { was, hints } = imported;
    const [converter = null] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });
    const next = structuredClone(now);
    const userEntity = await lib.entity(TYPE.user, handle);
    const userHistory = historyOf(lib, userEntity?.id, USER_LIST);
    /** @type {Map<string, ReturnType<typeof historyOf>>} */
    const presetHistories = new Map();
    const presetHistory = async (/** @type {string} */ key) => {
        if (!presetHistories.has(key)) presetHistories.set(key, historyOf(lib, (await lib.entity(TYPE.preset, key))?.id, 'statements'));
        return /** @type {ReturnType<typeof historyOf>} */ (presetHistories.get(key));
    };
    /** True if the newest of these writes is a conversion's, or none of them ever gave a value. */
    const converted = (/** @type {({ id: bigint, conversion: boolean } | undefined)[]} */ changes) => {
        const newest = changes.filter(c => c !== undefined).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
        return newest === undefined || newest.conversion;
    };

    // Regex scripts.
    const scripts = new Set(next.statements.regexScripts ?? []);
    const wasScripts = was.statements.regexScripts ?? [];
    for (const [index, key] of wasScripts.entries()) {
        if (scripts.has(key)) continue;
        const script = was.entities.find(e => e.type === TYPE.regexScript && e.key === key);
        if (!script) continue;
        if (!next.entities.some(e => e.type === TYPE.regexScript && e.key === key)) next.entities.push(structuredClone(script));
        const list = next.statements.regexScripts ?? [];
        const after = wasScripts.slice(0, index).findLast(k => list.includes(k));
        list.splice(after === undefined ? 0 : list.indexOf(after) + 1, 0, key);
        next.statements.regexScripts = list;
        scripts.add(key);
        say(`created regex script ${q(script.values.scriptName ?? key)}`);
    }

    // Presets: counterparts, then the missing ones made.
    const wasPresets = presetsOf(was);
    const nowPresets = presetsOf(next);
    /** @type {Map<string, Preset>} */
    const counterparts = new Map();
    for (const preset of wasPresets) {
        const found = counterpartOf(preset, nowPresets, hints);
        if (found) counterparts.set(preset.key, found);
    }
    const names = new Set(nowPresets.map(p => p.name));
    const unique = (/** @type {string} */ base) => {
        let name = base;
        for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
        names.add(name);
        return name;
    };
    /** @type {Preset[]} */
    const made = [];
    for (const preset of wasPresets) {
        if (counterparts.has(preset.key)) continue;
        const type = singlesOf(preset)[CONNECTION_TYPE.name];
        const base = (hints.get(preset.key) ?? '').startsWith(SERVER_HINT) && typeof type === 'string' ? `${type} connection`
            : !names.has(plainName(preset.name)) ? plainName(preset.name) : preset.name;
        const created = { key: preset.key, name: unique(base), statements: [] };
        counterparts.set(preset.key, created);
        made.push(created);
    }
    const counterpartKey = (/** @type {string} */ key) => counterparts.get(key)?.key ?? key;
    const remapped = (/** @type {Statement[]} */ statements) => statements.map(s => (s.set === true && typeof s.aspect === 'string' && s.aspect.startsWith(SWITCH) ? { ...s, aspect: `${SWITCH}${counterpartKey(s.aspect.slice(SWITCH.length))}` } : s));
    for (const preset of wasPresets) {
        const created = made.find(p => p.key === preset.key);
        if (!created) continue;
        created.statements = remapped(structuredClone(preset.statements));
        next.entities.push(presetDraft(created.key, created.name, created.statements));
        say(`created preset ${q(created.name)}`);
    }

    /** `<preset key>\0<setting>` of the preset values this run states. */
    const setHere = new Set();
    // Values and switches of presets that exist.
    for (const preset of wasPresets) {
        const found = /** @type {Preset} */ (counterparts.get(preset.key));
        if (made.includes(found)) continue;
        const entity = next.entities.find(e => e.type === TYPE.preset && e.key === found.key);
        if (!entity) continue;
        let statements = /** @type {Statement[]} */ (entity.values.statements ?? []);
        const history = await presetHistory(found.key);
        const had = singlesOf({ statements });
        for (const [name, value] of Object.entries(singlesOf(preset))) {
            const current = had[name];
            if (same(current, value) || (isDefault(name, current) && isDefault(name, value))) continue;
            if (!converted([await history.lastChange(list => singleIn(list, name), converter)])) continue;
            statements = withSingle(statements, name, value);
            setHere.add(`${found.key}\0${name}`);
            say(`set preset ${q(found.name)} ${stated(name, value)}`);
        }
        for (const key of switchedKeys(preset)) {
            const target = counterpartKey(key);
            if (switchIn(statements, target) === true) continue;
            if (!converted([await history.lastChange(list => switchIn(list, target), converter)])) continue;
            statements = [...statements.filter(s => !(s.set === true && s.aspect === `${SWITCH}${target}`)), switchStatement(target)];
            say(`linked ${q(found.name)} -> ${q(counterparts.get(key)?.name ?? key)}`);
        }
        if (statements !== entity.values.statements) entity.values = { ...entity.values, statements };
    }

    // User-level values, resolved through the presets as they now are; again until a pass changes nothing, since a
    // preset switched on for one setting gives others.
    const wasUser = singlesOf(was.user);
    const storedEnabled = new Set(enabledPresets(now));
    const resolveWas = resolverOf(was);
    for (let pass = 0, last = ''; pass < PASSES && last !== JSON.stringify(next.user.statements); pass++) {
        last = JSON.stringify(next.user.statements);
        for (const name of settingNames()) {
            if (name === CONNECTION_SECRET.name) continue;
            const before = resolveWas(name);
            const resolveNow = () => resolverOf(next)(name);
            const at = resolveNow();
            if (same(at.value, before.value) || (isDefault(name, at.value) && isDefault(name, before.value))) continue;
            const states = Object.hasOwn(singlesOf(next.user), name);
            if (isConnection(name) && states) continue;
            // A value a preset gives only through this run's changes is this run's, which has no history yet.
            const ours = at.preset !== undefined && (!storedEnabled.has(at.preset) || setHere.has(`${at.preset}\0${name}`));
            const changes = [await userHistory.lastChange(list => singleIn(list, name), converter)];
            if (at.preset !== undefined && !ours) {
                const key = at.preset;
                changes.push(await (await presetHistory(key)).lastChange(list => singleIn(list, name), converter));
                changes.push(await userHistory.lastChange(list => switchIn(list, key), converter));
            }
            if (!ours && !converted(changes)) continue;
            if (Object.hasOwn(wasUser, name)) {
                next.user.statements = changed(next.user.statements, { set: { [name]: structuredClone(wasUser[name]) } });
                say(`set user ${stated(name, wasUser[name])}`);
                continue;
            }
            // Without its statement, else also with the import's preset switched on first, else stated.
            const kept = next.user.statements;
            const gives = (/** @type {Statement[]} */ statements) => {
                next.user.statements = statements;
                const r = resolveNow();
                return same(r.value, before.value) || (isDefault(name, r.value) && isDefault(name, before.value));
            };
            const without = states ? changed(kept, { delete: [name] }) : kept;
            const key = before.preset === undefined ? undefined : counterpartKey(before.preset);
            const switched = key !== undefined && switchIn(without, key) !== true ? changed(without, { put: [switchStatement(key)] }) : undefined;
            if (states && gives(without)) {
                say(`removed user ${name}`);
            } else if (switched && gives(switched)) {
                if (states) say(`removed user ${name}`);
                say(`switched-on user ${q(counterparts.get(/** @type {string} */ (before.preset))?.name ?? key)}`);
            } else {
                next.user.statements = changed(kept, { set: { [name]: same(before.value, schemaOf(name)?.default) ? APP_DEFAULT : structuredClone(before.value) } });
                say(`set user ${stated(name, before.value)}`);
            }
        }
    }

    if (JSON.stringify([next.entities, next.user, next.statements]) !== JSON.stringify([now.entities, now.user, now.statements])) {
        const written = await writeUserModel(lib, handle, next, { previous: now, actor: { user: handle, session: CONVERTER_SESSION } });
        for (const warning of written.warnings) console.error(`warning: ${warning}`);
    }
}

const handles = fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort() : [];
if (!handles.length) {
    console.error(`error: no ${STORE_DIR}/ under ${q(dataRoot)}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by pid ${holders.join(',')}; stop the server first`);
    process.exit(1);
}
for (const handle of handles) {
    const root = path.join(dataRoot, handle);
    // Prefixed with the handle when there are several stores, like grep with several files.
    const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
    // Opened without `userStore`, which resumes worldbuilding jobs and waits for them on close.
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, STORE_DIR));
    try {
        await proxiesToPresets(lib, handle, say);
        if (readUpstream(path.join(root, FILES_ASIDE))) await restore(lib, handle, root, say);
    } finally {
        await lib.close();
    }
}
