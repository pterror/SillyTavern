import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: node scripts/view-state-history.mjs --data-root <data folder> [--sessions <n>]
Opens each user's store read-only and lists every recorded change of the pinned side panels, the character list's
page size and whether its search box is open, at every place a setting is stated (tabs, devices, the user, characters,
groups, worlds, bookmarks), with who made it and the value before and after; then the statements at each session's
chat line, the sessions by latest chat activity (--sessions, default 20), the tab a new tab starts from, and what each
tab reads now.
Prints those settings' values only. Writes nothing. Run it with the server stopped.`;

const args = process.argv.slice(2);
const option = (/** @type {string} */ name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
};
const dataRoot = option('--data-root');
const sessionsShown = Number(option('--sessions') ?? 20);
const known = new Set(['--data-root', '--sessions']);
if (!dataRoot || args.length % 2 !== 0 || args.some((a, i) => i % 2 === 0 && !known.has(a)) || !Number.isSafeInteger(sessionsShown) || sessionsShown < 0) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR } = await import('../src/user-stores.js');
const { TYPE, CHAT_SETTING } = await import('../src/library-codes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { PLACE_FIELD, BOOKMARK_FIELD, DEVICE_FIELDS } = await import('../src/settings-places.js');
const { ORDER_PREFIX, ON_PREFIX } = await import('../src/settings-cascade.js');
const { LAST_USED } = await import('../src/tab-start.js');

// The names the page states them under: public/scripts/RossAscends-mods.js (PINNED) and public/scripts/character-list.js
// (viewStorage keys, kept as `view/<key>`).
const SETTINGS = Object.freeze([
    'view/panel/left/pinned',
    'view/panel/right/pinned',
    'view/panel/charInfo/pinned',
    'view/Characters_PerPage',
    'view/characterSearchFormVisible',
]);

/**
 * The names whose statements change where a setting is read (settings-cascade.js, orderOf): `order/<name>`,
 * `order/<prefix>/`, …, `order/`, and the same under `on/`.
 * @param {string} prefix
 * @param {string} name
 */
function governing(prefix, name) {
    const parts = name.split('/');
    const names = [`${prefix}${name}`];
    for (let end = parts.length - 1; end >= 1; end--) names.push(`${prefix}${parts.slice(0, end).join('/')}/`);
    names.push(prefix);
    return names;
}
const NAMES = Object.freeze([...new Set([...SETTINGS, ...SETTINGS.flatMap(n => [...governing(ORDER_PREFIX, n), ...governing(ON_PREFIX, n)])])]);
const PAGE = 500;
const HISTORY_PAGE = 200;

const shown = (/** @type {unknown} */ v) => (v === undefined ? 'unset' : JSON.stringify(v));
const iso = (/** @type {number | null | undefined} */ ms) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : '?');

/**
 * @param {string} key a session key (UUIDv7: its first 48 bits are when it was made, ms)
 */
function madeAt(key) {
    const hex = key.replaceAll('-', '').slice(0, 12);
    return /^[0-9a-f]{12}$/.test(hex) ? Number.parseInt(hex, 16) : null;
}

/**
 * @param {string | undefined} json a place's statements, `{ bundles?, overrides? }`
 * @returns {Record<string, unknown>}
 */
function overridesOf(json) {
    if (json === undefined) return {};
    const parsed = JSON.parse(json);
    return parsed && typeof parsed.overrides === 'object' && parsed.overrides ? parsed.overrides : {};
}

/**
 * @param {Record<string, unknown>} overrides
 * @returns {Record<string, unknown>} only the names this script reports
 */
function picked(overrides) {
    return Object.fromEntries(NAMES.filter(n => Object.hasOwn(overrides, n)).map(n => [n, overrides[n]]));
}

/**
 * @param {any} store
 * @param {number} type
 * @returns {AsyncGenerator<{ id: bigint, key: string, added?: number, values: { field: number | string, text?: string, json?: string }[] }>}
 */
async function* entitiesOf(store, type) {
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await store.libraryOfType(type, after, PAGE);
        if (entities.length === 0) return;
        const stored = await store.libraryEntities(entities.map((/** @type {{ id: bigint }} */ e) => e.id));
        for (const [i, entity] of stored.entries()) if (entity) yield { ...entity, key: entities[i].key };
        if (!more) return;
        after = entities[entities.length - 1].key;
    }
}

/**
 * Every recorded change of one field, oldest first, with the value each left (undefined: none).
 * @param {any} store
 * @param {bigint} entity
 * @param {string} field
 */
async function fieldHistory(store, entity, field) {
    /** @type {any[]} */
    const changes = [];
    /** @type {bigint | undefined} */
    let before;
    for (;;) {
        const page = await store.worldQuery('history', { entity, field, limit: HISTORY_PAGE, ...(before === undefined ? {} : { before }) });
        changes.push(...page.changes);
        if (!page.more || page.changes.length === 0) break;
        before = page.changes[page.changes.length - 1].id;
    }
    changes.reverse();
    for (const change of changes) {
        if (change.kind !== 'set' && change.kind !== 'edit') continue;
        try {
            const value = await store.worldQuery('historyValue', { entity, field, id: change.id });
            change.left = value === null ? undefined : value.json ? value.value : JSON.stringify(value.value);
        } catch (error) {
            change.unreadable = String(error?.message ?? error);
        }
    }
    return changes;
}

