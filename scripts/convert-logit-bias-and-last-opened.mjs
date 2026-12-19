#!/usr/bin/env node
// For a store in the statement-list format from before 337ba42b0 and a353618c0: makes each logit bias list a preset
// stating `chat/logit_bias`, switched on wherever a level chose the list, and the world the lorebook editor last opened
// the user's `world_info/last_opened` (logit-bias-presets.mjs). Run it with the server stopped; --dry-run prints what
// it would change.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-logit-bias-and-last-opened.mjs --data-root <data folder> [--user <handle>] [--dry-run]
For each user folder holding a store/ (or only --user's): each logit bias list becomes a preset stating its entries as
chat/logit_bias (named as the list, or "<name> (Logit Bias)" where a preset has its name), and the list is deleted.
Each choice of a list (chat/bias_preset_selected) at the user, a tab, device, world, character, group, bookmark, chat or
inside a preset becomes, where it is, the switch of that list's preset; a choice naming no list is left out. Where the
user's level gives no logit bias, the preset of "Default (none)" is switched on there, upstream's choice where none was
made. The world the lorebook editor last opened becomes the user's world_info/last_opened, unless the user states one,
and its former record is cleared. Where a save of the page's settings since 337ba42b0 deleted the lists or the user's
choice, they are read from the store's history. A store in the format before statement lists is left to
convert-settings-statements.mjs, which does this too. Running it again changes nothing. Stop the server first.`;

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
/** The converter's session: this script writes as it, as the converter would have written this. */
const CONVERTER_SESSION = 'convert-settings-statements';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));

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
 */
async function convert(store, handle) {
    const { lib, chats } = store;
    const user = await lib.entity(TYPE.user, handle);
    // A store converted before 26b859b34 keeps its b: choices until restore-theme-choices.mjs takes them: only o: marks
    // the format before statement lists.
    if (user?.values.some((/** @type {any} */ v) => typeof v.field === 'string' && v.field.startsWith('o:'))) {
        console.log('  in the format before statement lists: convert-settings-statements.mjs converts it, this too');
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
    for (const draft of drafts) console.log(`  preset "${draft.values.name}" made from the logit bias list "${lists.find(list => keys.get(list.name) === draft.key)?.name ?? draft.values.name}"${lists.find(list => keys.get(list.name) === draft.key)?.recovered ? ', recovered from history' : ''}`);
    const nameOf = (/** @type {string} */ key) => String(drafts.find(draft => draft.key === key)?.values.name ?? [...names].find(([, k]) => k === key)?.[0] ?? key);

    /**
     * @param {unknown} list
     * @param {string} label
     */
    const switched = (list, label) => (Array.isArray(list) ? withBiasSwitches(list, keyOfName, name => console.log(`  ${label}: a choice of the logit bias list ${JSON.stringify(name)}, which is no list, left out`)) : list);

    /** @type {[any, [string, unknown][], string][]} each entity's changes */
    const writes = [];
    for (const preset of presetEntities) {
        const list = presets.get(preset.key);
        const next = switched(list, `preset ${preset.key}`);
        if (next === list) continue;
        presets.set(preset.key, /** @type {Statement[]} */ (next));
        writes.push([preset, [['statements', next]], `preset ${preset.key}`]);
    }
    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const label = `${TYPE_NAMES.get(type)} ${entity.key}`;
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
            const next = switched(list, `bookmark ${field}`);
            if (next !== list) changes.push([field, next]);
        }
        if (changes.length) writes.push([marks, changes, `bookmarks of tree ${marks.key}`]);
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
        if (back) {
            console.log(`  ${label}: its choice of the logit bias list ${JSON.stringify(back.statement.value)}, recovered from history`);
            list = /** @type {Statement[]} */ (switched(putBack(list, back), label));
        }
        const fallback = lists.length && !givesBias(list, presets) ? keyOfName(DEFAULT_LIST) : undefined;
        if (fallback !== undefined) {
            console.log(`  ${label}: preset "${nameOf(fallback)}" switched on, the logit bias list "${DEFAULT_LIST}" upstream used where none was chosen`);
            list = [...list, switchStatement(fallback)];
        }
        const opened = await lastOpened(lib, user.id, list);
        if (opened) {
            if (opened.list !== list) console.log(`  ${label}: world_info/last_opened stated, the world the lorebook editor last opened`);
            if (opened.clear) console.log(`  ${label}: the former record of the world the lorebook editor last opened cleared`);
            list = opened.list;
            clear = opened.clear;
        }
        if (list !== stored) changes.push([LIST, list]);
        const orphans = valueAt(user, ORPHANS);
        if (Array.isArray(orphans)) {
            let more = false;
            const next = orphans.map(orphan => {
                const statements = orphan?.says?.settings?.statements;
                const swept = switched(statements, `settings kept for ${orphan?.key}, not in the library`);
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
            const label = `chat of ${owner.key}`;
            const rootList = JSON.parse((await lib.store.chatQuery('state', { tree })).find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? 'null');
            const rootNext = switched(rootList, label);
            if (rootNext !== rootList) chatWrites.push({ tree, key: null, field: CHAT_STATEMENTS, list: /** @type {Statement[]} */ (rootNext), label: `${label}, at its root` });
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = /** @type {bigint | null} */ (queue.shift());
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const field = chatStatementsAt(message);
                    if (!(await lib.store.chatQuery('activeChanges', { message })).some((/** @type {{ key: unknown }} */ c) => c.key === field)) continue;
                    const list = JSON.parse((await lib.store.chatQuery('state', { tree, at: message })).find((/** @type {any} */ e) => e.field === field)?.json ?? 'null');
                    const next = switched(list, label);
                    if (next === list) continue;
                    const key = chats.externalId((await chats.stored([message])).get(message));
                    chatWrites.push({ tree, key, field, list: /** @type {Statement[]} */ (next), label: `${label}, at message ${key}` });
                }
            }
        }
    }

    if (!dry && drafts.length) await writeDrafts(lib, drafts, { actor });
    for (const [entity, changes, label] of writes) {
        for (const [field] of changes) console.log(`  ${label}: ${field === ORPHANS ? 'the settings kept for characters not in the library' : 'its settings'} written, choices of logit bias lists in it now switches of their presets`);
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
        for (const list of lists.filter(each => each.ids.length)) console.log(`  the logit bias list "${list.name}" kept before presets deleted: a preset holds it now`);
        if (!dry) {
            /** @type {object[]} */
            const records = [];
            records.push(...deletions(ids, await lib.stamper(actor, records)));
            await lib.store.commit(records);
        }
    }
    if (clear && !dry) await lib.store.commit([clear]);
    for (const { tree, key, field, list, label } of chatWrites) {
        console.log(`  ${label}: its settings written, choices of logit bias lists in it now switches of their presets`);
        if (dry) continue;
        const done = await chats.mergeMetadata({ tree, at: key, set: list.length ? { [field]: list } : {}, unset: list.length ? [] : [field], actor: { user: handle, session: null } });
        if (!done.ok) throw new Error(`the ${label} wasn't converted: ${done.reason}`);
    }
}

const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot)).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort();
if (!handles.length) {
    console.error(`No user folder under ${dataRoot} holds a ${STORE_DIR}/ folder.`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`The stores are open in another process (${holders.join(', ')}); stop the server first.`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        console.log(`${handle}${dry ? ' (dry run)' : ''}`);
        await convert(await userStore({ root: path.join(dataRoot, handle) }, handle), handle);
    }
} finally {
    await closeUserStores();
}
