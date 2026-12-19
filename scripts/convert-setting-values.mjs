#!/usr/bin/env node
// One-off: converts the setting values a store in the statement-list format holds in upstream's forms to the app's own
// (setting-values.mjs). Run it with the server stopped, after convert-logit-bias-and-last-opened.mjs and
// restore-theme-choices.mjs; --dry-run prints what it would change.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-setting-values.mjs --data-root <data folder> [--user <handle>] [--dry-run]
For each user folder holding a store/ (or only --user's): each statement of a setting's value held in upstream's form
becomes the app's, at the user, each tab, device, world, character, group, bookmark, preset and chat, and in the
characters' and groups' settings kept for those not in the library. The tokenizer's numeric id is its name, upstream's
numeric codes of names behavior, the world info character strategy, the story string's position and role, the avatar
style, the chat style, send on Enter and tag import choices are names, the toast position is its name without toastr's class, the
connection types makersuite and ooba are google_ai_studio and text_generation_webui, a prompt order is the global order
alone, a prompt's injection position is relative or absolute, the built-in prompts' identifiers in prompt lists, prompt
orders and context template conditions are the app's (charDescription is char_description, main is system_prompt), and
the world info format template's {0} is the macro {{worldInfo}}. A store in the format before statement lists is left
to convert-settings-statements.mjs, which does this too. Running it again changes nothing. Stop the server first.`;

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

/** A name or key as printed: quoted, as JSON. */
const q = JSON.stringify;

/**
 * @param {any} store
 * @param {string} handle
 * @param {(line: string) => void} say prints a change
 */
async function convert(store, handle, say) {
    /**
     * The list with its values converted, each setting changed printed.
     * @param {unknown} list
     * @param {string} label
     */
    const converted = (list, label) => withValuesNow(list, name => say(`converted ${label} ${name}`));
    const { lib, chats } = store;
    const user = await lib.entity(TYPE.user, handle);
    // A store converted before 26b859b34 keeps its b: choices until restore-theme-choices.mjs takes them: only o: marks
    // the format before statement lists.
    if (user?.values.some((/** @type {any} */ v) => typeof v.field === 'string' && v.field.startsWith('o:'))) {
        console.error(`skipped store ${q(handle)} unconverted`);
        return;
    }
    const actor = { user: handle, session: CONVERTER_SESSION };

    /** @type {[any, [string, unknown][]][]} each entity's changes */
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

    if (dry) return;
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
        // As grep prints file names: each line led by its store's handle, where there are several.
        const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
        await convert(await userStore({ root: path.join(dataRoot, handle) }, handle), handle, say);
    }
} finally {
    await closeUserStores();
}