/**
 * @param {any} store
 * @param {string} handle
 */
function actorNames(store, handle) {
    /** @type {Map<bigint, string>} */
    const sessions = new Map();
    /** @type {bigint | null | undefined} */
    let userId;
    return {
        async user(/** @type {bigint | null} */ id) {
            if (id === null) return 'no user';
            if (userId === undefined) [userId] = await store.chatQuery('ids', { space: SPACE.user, keys: [handle] });
            return id === userId ? handle : `user #${id}`;
        },
        async session(/** @type {bigint | null} */ id) {
            if (id === null) return 'no session';
            if (!sessions.has(id)) {
                const [row] = await store.chatQuery('sessions', { ids: [id] });
                sessions.set(id, row?.key ?? `session #${id}`);
            }
            return /** @type {string} */ (sessions.get(id));
        },
    };
}

/**
 * Prints the changes of a statements field that changed one of the names, as old → new per name.
 * @param {any} store
 * @param {ReturnType<typeof actorNames>} names
 * @param {string} label
 * @param {bigint} entity
 * @param {string} field
 * @param {(json: string | undefined) => Record<string, unknown>} read the reported names' values from what the field holds
 * @returns {Promise<Record<string, unknown>>} what the field holds now, of the names
 */
async function printHistory(store, names, label, entity, field, read) {
    const changes = await fieldHistory(store, entity, field);
    /** @type {Record<string, unknown>} */
    let was = {};
    /** @type {string[]} */
    const lines = [];
    for (const change of changes) {
        const by = `${await names.user(change.user)}, ${await names.session(change.session)}`;
        const head = `    change ${change.id} at ${iso(change.time)} (${change.kind}) by ${by}`;
        if (change.kind === 'forgotten') {
            lines.push(`${head}: history before change ${change.by} was forgotten; values from here on are as recorded after it`);
            continue;
        }
        if (change.unreadable) {
            lines.push(`${head}: its value can't be read (${change.unreadable})`);
            continue;
        }
        const now = change.kind === 'set' || change.kind === 'edit' ? read(change.left) : change.kind === 'delete' || change.kind === 'deleted' ? {} : was;
        const moved = NAMES.filter(n => JSON.stringify(was[n]) !== JSON.stringify(now[n]));
        if (moved.length) lines.push(`${head}: ${moved.map(n => `${n}: ${shown(was[n])} → ${shown(now[n])}`).join('; ')}`);
        was = now;
    }
    if (lines.length) {
        console.log(`  ${label}`);
        for (const line of lines) console.log(line);
    }
    return was;
}

const engine = loadEngine().binding;
const users = fs.readdirSync(dataRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(dataRoot, d.name, STORE_DIR)))
    .map(d => d.name)
    .sort();
if (users.length === 0) {
    console.error(`No user folder under ${dataRoot} holds a ${STORE_DIR}/ folder.`);
    process.exit(1);
}

