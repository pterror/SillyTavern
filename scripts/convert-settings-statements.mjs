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
const { holdsSection, presetsFromFiles, switchStatement } = await import('../src/settings-model/presets.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { schemaOf } = await import('../public/scripts/setting-schemas.js');
const { SETTINGS } = await import('../packages/areas/settings/settings-data.js');
const { PLAIN_TEMPLATE } = await import('../src/settings-model/settings-compat.js');
const { DERIVED_SEQUENCES } = await import('../src/instruct-template-format.js');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const PAGE = 500;
const STOP_STRINGS = 'custom_stopping_strings';
const SINGLE_LINE = 'context/single_line';

/**
 * A list being converted: `kind` says what holds it; `user` is the user's list as it was read and `presets` each
 * preset's, by key, for a change that resolves what a list doesn't state; `plain` the Plain template's preset, and
 * whether the store had it before (its instruct mode converted); `instructOn` whether a chat's list above turned
 * instruct mode on or off, when one did.
 * @typedef {{ kind: 'user' | 'preset' | 'place' | 'chat', label: string, user: Statement[], presets: Map<string, Statement[]>, plain: { key: string, statements: Statement[], had: boolean }, instructOn?: boolean }} Where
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

const ENABLED = 'instruct/enabled';
const SWITCH = 'on:preset:';
const ALWAYS_NAME = 'context/always_force_name2';
const INSTRUCT_FIELDS = Object.keys(SETTINGS).filter(name => name.startsWith('instruct/'));
const SAME = 'instruct/system_same_as_user';
const SYSTEM = ['instruct/system_sequence', 'instruct/system_suffix'];
/** The sequences that stood in for another: '' was the other one, null nothing; now not stated is the other one. */
const STANDING_IN = Object.fromEntries(Object.entries(DERIVED_SEQUENCES).filter(([key]) => !key.startsWith('system_')).map(([key, from]) => [`instruct/${key}`, `instruct/${from}`]));
/**
 * The instruct settings' defaults before they were the Plain template's and before a sequence standing in for another
 * was that one unless stated; `skip_examples` had none, read as false.
 */
const OLD_DEFAULTS = Object.freeze({
    [ENABLED]: false, [SAME]: false, 'instruct/wrap': true, 'instruct/input_sequence': '### Instruction:', 'instruct/output_sequence': '### Response:',
    'instruct/input_suffix': '', 'instruct/output_suffix': '', 'instruct/system_sequence': '', 'instruct/system_suffix': '', 'instruct/names_behavior': 'force',
    'instruct/skip_examples': false, ...Object.fromEntries(Object.keys(STANDING_IN).map(name => [name, ''])),
});

/**
 * A list's instruct statements read as the derived sequences are: the system's not stated where it was the user's, a
 * standing-in sequence of '' not stated, one of null stated empty.
 * @param {Statement[]} list
 * @returns {Statement[]}
 */
function derivedSequences(list) {
    const same = ownValue(list, SAME) === true;
    const out = list
        .filter(statement => singleOf(statement) !== SAME && !(same && SYSTEM.includes(/** @type {string} */ (singleOf(statement)))))
        .filter(statement => !(Object.hasOwn(STANDING_IN, /** @type {string} */ (singleOf(statement))) && statement.value === ''))
        .map(statement => (Object.hasOwn(STANDING_IN, /** @type {string} */ (singleOf(statement))) && statement.value === null ? { ...statement, value: '' } : statement));
    return out.length === list.length && out.every((statement, i) => statement === list[i]) ? list : out;
}
/** @param {Map<string, Statement[]>} presets */
const oldCatalog = presets => ({
    schemaOf: (/** @type {string} */ name) => (Object.hasOwn(OLD_DEFAULTS, name) ? { ...schemaOf(name), default: OLD_DEFAULTS[name], defaultFrom: undefined } : schemaOf(name)),
    preset: (/** @type {string} */ key) => presets.get(key),
});
/** @param {Statement[]} list */
const singlesIn = list => Object.fromEntries(list.map(statement => [singleOf(statement), true]).filter(([name]) => name !== undefined));
/** Whether a preset is an instruct template: it holds instruct settings and nothing else. */
const isTemplate = (/** @type {Statement[]} */ list) => {
    const names = Object.keys(singlesIn(list));
    return names.length > 0 && names.every(name => name.startsWith('instruct/'));
};
/**
 * The instruct template's values the user's place generated with: with instruct mode off, the Plain template's.
 * @param {Where} where
 * @param {boolean} [on] read as on whatever the user's place states
 */
function oldInstruct(where, on) {
    const userPlace = [{ level: 'user', statements: where.user }];
    const catalog = oldCatalog(where.presets);
    if (!(on ?? resolveField(userPlace, ENABLED, catalog).value === true)) return plainValues(where);
    /** @type {Record<string, any>} */
    const values = Object.fromEntries(INSTRUCT_FIELDS.map(name => [name, resolveField(userPlace, name, catalog).value]));
    if (resolveField(userPlace, SAME, catalog).value === true) for (const name of SYSTEM) values[name] = values[name.replace('system_', 'input_')];
    for (const [name, from] of Object.entries(STANDING_IN)) values[name] = values[name] === null ? '' : values[name] || values[from];
    return values;
}
/**
 * The Plain template's values, each derived sequence resolved.
 * @param {Where} where
 */
const plainValues = where => {
    const userPlace = [{ level: 'user', statements: [switchStatement(where.plain.key)] }];
    const catalog = catalogOf(key => (key === where.plain.key ? where.plain.statements : undefined));
    return Object.fromEntries(INSTRUCT_FIELDS.map(name => [name, resolveField(userPlace, name, catalog).value]));
};
/**
 * A preset as the instruct change leaves it: instruct mode off is the Plain template switched on, on states nothing;
 * a template states the old defaults it relied on where they changed.
 * @param {Statement[]} list
 * @param {Where} where
 */
function instructPreset(list, where) {
    let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
    if (ownValue(list, ENABLED) === false) out = [switchStatement(where.plain.key), ...out];
    if (isTemplate(list)) {
        const same = ownValue(list, SAME) === true;
        for (const [name, value] of Object.entries(OLD_DEFAULTS)) {
            if (name === ENABLED || name === SAME || Object.hasOwn(STANDING_IN, name) || (same && SYSTEM.includes(name))) continue;
            if (ownValue(out, name) !== undefined || JSON.stringify(schemaOf(name)?.default) === JSON.stringify(value)) continue;
            out = [...out, { set: nameIs(name), aspect: VALUE, value }];
        }
    }
    return out.length === list.length && out.every((statement, i) => statement === list[i]) ? list : out;
}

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
    // One-line generation is a newline among the custom stop strings: stated wherever the list turned it on, also
    // through a context template it switched on, and left out of every list.
    (list, where) => {
        const states = list.some(statement => singleOf(statement) === SINGLE_LINE);
        const switchedOn = list.some(statement => statement.set === true && statement.value === true && statement.aspect.startsWith(SWITCH)
            && ownValue(where.presets.get(statement.aspect.slice(SWITCH.length)) ?? [], SINGLE_LINE) === true);
        const on = where.kind === 'user'
            ? resolveField([{ level: 'user', statements: where.user }], SINGLE_LINE, catalogOf(key => where.presets.get(key))).value === true
            : where.kind !== 'preset' && (ownValue(list, SINGLE_LINE) ?? switchedOn) === true;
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
    // Always add the character's name is gone: the template always starts the reply's line with the name.
    (list) => {
        const out = list.filter(statement => singleOf(statement) !== ALWAYS_NAME);
        if (out.length !== list.length) note('statements of context/always_force_name2 left out');
        return out.length === list.length ? list : out;
    },
    // Instruct mode is gone, its defaults the Plain template's: with it off, upstream's `Name: text` lines. Where it
    // was off, a preset (a connection profile's) switches the Plain template on and the user's place does in place of
    // its instruct template, its own instruct values (which were in no use) left out, and a place's own are left out or
    // replaced by the Plain template's where it turned it off; where it was on, the place states the values it read
    // where they would resolve otherwise (the defaults changed). A template states the old defaults it relied on.
    (list, where) => {
        if (where.plain.had) return list;
        if (where.kind === 'preset') {
            const out = instructPreset(list, where);
            if (out !== list) note('presets: instruct mode read as the Plain template, or the old defaults stated');
            return out;
        }
        const instructOwn = (/** @type {Statement} */ statement) => INSTRUCT_FIELDS.includes(/** @type {string} */ (singleOf(statement)));
        if (where.kind === 'user') {
            const userOn = resolveField([{ level: 'user', statements: where.user }], ENABLED, oldCatalog(where.presets)).value === true;
            const wanted = oldInstruct(where);
            let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
            if (!userOn) {
                // The Plain template is switched on where the first template was.
                const switchesTemplate = (/** @type {Statement} */ statement) => statement.set === true && statement.value === true && statement.aspect.startsWith(SWITCH)
                    && isTemplate(where.presets.get(statement.aspect.slice(SWITCH.length)) ?? []);
                const at = out.filter(statement => !instructOwn(statement)).findIndex(switchesTemplate);
                out = out.filter(statement => !instructOwn(statement) && !switchesTemplate(statement));
                out.splice(Math.max(at, 0), 0, switchStatement(where.plain.key));
                note('user: instruct mode off read as the Plain template');
            }
            const presetsNow = new Map([...where.presets].map(([key, statements]) => [key, instructPreset(statements, where)]));
            presetsNow.set(where.plain.key, where.plain.statements);
            const after = catalogOf(key => presetsNow.get(key));
            for (const name of INSTRUCT_FIELDS) {
                if (wanted[name] === undefined) continue;
                if (JSON.stringify(resolveField([{ level: 'user', statements: out }], name, after).value) === JSON.stringify(wanted[name])) continue;
                out = stating(out, name, wanted[name]);
                note(`user: ${name} stated as instruct mode ${userOn ? 'on' : 'off'} read it`);
            }
            return JSON.stringify(out) === JSON.stringify(list) ? list : out;
        }
        const own = ownValue(list, ENABLED);
        const on = where.instructOn ?? resolveField([{ level: 'user', statements: where.user }], ENABLED, oldCatalog(where.presets)).value === true;
        if (own === undefined && on) {
            // Where the list made the system's sequences the user's, it states the user's, as a list above may state them.
            let out = derivedSequences(list);
            if (ownValue(list, SAME) === true) {
                const read = oldInstruct(where, true);
                for (const name of SYSTEM) out = [...out, { set: nameIs(name), aspect: VALUE, value: ownValue(list, name.replace('system_', 'input_')) ?? read[name.replace('system_', 'input_')] }];
            }
            if (out !== list) note(`${where.kind}: instruct sequences standing in for others read as derived`);
            return out;
        }
        if (own === undefined && !list.some(statement => instructOwn(statement) || singleOf(statement) === SAME)) return list;
        let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
        if (own === true) {
            const read = oldInstruct(where, true);
            for (const name of INSTRUCT_FIELDS) if (ownValue(out, name) === undefined && read[name] !== undefined) out = [...out, { set: nameIs(name), aspect: VALUE, value: read[name] }];
            note(`${where.kind}: instruct mode on stated as the template's values it read`);
        } else {
            out = out.filter(statement => !instructOwn(statement));
            if (own === false) out = [...out, ...Object.entries(plainValues(where)).filter(([, value]) => value !== undefined).map(([name, value]) => ({ set: nameIs(name), aspect: VALUE, value }))];
            note(`${where.kind}: ${own === false ? 'instruct mode off stated as the Plain template' : 'instruct values in no use (instruct mode off) left out'}`);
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

/** @param {any} entity */
const nameOf = entity => {
    const v = entity.values.find((/** @type {{ field: unknown }} */ value) => value.field === 'name');
    return v === undefined ? undefined : valueOf(v);
};

/**
 * The store's Plain template preset: made from the shipped file when the store has none (its instruct mode is
 * converted when it has).
 * @param {any} lib
 * @param {string} handle
 * @param {any[]} entities the store's presets
 * @param {Map<string, Statement[]>} presets their lists, by key
 * @returns {Promise<Where['plain']>}
 */
async function plainPreset(lib, handle, entities, presets) {
    const had = entities.find(entity => [PLAIN_TEMPLATE, `${PLAIN_TEMPLATE} (Instruct)`].includes(nameOf(entity)) && holdsSection('template.instruct', singlesIn(presets.get(entity.key) ?? [])));
    if (had) return { key: had.key, statements: presets.get(had.key) ?? [], had: true };
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'default', 'content', 'presets', 'instruct', `${PLAIN_TEMPLATE}.json`), 'utf8'));
    const made = presetsFromFiles(section => (section === 'template.instruct' ? [{ name: PLAIN_TEMPLATE, file }] : []), hint => keyOf(handle, hint), new Set(entities.map(nameOf)));
    const [draft] = made.drafts;
    console.log(`  preset ${draft.key}: the Plain template, made`);
    if (!dry) await writeDrafts(lib, made.drafts);
    return { key: draft.key, statements: draft.values[PRESET_STATEMENTS], had: false };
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
    const plain = await plainPreset(lib, handle, presetEntities, presets);
    const where = (/** @type {Where['kind']} */ kind, /** @type {string} */ label, /** @type {boolean | undefined} */ instructOn = undefined) => ({ kind, label, user, presets, plain, instructOn });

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
            const rootStatements = rootList ? JSON.parse(rootList.json) : undefined;
            const root = rootStatements && converted(rootStatements, where('chat', label));
            if (root) found.push({ key: null, field: CHAT_STATEMENTS, list: root });
            // Each message with whether a list above it turned instruct mode on or off.
            /** @type {[bigint | null, boolean | undefined][]} */
            const queue = [[null, rootStatements && ownValue(rootStatements, ENABLED)]];
            while (queue.length) {
                const [parent, instructOn] = queue.shift() ?? [null, undefined];
                for (const message of await chats.children(tree, parent)) {
                    const field = chatStatementsAt(message);
                    const changes = await lib.store.chatQuery('activeChanges', { message });
                    if (!changes.some((/** @type {{ key: unknown }} */ c) => c.key === field)) {
                        queue.push([message, instructOn]);
                        continue;
                    }
                    const ownState = (await state(message)).find((/** @type {{ field: string }} */ e) => e.field === field);
                    const ownList = ownState ? JSON.parse(ownState.json) : undefined;
                    queue.push([message, (ownList && ownValue(ownList, ENABLED)) ?? instructOn]);
                    const now = ownList && converted(ownList, where('chat', label, instructOn));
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
