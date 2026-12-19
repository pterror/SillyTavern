#!/usr/bin/env node
// One-off for statement-list stores from before 337ba42b0 and a353618c0: logit bias lists -> presets, last-opened
// book -> `world_info/last_opened` (logit-bias-presets.mjs). Run with the server stopped.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-logit-bias-and-last-opened.mjs --data-root <data folder> [--user <handle>] [--dry-run]
In each user folder with a store/ (or only --user):
- each logit bias list -> preset stating chat/logit_bias, named as the list (or "<name> (Logit Bias)" if taken);
  the list is deleted
- each chat/bias_preset_selected (user, tabs, devices, worlds, characters, groups, bookmarks, chats, presets) ->
  switch of that preset, in place; unknown names are dropped
- if the user gives no logit bias, the "Default (none)" preset is switched on (upstream's default selection)
- book-choice slot 2 -> user world_info/last_opened (unless set); the slot is cleared
Lists or the user's selection deleted by a page save after 337ba42b0 are recovered from history.
Pre-statement-list stores are skipped (convert-settings-statements.mjs does this too). Idempotent.
Stop the server first.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } } });
if (args.help || !args['data-root']) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 1);
}
const dataRoot = path.resolve(args['data-root']);
const dry = args['dry-run'] === true;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { CHAT_STATEMENTS, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { switchStatement } = await import('../src/settings-model/presets.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { DEFAULT_LIST, biasKeyOf, biasKeys, biasLists, biasPresetsOf, deletedSelection, deletions, givesBias, lastOpened, putBack, withBiasSwitches } = await import('./logit-bias-presets.mjs');
setStoreEngine(() => loadEngine().binding);

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const LIST = 'stmt:settings';
const BOOKMARK_LIST = 'stmt:settings:';
const ORPHANS = 's:orphans';
/** Writes as convert-settings-statements, which would have made these changes. */
const CONVERTER_SESSION = 'convert-settings-statements';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
const q = JSON.stringify;
/** For output only; see LAST_OPENED_SLOT in logit-bias-presets.mjs. */
const LAST_OPENED_CHOICE = 'book_choice:2';
const SWITCH = 'on:preset:';

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};

/** @param {any} lib @param {number} type */
async function* entitiesOf(lib, type) {
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
        for (const entity of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) if (entity) yield entity;
        if (!more || entities.length === 0) return;
        after = entities[entities.length - 1].key;
    }
}

/** @param {any} lib @param {bigint} entity */
async function fieldsOf(lib, entity) {
    const out = [];
    /** @type {any} */
    let after;
    for (;;) {
        const page = await lib.store.worldQuery('historyFields', { entity, ...(after === undefined ? {} : { after }), limit: PAGE });
        out.push(...page.fields);
        if (!page.more || !page.fields.length) return out;
        after = page.fields[page.fields.length - 1];
    }
}

/**
 * @param {any} store
 * @param {string} handle
 * @param {(line: string) => void} say prints a change
 */