for (const handle of users) {
    let store;
    try {
        store = await engine.Store.openReadOnly(path.join(dataRoot, handle, STORE_DIR));
    } catch (error) {
        console.error(`${handle}: the store can't be opened read-only, so nothing was read (is the server running?): ${error?.message ?? error}`);
        process.exitCode = 1;
        continue;
    }
    try {
        console.log(`${handle}`);
        const names = actorNames(store, handle);

        console.log(' tabs (stated at a tab, each keyed by its session):');
        /** @type {Map<string, Record<string, unknown>>} */
        const tabNow = new Map();
        let tabViews = 0;
        for await (const view of entitiesOf(store, TYPE.tabView)) {
            tabViews++;
            const label = `tab ${view.key} (session made ${iso(madeAt(view.key))}, tab view recorded ${iso(view.added)})`;
            tabNow.set(view.key, await printHistory(store, names, label, view.id, PLACE_FIELD, json => picked(overridesOf(json))));
        }
        console.log(`  (${tabViews} tab view${tabViews === 1 ? '' : 's'} in all; only those with a change of these settings are listed)`);
        for await (const used of entitiesOf(store, TYPE.tabUse)) {
            if (used.key !== LAST_USED.key) continue;
            const json = used.values.find(v => v.field === LAST_USED.field)?.json;
            if (json !== undefined) console.log(`  the tab used last, which a new tab starts from: ${JSON.parse(json)}`);
        }

        console.log(' devices:');
        /** @type {Map<string, Record<string, unknown>>} */
        const deviceNow = new Map();
        for await (const device of entitiesOf(store, TYPE.device)) {
            const value = (/** @type {string} */ field) => {
                const json = device.values.find(v => v.field === field)?.json;
                return json === undefined ? undefined : JSON.parse(json);
            };
            const deleted = value(DEVICE_FIELDS.deleted);
            const label = `device ${device.key} "${value(DEVICE_FIELDS.name) ?? ''}"${deleted === undefined ? '' : ` (deleted ${iso(deleted)})`}, last seen ${iso(value(DEVICE_FIELDS.seen))}`;
            deviceNow.set(device.key, await printHistory(store, names, label, device.id, PLACE_FIELD, json => picked(overridesOf(json))));
        }

        console.log(' user:');
        /** @type {Record<string, unknown>} */
        const userNow = {};
        for await (const user of entitiesOf(store, TYPE.user)) {
            if (user.key !== handle) continue;
            for (const name of NAMES) {
                const now = await printHistory(store, names, `user ${user.key}, ${name}`, user.id, `o:${name}`, json => (json === undefined ? {} : { [name]: JSON.parse(json) }));
                if (Object.hasOwn(now, name)) userNow[name] = now[name];
            }
        }

        console.log(' characters, groups and worlds:');
        for (const [type, kind] of /** @type {const} */ ([[TYPE.character, 'character'], [TYPE.group, 'group'], [TYPE.book, 'world']])) {
            for await (const entity of entitiesOf(store, type)) {
                await printHistory(store, names, `${kind} ${entity.key}`, entity.id, PLACE_FIELD, json => picked(overridesOf(json)));
            }
        }

        console.log(' bookmarks:');
        for await (const marks of entitiesOf(store, TYPE.bookmarkSettings)) {
            /** @type {unknown} */
            let after;
            for (;;) {
                const { fields, more } = await store.worldQuery('historyFields', { entity: marks.id, limit: PAGE, ...(after === undefined ? {} : { after }) });
                for (const field of fields) {
                    if (typeof field !== 'string' || !field.startsWith(BOOKMARK_FIELD)) continue;
                    await printHistory(store, names, `tree ${marks.key}, bookmark ${field.slice(BOOKMARK_FIELD.length)}`, marks.id, field, json => picked(overridesOf(json)));
                }
                if (!more || fields.length === 0) break;
                after = fields[fields.length - 1];
            }
        }

        /** @type {{ key: string, tree: bigint | null, at: bigint | null, name: unknown, position: unknown }[]} */
        const recent = [];
        /** @type {bigint | undefined} */
        let before;
        for (;;) {
            const page = await store.chatQuery('recent', { limit: PAGE, ...(before === undefined ? {} : { before }) });
            if (page.length === 0) break;
            const rows = await store.chatQuery('sessions', { ids: page.map((/** @type {any} */ e) => e.session) });
            for (const [i, e] of page.entries()) if (rows[i]) recent.push({ key: rows[i].key, tree: rows[i].tree, at: rows[i].at, name: rows[i].name, position: e.position });
            if (page.length < PAGE) break;
            before = page[page.length - 1].position;
        }

        console.log(' statements at the chat line each session is at (a chat\'s own history isn\'t read):');
        let chatStated = 0;
        for (const s of recent) {
            if (s.tree === null) continue;
            const state = await store.chatQuery('state', { tree: s.tree, ...(s.at === null ? {} : { at: s.at }) });
            const stated = NAMES.filter(n => state.some((/** @type {{ field: string }} */ e) => e.field === `${CHAT_SETTING}${n}`));
            if (!stated.length) continue;
            chatStated++;
            const values = stated.map(n => `${n} = ${state.find((/** @type {{ field: string, json: string }} */ e) => e.field === `${CHAT_SETTING}${n}`)?.json}`);
            console.log(`  session ${s.key}, tree ${s.tree}: ${values.join('; ')}`);
        }
        if (!chatStated) console.log('  none');

        const reads = (/** @type {string} */ session) => {
            const tab = tabNow.get(session) ?? {};
            return SETTINGS.map(n => `${n.slice('view/'.length)}=${shown(tab[n])}`).join(' ');
        };
        console.log(` sessions by latest chat activity (${recent.length} in all):`);
        for (const [i, s] of recent.slice(0, sessionsShown).entries()) {
            const named = typeof s.name === 'string' ? ` "${s.name}"` : '';
            console.log(`  ${i + 1}. ${s.key}${named} made ${iso(madeAt(s.key))}: stated at its tab: ${reads(s.key)}`);
        }

        console.log(' what each tab with a statement of these reads now, before chat, character, world and bookmark statements:');
        for (const [session, tab] of tabNow) {
            if (!Object.keys(tab).length) continue;
            console.log(`  tab ${session}: ${reads(session)}`);
        }
        for (const [device, values] of deviceNow) {
            if (Object.keys(values).length) console.log(`  under every tab of device ${device}: ${Object.entries(values).map(([n, v]) => `${n}=${shown(v)}`).join(' ')}`);
        }
        if (Object.keys(userNow).length) console.log(`  under every tab and device (user): ${Object.entries(userNow).map(([n, v]) => `${n}=${shown(v)}`).join(' ')}`);
    } finally {
        await store.close();
    }
}
