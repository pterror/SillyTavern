// One-off: converts each user's stored statement lists, as the previous version of this script left them, to the
// settings as they are now (docs/design/settings.md). Run it once on the data, with the server stopped, then delete it.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: bun scripts/convert-settings-statements.mjs --data-root <data folder> [--user <handle>] [--dry-run]
Converts, in each user folder holding a store/ (or only --user's), every statement list (the user's, each preset's,
each tab's, device's, world's, character's, group's and bookmark's, and each chat's at its root and at its messages)
to the settings as they are now. What each change does is listed in CHANGES below. Running it again changes nothing.
--dry-run prints what would change and writes nothing. Run it with the server stopped.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
const dataRoot = args['data-root'];
const dry = args['dry-run'] === true;
if (!dataRoot) {
    console.error(USAGE);
    process.exit(1);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { CHAT_STATEMENTS, STATEMENT_PREFIX, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { BOOKMARK_FIELD, PLACE_FIELD } = await import('../src/settings-places.js');
const { VALUE, nameIs, resolveField, singleOf } = await import('../src/settings-cascade.js');
const { catalogOf, stopStringsOf } = await import('../src/settings-model/settings-compat.js');
const { processesHolding } = await import('../src/store-processes.js');
const { FOLDED_CC_KEYS, foldedPrompts } = await import('../src/settings-model/merged-prompts.js');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const PAGE = 500;
const STOP_STRINGS = 'custom_stopping_strings';
const SINGLE_LINE = 'context/single_line';

/**
 * A list being converted: `kind` says what holds it; `user` is the user's list as it was read and `presets` each
 * preset's, by key, for a change that resolves what a list doesn't state.
 * @typedef {{ kind: 'user' | 'preset' | 'place' | 'chat', label: string, user: Statement[], presets: Map<string, Statement[]> }} Where
 */

/** @type {Map<string, number>} what each change left out or reshaped, with how many times */
const report = new Map();
const note = (/** @type {string} */ what) => report.set(what, (report.get(what) ?? 0) + 1);

/** The settings removed, by name: their statements are left out. */
const REMOVED = new Set(['trim_spaces', 'collapse_newlines']);

/** Chat completion's copies of texts both modes now read, by their old setting: the setting now and upstream's default. */
const FOLDED = Object.fromEntries(Object.entries(FOLDED_CC_KEYS).map(([key, folded]) => [`chat/${key}`, folded]));
const PROMPTS = 'chat/prompts';
/** What `chat/prompts` held at `main` and `jailbreak` where nothing stated it, by the setting holding each now. */
const SHIPPED_TEXTS = foldedPrompts([{ identifier: 'main', content: "Write {{char}}'s next reply in a fictional chat between {{group}} and {{user}}." }, { identifier: 'jailbreak', content: '' }]).texts;

/**
 * A list with its own statement of a setting replaced by one of the value given, first.
 * @param {Statement[]} list
 * @param {string} name
 * @param {unknown} value
 */
const stating = (list, name, value) => [{ set: nameIs(name), aspect: VALUE, value }, ...list.filter(statement => singleOf(statement) !== name)];

/**
 * Whether a list states chat completion's copies of the texts both modes read, or a prompt list whose `main` or
 * `jailbreak` isn't a marker.
 * @param {Statement[]} list
 */
const touchesFolded = list => list.some(statement => {
    const name = singleOf(statement);
    return name !== undefined && (Object.hasOwn(FOLDED, name) || (name === PROMPTS && Object.keys(foldedPrompts(statement.value).texts).length > 0));
});

/**
 * A preset's list with chat completion's copies of the texts both modes read stated as those settings where they
 * aren't upstream's defaults (and the preset doesn't state the setting already), and its prompt list's `main` and
 * `jailbreak` made markers.
 * @param {Statement[]} list
 * @returns {Statement[]}
 */
function foldedPreset(list) {
    let out = list;
    for (const statement of list) {
        const name = singleOf(statement);
        if (name === undefined) continue;
        if (Object.hasOwn(FOLDED, name)) {
            out = out.filter(s => s !== statement);
            const { setting, shipped } = FOLDED[name];
            if (statement.value !== shipped && typeof statement.value === 'string' && ownValue(list, setting) === undefined) out = [{ set: nameIs(setting), aspect: VALUE, value: statement.value }, ...out];
        } else if (name === PROMPTS) {
            const folded = foldedPrompts(statement.value);
            if (!Object.keys(folded.texts).length) continue;
            out = out.map(s => (s === statement ? { ...s, value: folded.prompts } : s));
            for (const [setting, text] of Object.entries(folded.changed)) if (ownValue(list, setting) === undefined) out = [{ set: nameIs(setting), aspect: VALUE, value: text }, ...out];
        }
    }
    return out;
}

/**
 * The value of one setting a list states for itself alone (no condition), or undefined.
 * @param {Statement[]} list
 * @param {string} name
 */
const ownValue = (list, name) => list.find(statement => singleOf(statement) === name)?.value;

/**
 * The changes, in order: each takes a list and returns it as it is to be, the same array when it changes nothing.
 * @type {((list: Statement[], where: Where) => Statement[])[]}
 */
const CHANGES = [
    // Removed settings.
    (list) => {
        const out = list.filter(statement => !REMOVED.has(/** @type {string} */ (singleOf(statement))));
        if (out.length !== list.length) note('statements of trim_spaces or collapse_newlines left out');
        return out.length === list.length ? list : out;
    },
    // One-line generation is a newline among the custom stop strings: stated wherever the list turned it on (at the
    // user, also through a context template switched on there), and left out of every list.
    (list, where) => {
        const states = list.some(statement => singleOf(statement) === SINGLE_LINE);
        const on = where.kind === 'user'
            ? resolveField([{ level: 'user', statements: where.user }], SINGLE_LINE, catalogOf(key => where.presets.get(key))).value === true
            : where.kind !== 'preset' && ownValue(list, SINGLE_LINE) === true;
        if (!states && !on) return list;
        let out = list.filter(statement => singleOf(statement) !== SINGLE_LINE);
        if (on) {
            const strings = stopStringsOf(ownValue(out, STOP_STRINGS) ?? ownValue(where.user, STOP_STRINGS));
            if (!strings.includes('\n')) {
                const value = JSON.stringify(['\n', ...strings]);
                out = [{ set: nameIs(STOP_STRINGS), aspect: VALUE, value }, ...out.filter(statement => singleOf(statement) !== STOP_STRINGS)];
                note(`${where.kind}: one-line generation stated as a newline stop string`);
            }
        }
        if (where.kind === 'preset' && states) note('context templates: one-line generation left out (stated at the user where switched on)');
        return out;
    },
    // Chat completion's new chat, new example chat and Claude prefill texts, and its main and post-history prompts, are
    // the chat start, example separator, Start Reply With and system prompt settings text completion reads: a preset's
    // become those where they aren't upstream's defaults; the user's place states what the mode the user generates
    // with read before wherever the settings would now resolve otherwise (a preset's chat completion text switched on
    // before a template); where that is chat completion, any other place's own become those, elsewhere they are left
    // out. The prompt lists' `main` and `jailbreak` are markers.
    (list, where) => {
        const touches = touchesFolded(list);
        if (where.kind === 'preset') {
            const out = touches ? foldedPreset(list) : list;
            if (out !== list) note('presets: chat completion texts stated as the settings both modes read');
            return out;
        }
        const before = catalogOf(key => where.presets.get(key));
        const userPlace = [{ level: 'user', statements: where.user }];
        const chat = resolveField(userPlace, 'connection/api', before).value === 'openai';
        // Once no list states them, the user's has been converted.
        if (!touches && (where.kind !== 'user' || ![...where.presets.values()].some(touchesFolded))) return list;
        let out = list;
        if (where.kind === 'user') {
            const old = (/** @type {string} */ name) => resolveField(userPlace, name, before).value;
            const oldTexts = chat ? { ...SHIPPED_TEXTS, ...foldedPrompts(old(PROMPTS)).texts } : {};
            /** @type {Record<string, unknown>} */
            const wanted = chat ? { ...oldTexts } : Object.fromEntries([...Object.keys(SHIPPED_TEXTS), ...Object.values(FOLDED).map(({ setting }) => setting)].map(setting => [setting, old(setting)]));
            for (const [name, { setting, shipped }] of chat ? Object.entries(FOLDED) : []) {
                const value = old(name) ?? shipped;
                if (setting !== 'user_prompt_bias') wanted[setting] = value;
                else if (value !== '' && old('connection/chat/source') === 'claude') {
                    const bias = old(setting);
                    if (typeof bias === 'string' && bias !== '' && bias !== value) note('user: Claude prefill left out, Start Reply With already starting the reply');
                    else wanted[setting] = value;
                }
            }
            out = out.filter(statement => !Object.hasOwn(FOLDED, /** @type {string} */ (singleOf(statement))));
            const prompts = ownValue(out, PROMPTS);
            if (prompts !== undefined) out = stating(out, PROMPTS, foldedPrompts(prompts).prompts);
            const presetsNow = new Map([...where.presets].map(([key, statements]) => [key, foldedPreset(statements)]));
            const after = catalogOf(key => presetsNow.get(key));
            for (const [setting, value] of Object.entries(wanted)) {
                if (JSON.stringify(resolveField([{ level: 'user', statements: out }], setting, after).value) === JSON.stringify(value)) continue;
                out = stating(out, setting, value);
                note(`user: ${setting} stated as ${chat ? 'chat' : 'text'} completion read it`);
            }
            if (Object.keys(oldTexts).length && resolveField([{ level: 'user', statements: out }], 'sysprompt/enabled', after).value !== true) {
                out = stating(out, 'sysprompt/enabled', true);
                note('user: the system prompt switched on, as chat completion sent it');
            }
            return JSON.stringify(out) === JSON.stringify(list) ? list : out;
        }
        for (const statement of list) {
            const name = singleOf(statement);
            if (name === undefined) continue;
            if (Object.hasOwn(FOLDED, name)) {
                out = out.filter(s => s !== statement);
                if (chat && typeof statement.value === 'string') out = stating(out, FOLDED[name].setting, statement.value);
                note(`${where.kind}: ${name} ${chat ? 'stated as the setting both modes read' : 'left out'}`);
            } else if (name === PROMPTS) {
                const folded = foldedPrompts(statement.value);
                if (!Object.keys(folded.texts).length) continue;
                out = stating(out, PROMPTS, folded.prompts);
                if (chat) for (const [setting, text] of Object.entries(folded.texts)) out = stating(out, setting, text);
                note(`${where.kind}: chat completion's main and post-history prompts ${chat ? 'stated as the system prompt' : 'made markers'}`);
            }
        }
        return out;
    },
];

/**
 * @param {Statement[]} list
 * @param {Where} where
 * @returns {Statement[] | null} the list as it is to be, or null when nothing changes
 */
function converted(list, where) {
    const out = CHANGES.reduce((now, change) => change(now, where), list);
    return out === list ? null : out;
}

/** @param {{ field: number | string, text?: string, json?: string }} v */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));

/** @param {any} entity @param {string} field */
const listAt = (entity, field) => {
    const v = entity.values.find((/** @type {{ field: unknown }} */ value) => value.field === field);
    const list = v === undefined ? undefined : valueOf(v);
    return Array.isArray(list) ? /** @type {Statement[]} */ (list) : undefined;
};

/**
 * The entities of a type, page by page.
 * @param {any} lib
 * @param {number} type
 */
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

/**
 * Commits one entity's lists: each field set, or deleted when empty.
 * @param {any} lib
 * @param {any} entity
 * @param {[string, Statement[]][]} changes
 * @param {string} label
 */
async function write(lib, entity, changes, label) {
    if (!changes.length) return;
    console.log(`  ${label}: ${changes.map(([field, list]) => `${field} (${list.length} statements)`).join(', ')}`);
    if (dry) return;
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper(null, records));
    for (const [field, list] of changes) {
        const was = entity.values.find((/** @type {{ field: unknown }} */ v) => v.field === field);
        if (!list.length) records.push(...basedOn(entity, writes.delete(entity.id, field)));
        else records.push(...basedOn(entity, writes.json(entity.id, field, JSON.stringify(list), was?.json)));
    }
    await lib.store.commit(records);
}