async function convert(store, handle, say) {
    const { lib, chats } = store;
    const user = await lib.entity(TYPE.user, handle);
    // Only o: marks the pre-statement-list format; stores converted before 26b859b34 still have b: fields until
    // restore-theme-choices.mjs removes them.
    if (user?.values.some((/** @type {any} */ v) => typeof v.field === 'string' && v.field.startsWith('o:'))) {
        console.error(`skipped store ${q(handle)} unconverted`);
        return;
    }
    const actor = { user: handle, session: CONVERTER_SESSION };

    /** @type {any[]} */
    const presetEntities = [];
    for await (const preset of entitiesOf(lib, TYPE.preset)) presetEntities.push(preset);
    /** @type {Map<string, Statement[]>} */
    const presets = new Map(presetEntities.map(preset => [preset.key, valueAt(preset, 'statements') ?? []]));
    /** @type {Map<string, string>} */
    const names = new Map(presetEntities.map(preset => [String(valueAt(preset, 'name') ?? preset.key), preset.key]));
    const lists = await biasLists(lib, entitiesOf, presets);
    const keys = biasKeys(lists, handle);
    const keyOfName = biasKeyOf(keys, presets, names);
    const drafts = biasPresetsOf(lists, keys, { presets, names, taken: new Set(names.keys()) });
    for (const draft of drafts) say(`created preset ${q(String(draft.values.name))}${lists.find(list => keys.get(list.name) === draft.key)?.recovered ? ' from=history' : ''}`);
    const nameOf = (/** @type {string} */ key) => String(drafts.find(draft => draft.key === key)?.values.name ?? [...names].find(([, k]) => k === key)?.[0] ?? key);
    const switchesIn = (/** @type {Statement[]} */ list) => list.filter(statement => statement.value === true && statement.aspect.startsWith(SWITCH)).map(statement => statement.aspect);

    /**
     * @param {unknown} list
     * @param {string} label
     */
    const switched = (list, label) => {
        if (!Array.isArray(list)) return list;
        const next = withBiasSwitches(list, keyOfName, name => say(`skipped ${label} chat/bias_preset_selected=${q(name)}`));
        const had = new Set(switchesIn(list));
        for (const aspect of switchesIn(next)) if (!had.has(aspect)) say(`switched-on ${label} ${q(nameOf(aspect.slice(SWITCH.length)))}`);
        return next;
    };

    /** @type {[any, [string, unknown][], string][]} */
    const writes = [];
    for (const preset of presetEntities) {
        const list = presets.get(preset.key);
        const label = `preset ${q(nameOf(preset.key))}`;
        const next = switched(list, label);
        if (next === list) continue;
        presets.set(preset.key, /** @type {Statement[]} */ (next));
        writes.push([preset, [['statements', next]], label]);
    }
    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const label = `${TYPE_NAMES.get(type)} ${q(entity.key)}`;
            const list = valueAt(entity, LIST);
            const next = switched(list, label);
            if (next !== list) writes.push([entity, [[LIST, next]], label]);
        }
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const field of await fieldsOf(lib, marks.id)) {
            if (typeof field !== 'string' || !field.startsWith(BOOKMARK_LIST)) continue;
            const list = valueAt(marks, field);
            const next = switched(list, `bookmarks ${q(marks.key)} ${field}`);
            if (next !== list) changes.push([field, next]);
        }
        if (changes.length) writes.push([marks, changes, `bookmarks ${q(marks.key)}`]);
    }

    /** @type {object | null} */
    let clear = null;
    if (user) {
        const label = 'user';
        /** @type {[string, unknown][]} */
        const changes = [];
        const stored = valueAt(user, LIST) ?? [];
        let list = /** @type {Statement[]} */ (switched(stored, label));
        const back = await deletedSelection(lib, user.id, LIST, list, presets);
        if (back) list = /** @type {Statement[]} */ (switched(putBack(list, back), label));
        const fallback = lists.length && !givesBias(list, presets) ? keyOfName(DEFAULT_LIST) : undefined;
        if (fallback !== undefined) {
            say(`switched-on ${label} ${q(nameOf(fallback))}`);
            list = [...list, switchStatement(fallback)];
        }
        const opened = await lastOpened(lib, user.id, list);
        if (opened) {
            if (opened.list !== list) say(`created ${label} world_info/last_opened`);
            if (opened.clear) say(`removed ${label} ${LAST_OPENED_CHOICE}`);
            list = opened.list;
            clear = opened.clear;
        }
        if (list !== stored) changes.push([LIST, list]);
        const orphans = valueAt(user, ORPHANS);
        if (Array.isArray(orphans)) {
            let more = false;
            const next = orphans.map(orphan => {
                const statements = orphan?.says?.settings?.statements;
                const swept = switched(statements, `orphan ${q(orphan?.key)}`);
                if (swept === statements) return orphan;
                more = true;
                return { ...orphan, says: { ...orphan.says, settings: { ...orphan.says.settings, statements: swept } } };
            });
            if (more) changes.push([ORPHANS, next]);
        }
        if (changes.length) writes.push([user, changes, label]);
    }

    /** @type {{ tree: bigint, key: string | null, field: string, list: Statement[], label: string }[]} */
    const chatWrites = [];
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            const label = `chat ${q(owner.key)}`;
            const rootList = JSON.parse((await lib.store.chatQuery('state', { tree })).find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? 'null');
            const rootNext = switched(rootList, label);
            if (rootNext !== rootList) chatWrites.push({ tree, key: null, field: CHAT_STATEMENTS, list: /** @type {Statement[]} */ (rootNext), label });
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = /** @type {bigint | null} */ (queue.shift());
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const field = chatStatementsAt(message);
                    if (!(await lib.store.chatQuery('activeChanges', { message })).some((/** @type {{ key: unknown }} */ c) => c.key === field)) continue;
                    const list = JSON.parse((await lib.store.chatQuery('state', { tree, at: message })).find((/** @type {any} */ e) => e.field === field)?.json ?? 'null');
                    const key = chats.externalId((await chats.stored([message])).get(message));
                    const at = `${label} message=${q(key)}`;
                    const next = switched(list, at);
                    if (next === list) continue;
                    chatWrites.push({ tree, key, field, list: /** @type {Statement[]} */ (next), label: at });
                }
            }
        }
    }

    if (!dry && drafts.length) await writeDrafts(lib, drafts, { actor });
    for (const [entity, changes] of writes) {
        if (dry) continue;
        /** @type {object[]} */
        const records = [];
        const stamped = historyWrites(await lib.stamper(actor, records));
        for (const [field, value] of changes) {
            const was = entity.values.find((/** @type {any} */ v) => v.field === field);
            if (Array.isArray(value) && value.length === 0) records.push(...basedOn(entity, stamped.delete(entity.id, field)));
            else records.push(...basedOn(entity, stamped.json(entity.id, field, JSON.stringify(value), was?.json)));
        }
        await lib.store.commit(records);
    }
    const ids = lists.flatMap(list => list.ids);
    if (ids.length) {
        for (const list of lists.filter(each => each.ids.length)) say(`removed logit_bias_list ${q(list.name)}`);
        if (!dry) {
            /** @type {object[]} */
            const records = [];
            records.push(...deletions(ids, await lib.stamper(actor, records)));
            await lib.store.commit(records);
        }
    }
    if (clear && !dry) await lib.store.commit([clear]);
    for (const { tree, key, field, list, label } of chatWrites) {
        if (dry) continue;
        const done = await chats.mergeMetadata({ tree, at: key, set: list.length ? { [field]: list } : {}, unset: list.length ? [] : [field], actor: { user: handle, session: null } });
        if (!done.ok) throw new Error(`${label}: ${done.reason}`);
    }
}

const handles = (args.user ? [args.user] : fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot) : []).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort();
if (!handles.length) {
    console.error(`error: no ${STORE_DIR}/ under ${q(dataRoot)}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by pid ${holders.join(',')}`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        // Prefix lines with the handle when there are several stores, like grep with several files.
        const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
        await convert(await userStore({ root: path.join(dataRoot, handle) }, handle), handle, say);
    }
} finally {
    await closeUserStores();
}
