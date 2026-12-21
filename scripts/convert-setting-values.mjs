#!/usr/bin/env node
// One-off: converts upstream-form setting values in statement-list stores to app forms (setting-values.mjs).
// Run with the server stopped, after convert-logit-bias-and-last-opened.mjs and restore-theme-choices.mjs.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-setting-values.mjs --data-root <data folder> [--user <handle>] [--dry-run]
In each user folder with a store/ (or only --user), converts upstream-form values in statement lists at the user,
tabs, devices, worlds, characters, groups, bookmarks, presets, chats and orphan settings:
- tokenizer numeric id -> name
- numeric codes -> names: names behavior, world info character strategy, story string position and role, avatar
  style, chat style, send on Enter, tag import
- toast position: toastr class prefix removed
- connection type makersuite -> google_ai_studio, ooba -> text_generation_webui
- prompt order -> global order only; injection position -> relative/absolute
- built-in prompt identifiers in prompt lists, prompt orders and context template conditions -> app ids
  (charDescription -> char_description, main -> system_prompt)
- world info format {0} -> {{worldInfo}}
- background/tile_size and persona/tile_size -> theme/thumbnail_size, unless the same list states that already (the
  first of them stated wins)
Pre-statement-list stores are skipped (convert-settings-statements.mjs does this too). Idempotent. Prints each
converted setting, then per store the counts or "nothing to convert".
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
const { processesHolding } = await import('../src/store-processes.js');
const { withValuesNow } = await import('./setting-values.mjs');
setStoreEngine(() => loadEngine().binding);

const PAGE = 500;
const LIST = 'stmt:settings';
const BOOKMARK_LIST = 'stmt:settings:';
const ORPHANS = 's:orphans';
/** Writes as convert-settings-statements, which would have made these changes. */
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

const q = JSON.stringify;

/**
 * @param {any} store
 * @param {string} handle
 * @param {(line: string) => void} say prints a change
 * @returns {Promise<{ values: number, lists: number } | null>} what it converted (with `dry`, would convert); null:
 *   the store was skipped
 */
async function convert(store, handle, say) {
    let values = 0;
    /**
     * @param {unknown} list
     * @param {string} label
     */
    const converted = (list, label) => withValuesNow(list, name => {
        values++;
        say(`${dry ? 'would convert' : 'converted'} ${label} ${name}`);
    });
    const { lib, chats } = store;
    const user = await lib.entity(TYPE.user, handle);
    // Only o: marks the pre-statement-list format; stores converted before 26b859b34 still have b: fields until
    // restore-theme-choices.mjs removes them.
    if (user?.values.some((/** @type {any} */ v) => typeof v.field === 'string' && v.field.startsWith('o:'))) {
        console.error(`skipped store ${q(handle)} unconverted`);
        return null;
    }
    const actor = { user: handle, session: CONVERTER_SESSION };

    /** @type {[any, [string, unknown][]][]} */
    const writes = [];
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        const list = valueAt(preset, 'statements');
        const next = converted(list, `preset ${q(String(valueAt(preset, 'name') ?? preset.key))}`);
        if (next !== list) writes.push([preset, [['statements', next]]]);
    }
    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const list = valueAt(entity, LIST);
            const next = converted(list, `${TYPE_NAMES.get(type)} ${q(entity.key)}`);
            if (next !== list) writes.push([entity, [[LIST, next]]]);
        }
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const field of await fieldsOf(lib, marks.id)) {
            if (typeof field !== 'string' || !field.startsWith(BOOKMARK_LIST)) continue;
            const list = valueAt(marks, field);
            const next = converted(list, `bookmarks ${q(marks.key)} ${field}`);
            if (next !== list) changes.push([field, next]);
        }
        if (changes.length) writes.push([marks, changes]);
    }
    if (user) {
        /** @type {[string, unknown][]} */
        const changes = [];
        const list = valueAt(user, LIST);
        const next = converted(list, 'user');
        if (next !== list) changes.push([LIST, next]);
        const orphans = valueAt(user, ORPHANS);
        if (Array.isArray(orphans)) {
            let more = false;
            const now = orphans.map(orphan => {
                const statements = orphan?.says?.settings?.statements;
                const swept = converted(statements, `orphan ${q(orphan?.key)}`);
                if (swept === statements) return orphan;
                more = true;
                return { ...orphan, says: { ...orphan.says, settings: { ...orphan.says.settings, statements: swept } } };
            });
            if (more) changes.push([ORPHANS, now]);
        }
        if (changes.length) writes.push([user, changes]);
    }

    /** @type {{ tree: bigint, key: string | null, field: string, list: unknown[], label: string }[]} */
    const chatWrites = [];
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            const label = `chat ${q(owner.key)}`;
            const rootList = JSON.parse((await lib.store.chatQuery('state', { tree })).find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? 'null');
            const rootNext = converted(rootList, label);
            if (rootNext !== rootList) chatWrites.push({ tree, key: null, field: CHAT_STATEMENTS, list: /** @type {unknown[]} */ (rootNext), label });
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
                    const next = converted(list, at);
                    if (next !== list) chatWrites.push({ tree, key, field, list: /** @type {unknown[]} */ (next), label: at });
                }
            }
        }
    }

    const counts = { values, lists: writes.reduce((n, [, changes]) => n + changes.length, 0) + chatWrites.length };
    if (dry) return counts;
    for (const [entity, changes] of writes) {
        /** @type {object[]} */
        const records = [];
        const stamped = historyWrites(await lib.stamper(actor, records));
        for (const [field, value] of changes) {
            const was = entity.values.find((/** @type {any} */ v) => v.field === field);
            records.push(...basedOn(entity, stamped.json(entity.id, field, JSON.stringify(value), was?.json)));
        }
        await lib.store.commit(records);
    }
    for (const { tree, key, field, list, label } of chatWrites) {
        const done = await chats.mergeMetadata({ tree, at: key, set: { [field]: list }, unset: [], actor: { user: handle, session: null } });
        if (!done.ok) throw new Error(`${label}: ${done.reason}`);
    }
    return counts;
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
        const counts = await convert(await userStore({ root: path.join(dataRoot, handle) }, handle), handle, say);
        if (counts === null) continue;
        if (counts.values === 0) say('nothing to convert');
        else say(`${dry ? 'would convert' : 'converted'} ${counts.values} setting value(s) in ${counts.lists} statement list(s)`);
    }
} finally {
    await closeUserStores();
}