/**
 * @param {any} store the user's store: `lib` and `chats`
 * @param {string} handle
 */
async function convertStore(store, handle) {
    const { lib, chats } = store;
    const userEntity = await lib.entity(TYPE.user, handle);
    const user = (userEntity && listAt(userEntity, SETTINGS_FIELD)) ?? [];
    /** @type {any[]} */
    const presetEntities = [];
    for await (const preset of entitiesOf(lib, TYPE.preset)) presetEntities.push(preset);
    const presets = new Map(presetEntities.map(preset => [preset.key, listAt(preset, PRESET_STATEMENTS) ?? []]));
    const where = (/** @type {Where['kind']} */ kind, /** @type {string} */ label) => ({ kind, label, user, presets });

    // The user's list first, while every preset is as it was read: one change resolves through them.
    if (userEntity) {
        const now = converted(user, where('user', `user ${handle}`));
        if (now) await write(lib, userEntity, [[SETTINGS_FIELD, now]], `user ${handle}`);
    }
    for (const preset of presetEntities) {
        const now = converted(/** @type {Statement[]} */ (presets.get(preset.key)), where('preset', `preset ${preset.key}`));
        if (now) await write(lib, preset, [[PRESET_STATEMENTS, now]], `preset ${preset.key}`);
    }
    for (const [type, kind] of /** @type {const} */ ([[TYPE.tabView, 'tab'], [TYPE.device, 'device'], [TYPE.book, 'world'], [TYPE.character, 'character'], [TYPE.group, 'group']])) {
        for await (const entity of entitiesOf(lib, type)) {
            const list = listAt(entity, PLACE_FIELD);
            const now = list && converted(list, where('place', `${kind} ${entity.key}`));
            if (now) await write(lib, entity, [[PLACE_FIELD, now]], `${kind} ${entity.key}`);
        }
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, Statement[]][]} */
        const changes = [];
        for (const v of marks.values) {
            if (typeof v.field !== 'string' || !v.field.startsWith(BOOKMARK_FIELD)) continue;
            const list = listAt(marks, v.field);
            const now = list && converted(list, where('place', `bookmark ${v.field}`));
            if (now) changes.push([v.field, now]);
        }
        await write(lib, marks, changes, `bookmarks of tree ${marks.key}`);
    }
    const actor = { user: handle, session: null };
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            /** @type {{ key: string | null, field: string, list: Statement[] }[]} */
            const found = [];
            const label = `chat of ${owner.key}`;
            const state = (/** @type {bigint | undefined} */ at) => lib.store.chatQuery('state', at === undefined ? { tree } : { tree, at });
            const rootList = (await state(undefined)).find((/** @type {{ field: string }} */ e) => e.field === CHAT_STATEMENTS);
            const root = rootList && converted(JSON.parse(rootList.json), where('chat', label));
            if (root) found.push({ key: null, field: CHAT_STATEMENTS, list: root });
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = queue.shift() ?? null;
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const field = chatStatementsAt(message);
                    const changes = await lib.store.chatQuery('activeChanges', { message });
                    if (!changes.some((/** @type {{ key: unknown }} */ c) => c.key === field)) continue;
                    const own = (await state(message)).find((/** @type {{ field: string }} */ e) => e.field === field);
                    const now = own && converted(JSON.parse(own.json), where('chat', label));
                    if (now) found.push({ key: chats.externalId((await chats.stored([message])).get(message)), field, list: now });
                }
            }
            for (const { key, field, list } of found) {
                console.log(`  ${label}${key === null ? ', at its root' : `, at message ${key}`}: ${list.length} statements at ${field}`);
                if (dry) continue;
                const done = await chats.mergeMetadata({ tree, at: key, set: list.length ? { [field]: list } : {}, unset: list.length ? [] : [field], actor });
                if (!done.ok) throw new Error(`the ${label} wasn't converted: ${done.reason}`);
            }
        }
    }
}

setStoreEngine(() => loadEngine().binding);
const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name))
    .filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)))
    .sort();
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
        await convertStore(await userStore({ root: path.join(dataRoot, handle) }, handle), handle);
    }
    for (const [what, times] of report) console.log(`${what}: ${times}`);
} finally {
    await closeUserStores();
}
