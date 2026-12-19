#!/usr/bin/env node
// For a store convert-settings-statements.mjs converted: makes a preset of every theme, sampler preset, template and
// connection profile the store kept as an entity before presets (54a149325), which no conversion read since, and of
// each file the app set aside of which it kept none; switches on again those each level chose, and takes back the
// theme colors the page stated since the conversion only because its color pickers showed the defaults (fixed in
// 069468333). Run it with the server stopped; repair-converted-settings.mjs runs it with the others.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/restore-theme-choices.mjs
For each user folder under data/ holding a store/ that the settings converter converted (--data-root and --user choose
others): every theme, sampler preset, template and connection profile kept as a record from before presets, and every
file set aside then of which the store kept none, becomes a preset, unless a preset of its name holding its kind is
there; a connection profile's states its connection, with the key upstream had active for its type where it named
none. Each level (the user, a tab, device, world, character, group, bookmark or chat) that chose a theme, sampler
preset or template before presets switches it on again, unless it switches one of that kind on already, and the user
the connection profile it chose, taking back its own statements of the connection settings that preset states. A
chat's former choices are taken back. A level no longer states a theme color at its default that the page stated
there since the conversion. Each change is printed on a line of its own, by setting and preset name, never a value.
Running it again changes nothing. Stop the server first.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, help: { type: 'boolean' } } });
if (args.help) {
    console.log(USAGE);
    process.exit(0);
}
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = path.resolve(args['data-root'] ?? path.join(ROOT, 'data'));
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { CHAT_STATEMENTS, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { singleOf, singles, singlesOf } = await import('../src/settings-cascade.js');
const { biasPresetNamed, holdsSection, presetDraft, presetsIn, switchStatement } = await import('../src/settings-model/presets.js');
const { profilePresets, secretKeyOf } = await import('../src/settings-model/settings-compat.js');
const { upstreamActiveSecret } = await import('../src/endpoints/secrets.js');
const { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_SECRET, CONNECTION_TYPE, CONNECTION_URL } = await import('../public/scripts/settings.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { schemaOf, settingNames } = await import('../public/scripts/setting-schemas.js');
const { CHAT_CHOICE, CHOICE, asideConnectionManager, formerBindings, formerConnections, formerProfiles, formerRecords, presetNamed, presetOfRecord, proxiesOf } = await import('./former-choices.mjs');
const { SecretManager } = await import('../src/endpoints/secrets.js');
setStoreEngine(() => loadEngine().binding);

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const LIST = 'stmt:settings';
const BOOKMARK_LIST = 'stmt:settings:';
const SWITCH = 'on:preset:';
/** The converter's session: this script writes as it, so the converter takes what it changes as converted. */
const CONVERTER_SESSION = 'convert-settings-statements';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
/** The theme's colors, which the page's color pickers state when they show one (their CSS variable's settings). */
const COLORS = settingNames().filter(name => name.startsWith('theme/') && /** @type {any} */ (schemaOf(name))?.css !== undefined);

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};
/** @param {unknown} value */
const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** The user's choice of a connection profile, before presets (54a149325^ refs.js): the profile entity's id. */
const PROFILE_CHOICE = 's:profile';
/** The user's connections per source, before b2e31417f: the ones it kept, and the one in use (connection entity ids). */
const SOURCES = 's:sources';
const IN_USE = 's:textGeneration';
const SOURCE_FIELDS = Object.freeze([SOURCES, IN_USE, 's:remembered.openai', 's:remembered.textgenerationwebui']);
/** The secrets key of reverse proxies' passwords (`SECRET_KEYS.PROXY`). */
const PROXY_SECRET_KEY = 'api_key_proxy';
/** A name or key as printed: quoted, as JSON. */
const q = JSON.stringify;
/**
 * What an import left out, as printed.
 * @param {string} subject
 * @param {import('../src/settings-model/presets.js').Skipped} skip
 */
const skippedLine = (subject, skip) => `skipped ${subject} ${skip.field}${skip.ref === undefined ? '' : `=${q(skip.ref)}`}`;

/**
 * A CSS color's channels, alpha 1 when not given; undefined for another value.
 * @param {unknown} color
 */
function channels(color) {
    const found = typeof color === 'string' ? /^rgba?\(([^)]*)\)$/.exec(color.trim()) : null;
    if (!found) return undefined;
    const parts = found[1].split(',').map(part => Number(part.trim()));
    if (parts.length < 3 || parts.some(n => !Number.isFinite(n))) return undefined;
    return [...parts.slice(0, 3), parts[3] ?? 1].join(',');
}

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

/** @param {any} lib @param {bigint} entity @param {string} field */
async function changesOf(lib, entity, field) {
    const out = [];
    /** @type {bigint | undefined} */
    let before;
    for (;;) {
        const page = await lib.store.worldQuery('history', { entity, field, ...(before === undefined ? {} : { before }), limit: PAGE });
        out.push(...page.changes);
        if (!page.more || !page.changes.length) return out;
        before = page.changes[page.changes.length - 1].id;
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

/** @param {any} lib @param {bigint} entity @param {string} field @param {bigint} id */
async function valueAfter(lib, entity, field, id) {
    const found = await lib.store.worldQuery('historyValue', { entity, field, id });
    return found === null ? undefined : found.json ? JSON.parse(found.value) : found.value;
}

/**
 * A field's history around the conversion: the list the converter wrote (null where it wrote none), and the newest
 * value before it. The conversion is the oldest write by the converter's session: the one-off scripts after it, this
 * one among them, write as that session too.
 * @param {any} lib
 * @param {bigint} entity
 * @param {string} field
 * @param {bigint} session the converter's
 */
async function aroundConversion(lib, entity, field, session) {
    const changes = await changesOf(lib, entity, field);
    const converted = changes.findLastIndex(change => change.session === session);
    if (converted === -1) return { written: null, before: undefined };
    const written = changes[converted].kind === 'delete' ? [] : await valueAfter(lib, entity, field, changes[converted].id);
    const earlier = changes.slice(converted + 1).find(change => change.kind !== 'delete');
    return { written: Array.isArray(written) ? written : [], before: earlier ? await valueAfter(lib, entity, field, earlier.id) : undefined };
}

/**
 * A field of the user's, from the store's history where a save deleted it since.
 * @param {any} lib
 * @param {any} user
 * @param {string} field
 */
async function formerValue(lib, user, field) {
    const now = valueAt(user, field);
    if (now !== undefined) return now;
    const last = (await changesOf(lib, user.id, field)).find(change => change.kind !== 'delete');
    return last ? valueAfter(lib, user.id, field, last.id) : undefined;
}

/**
 * The connection profile the user chose before presets: the profile entity's key.
 * @param {any} lib
 * @param {any} user
 * @returns {Promise<string | undefined>}
 */
async function chosenProfile(lib, user) {
    const id = await formerValue(lib, user, PROFILE_CHOICE);
    if (typeof id !== 'string' || !/^\d+$/.test(id)) return undefined;
    const [profile] = await lib.entities([BigInt(id)]);
    return profile?.key;
}

/**
 * @param {any} store
 * @param {string} handle
 * @param {string} root the user's folder
 * @param {(line: string) => void} say prints a change
 */
async function restore(store, handle, root, say) {
    const { lib, chats } = store;
    const [session] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });
    if (session === null || session === undefined) {
        console.error(`skipped store ${q(handle)} unconverted`);
        return;
    }
    const actor = { user: handle, session: CONVERTER_SESSION };

    /** @type {Map<string, Statement[]>} */
    const presets = new Map();
    /** @type {Map<string, string>} */
    const names = new Map();
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        presets.set(preset.key, valueAt(preset, 'statements') ?? []);
        names.set(String(valueAt(preset, 'name') ?? preset.key), preset.key);
    }
    const newKey = (/** @type {string} */ hint) => keyOf(handle, hint);
    const nameOf = (/** @type {string} */ key) => [...names].find(([, k]) => k === key)?.[0] ?? key;
    // A chat completion file's choice of a logit bias list switches on that list's preset, which
    // convert-logit-bias-and-last-opened.mjs makes: it runs first.
    const biasKeyOf = (/** @type {string} */ name) => biasPresetNamed([...presets].map(([key, statements]) => ({ key, name: nameOf(key), statements })), name);
    const into = { names, presets, taken: new Set(names.keys()), newKey, biasKeyOf };
    const former = await formerRecords(lib, entitiesOf, root);
    /** @type {any[]} */
    const drafts = [];
    const holds = (/** @type {string} */ section, /** @type {string} */ key) => holdsSection(section, singlesOf({ statements: presets.get(key) ?? [] }));
    /**
     * Forgets a preset `presetOfRecord` made that is left out.
     * @param {ReturnType<typeof presetOfRecord>} found
     */
    const forget = found => {
        if (!found.draft || found.name === undefined) return;
        presets.delete(found.key);
        names.delete(found.name);
        into.taken.delete(found.name);
    };

    // Every former record, and each file set aside of which the store holds none, becomes a preset, unless a preset of
    // its name holds its section already: one a level chose is switched on there below.
    for (const record of former.all) {
        const found = presetOfRecord(record, into);
        if (!found.draft) continue;
        // Made, it wouldn't count as the section's on a later run, which would make it again.
        if (!holds(record.section, found.key)) {
            forget(found);
            console.error(`skipped ${record.section} ${q(record.name)} empty`);
            continue;
        }
        drafts.push(found.draft);
        say(`created preset ${q(found.name)}`);
        for (const skip of found.skipped) say(skippedLine(`preset ${q(found.name)}`, skip));
    }

    // Every former connection profile, and each one set aside of which the store holds none, becomes a connection
    // preset as an import of upstream's settings makes it, stating the key upstream had active for its type where it
    // chose none. One a run made before is there under its key.
    const profiles = await formerProfiles(lib, entitiesOf);
    const manager = asideConnectionManager(root);
    for (const profile of Array.isArray(manager?.profiles) ? manager.profiles : []) {
        if (profile && typeof profile === 'object' && !(await lib.entity(TYPE.connectionProfile, String(profile.id)))) profiles.push(profile);
    }
    /** @type {Map<string, string>} */
    const regexPresets = new Map();
    for (const profile of profiles) {
        const id = profile['regex-preset'];
        if (typeof id === 'string' && presets.has(newKey(`preset:regex:${id}`))) regexPresets.set(id, newKey(`preset:regex:${id}`));
    }
    // A reference names a file's preset by the file's name: the preset made of that file, whatever its name.
    const view = {
        ...presetsIn([...presets].map(([key, statements]) => presetDraft(key, nameOf(key), statements))),
        named: (/** @type {string} */ section, /** @type {string} */ name) => presetNamed(section, name, into),
    };
    const proxies = await proxiesOf(lib, entitiesOf);
    /**
     * A connection preset's draft stating the key upstream had active for its type, where it states none.
     * @param {any} draft
     */
    const withActiveSecret = draft => {
        const stated = singlesOf({ statements: draft.values.statements });
        const type = stated[CONNECTION_TYPE.name];
        if (typeof type !== 'string' || stated[CONNECTION_SECRET.name] !== undefined) return;
        const active = upstreamActiveSecret({ root }, secretKeyOf(type, { main_api: stated[CONNECTION_MODE.name] === 'text' ? 'textgenerationwebui' : 'openai' }));
        if (active) draft.values.statements = [...draft.values.statements, ...singles({ [CONNECTION_SECRET.name]: active })];
    };
    /** @param {any} draft */
    const add = draft => {
        const name = String(draft.values.name);
        drafts.push(draft);
        presets.set(draft.key, draft.values.statements);
        names.set(name, draft.key);
        into.taken.add(name);
    };
    /** @type {[any, [string, unknown][], string][]} each entity's changes */
    const writes = [];
    const switchesOf = (/** @type {Statement[]} */ statements) => statements.filter(statement => statement.value === true && statement.aspect.startsWith(SWITCH));
    const linked = (/** @type {string} */ from, /** @type {Statement} */ statement) => say(`linked ${q(from)} -> ${q(nameOf(statement.aspect.slice(SWITCH.length)))}`);
    const made = profilePresets({ profiles }, await formerBindings(lib, entitiesOf), view, newKey, proxies, regexPresets);
    let createdProfile = false;
    for (const [index, draft] of made.drafts.entries()) {
        const of = String(profiles[index].name ?? profiles[index].id ?? index + 1);
        const switches = switchesOf(draft.values.statements);
        const stored = await lib.entity(TYPE.preset, draft.key);
        if (stored) {
            // Made by a run before, which left out the presets it named that it didn't find: their switches.
            const list = /** @type {Statement[]} */ (valueAt(stored, 'statements') ?? []);
            const lacking = switches.filter(statement => !list.some(each => each.aspect === statement.aspect));
            if (!lacking.length) continue;
            const next = [...list, ...lacking];
            presets.set(draft.key, next);
            writes.push([stored, [['statements', next]], `preset ${q(nameOf(draft.key))}`]);
            for (const statement of lacking) linked(nameOf(draft.key), statement);
            continue;
        }
        withActiveSecret(draft);
        add(draft);
        createdProfile = true;
        say(`created preset ${q(String(draft.values.name))}`);
        for (const statement of switches) linked(String(draft.values.name), statement);
        for (const skip of made.skipped.filter(each => each.of === of && each.field !== 'binding')) say(skippedLine(`profile ${q(of)}`, skip));
    }
    if (createdProfile) for (const skip of made.skipped.filter(each => each.field === 'binding')) say(`skipped binding ${q(skip.of)}`);

    // The user's own connection of each source it kept: a connection preset stating what a profile's would, named after
    // its type, and its model too where the user kept several of the type; none where a preset states just that
    // connection already, which stands for it. None is switched on but the one in use, where the user chose no profile.
    const user = await lib.entity(TYPE.user, handle);
    /** @type {Set<string>} */
    const sourceIds = new Set();
    for (const field of user ? SOURCE_FIELDS : []) {
        const value = await formerValue(lib, user, field);
        for (const id of Array.isArray(value) ? value : [value]) if (typeof id === 'string' && /^\d+$/.test(id)) sourceIds.add(id);
    }
    const sources = await formerConnections(lib, [...sourceIds]);
    const inUse = user ? await formerValue(lib, user, IN_USE) : undefined;
    /** @type {string | undefined} the preset giving the connection in use */
    let inUseKey;
    const connectionOf = (/** @type {Statement[]} */ statements) => JSON.stringify(Object.entries(singlesOf({ statements })).filter(([name]) => name.startsWith('connection/')).sort());
    const sourceDrafts = profilePresets({ profiles: sources.map(source => source.profile) }, undefined, view, newKey, proxies, new Map());
    const typesOf = sourceDrafts.drafts.map(draft => String(singlesOf({ statements: draft.values.statements })[CONNECTION_TYPE.name] ?? ''));
    for (const [index, draft] of sourceDrafts.drafts.entries()) {
        const source = sources[index];
        if (await lib.entity(TYPE.preset, draft.key)) {
            if (source.id === inUse) inUseKey = draft.key;
            continue;
        }
        const type = typesOf[index];
        // A reverse proxy is the connection's server, and its password the secret sent, else none.
        if (source.proxy) {
            draft.values.statements = [...draft.values.statements.filter((/** @type {Statement} */ s) => singleOf(s) !== CONNECTION_URL.name), ...singles({ [CONNECTION_URL.name]: source.proxy.url })];
        }
        if (!source.proxy) withActiveSecret(draft);
        // A preset stating just this connection stands for it.
        const same = [...presets].find(([, statements]) => connectionOf(statements) === connectionOf(draft.values.statements) && !source.proxy?.password);
        if (same) {
            if (source.id === inUse) inUseKey = same[0];
            continue;
        }
        if (source.proxy?.password) {
            const id = new SecretManager({ root }).writeSecret(PROXY_SECRET_KEY, source.proxy.password, source.proxy.url);
            draft.values.statements = [...draft.values.statements, ...singles({ [CONNECTION_SECRET.name]: id })];
            say(`created secret ${PROXY_SECRET_KEY} id=${q(id)}`);
        }
        const model = singlesOf({ statements: draft.values.statements })[CONNECTION_MODEL.name];
        const base = typesOf.filter(each => each === type).length > 1 && typeof model === 'string' ? `${type} connection (${model})` : `${type} connection`;
        let name = base;
        for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
        draft.values.name = name;
        add(draft);
        if (source.id === inUse) inUseKey = draft.key;
        say(`created preset ${q(name)}`);
        for (const skip of sourceDrafts.skipped.filter(each => each.of === source.profile.id)) say(skippedLine(`connection ${q(source.type)}`, skip));
    }

    /**
     * A list switching on, at its end, each preset its level chose before presets, unless it switches one of that
     * section on already.
     * @param {Statement[]} list
     * @param {Record<string, unknown>} choices each section's choice
     * @param {string} label
     * @param {string[]} notes gets what is left out, printed where the level is written
     */
    const choosing = (list, choices, label, notes) => {
        let out = list;
        for (const [section, ref] of Object.entries(choices)) {
            if (typeof ref !== 'string' || ref === '') continue;
            if (out.some(statement => statement.value === true && statement.aspect.startsWith(SWITCH) && holdsSection(section, singlesOf({ statements: presets.get(statement.aspect.slice(SWITCH.length)) ?? [] })))) continue;
            const record = former.chosen(section, ref);
            if (!record) {
                notes.push(`skipped ${label} ${section}=${q(former.nameOf(ref))}`);
                continue;
            }
            const found = presetOfRecord(record, into);
            // Switched on, it wouldn't count as the section's on a later run, which would make it again.
            if (!holds(section, found.key)) {
                forget(found);
                notes.push(`skipped ${label} ${section}=${q(record.name)}`);
                continue;
            }
            if (found.draft) {
                drafts.push(found.draft);
                say(`created preset ${q(String(found.name))}`);
                for (const skip of found.skipped) say(skippedLine(`preset ${q(String(found.name))}`, skip));
            }
            say(`switched-on ${label} ${q(nameOf(found.key))}`);
            out = [...out, switchStatement(found.key)];
        }
        return out;
    };

    /**
     * A list without the theme colors at their defaults that it gained since the converter wrote `written` (every one,
     * where the converter wrote none).
     * @param {Statement[]} list
     * @param {Statement[] | null} written
     * @param {string} label
     */
    const unpinned = (list, written, label) => {
        const had = new Set((written ?? []).map(singleOf).filter(name => name !== undefined));
        const taken = list.filter(statement => {
            const name = singleOf(statement);
            return name !== undefined && COLORS.includes(name) && !had.has(name) && channels(statement.value) !== undefined
                && channels(statement.value) === channels(/** @type {any} */ (schemaOf(name))?.default);
        });
        for (const statement of taken) say(`removed ${label} ${singleOf(statement)}`);
        return taken.length ? list.filter(statement => !taken.includes(statement)) : list;
    };

    /**
     * A list switching on, at its end, the preset giving the connection the user had: the connection profile it chose
     * before presets, else the connection it had in use. Not where the list switches that preset on or off already; the
     * list's own statements of the connection settings the preset states are taken back, as applying a preset does, so
     * the connection is the preset's.
     * @param {Statement[]} list
     * @param {unknown} profile the id of the profile chosen
     */
    const withConnection = (list, profile) => {
        const chosen = typeof profile === 'string' && profile !== '';
        const key = chosen ? newKey(`preset:profile:${profile}`) : inUseKey;
        if (key === undefined || !presets.has(key) || list.some(statement => statement.aspect === `${SWITCH}${key}`)) return list;
        const gives = new Set(Object.keys(singlesOf({ statements: presets.get(key) ?? [] })).filter(name => name.startsWith('connection/')));
        const taken = list.filter(statement => gives.has(String(singleOf(statement))));
        for (const statement of taken) say(`removed user ${singleOf(statement)}`);
        say(`switched-on user ${q(nameOf(key))}`);
        return [...list.filter(statement => !taken.includes(statement)), switchStatement(key)];
    };

    /** @type {Map<any, string[]>} what each entity's choices left out, printed where it is written */
    const notesOf = new Map();

    if (user) {
        const now = /** @type {Statement[]} */ (valueAt(user, LIST) ?? []);
        /** @type {[string, unknown][]} */
        const changes = [];
        /** @type {Record<string, unknown>} */
        const choices = {};
        for (const field of await fieldsOf(lib, user.id)) {
            if (typeof field !== 'string' || !field.startsWith(CHOICE)) continue;
            const present = valueAt(user, field);
            if (present !== undefined) {
                choices[field.slice(CHOICE.length)] = present;
                changes.push([field, undefined]);
                continue;
            }
            // Deleted since: its newest value. A level switching one of the section on already keeps its switch.
            const history = await changesOf(lib, user.id, field);
            const last = history.find(change => change.kind !== 'delete');
            if (last) choices[field.slice(CHOICE.length)] = await valueAfter(lib, user.id, field, last.id);
        }
        const { written } = await aroundConversion(lib, user.id, LIST, session);
        /** @type {string[]} */
        const notes = [];
        const list = withConnection(unpinned(choosing(now, choices, 'user', notes), written, 'user'), await chosenProfile(lib, user) ?? manager?.selectedProfile);
        if (list !== now) changes.push([LIST, list]);
        writes.push([user, changes, 'user']);
        notesOf.set(user, notes);
    }

    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const list = valueAt(entity, LIST);
            if (!Array.isArray(list)) continue;
            const label = `${TYPE_NAMES.get(type)} ${q(entity.key)}`;
            const { written, before } = await aroundConversion(lib, entity.id, LIST, session);
            const choices = isMap(before) && isMap(before.bundles) ? before.bundles : {};
            /** @type {string[]} */
            const notes = [];
            const next = unpinned(choosing(list, choices, label, notes), written, label);
            if (next !== list) writes.push([entity, [[LIST, next]], label]);
            notesOf.set(entity, notes);
        }
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, unknown][]} */
        const changes = [];
        /** @type {string[]} */
        const notes = [];
        for (const field of await fieldsOf(lib, marks.id)) {
            if (typeof field !== 'string' || !field.startsWith(BOOKMARK_LIST)) continue;
            const list = valueAt(marks, field);
            if (!Array.isArray(list)) continue;
            const { before } = await aroundConversion(lib, marks.id, field, session);
            const next = choosing(list, isMap(before) && isMap(before.bundles) ? before.bundles : {}, `bookmarks ${q(marks.key)} ${field}`, notes);
            if (next !== list) changes.push([field, next]);
        }
        writes.push([marks, changes, `bookmarks ${q(marks.key)}`]);
        notesOf.set(marks, notes);
    }

    // The chats' former choices: their keys at the root and at the messages that made them, each taken back.
    /** @type {{ tree: bigint, at: bigint | null, key: string | null, field: string, list: Statement[], taken: string[], label: string, notes: string[] }[]} */
    const chatWrites = [];
    const choicesIn = (/** @type {{ field: string, json: string }[]} */ state) => state.filter(e => e.field.startsWith(CHAT_CHOICE));
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            const label = `chat ${q(owner.key)}`;
            const rootState = await lib.store.chatQuery('state', { tree });
            const rootChoices = choicesIn(rootState);
            if (rootChoices.length) {
                const list = JSON.parse(rootState.find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? '[]');
                const choices = Object.fromEntries(rootChoices.map(e => [e.field.slice(CHAT_CHOICE.length), JSON.parse(e.json)]));
                /** @type {string[]} */
                const notes = [];
                chatWrites.push({ tree, at: null, key: null, field: CHAT_STATEMENTS, list: choosing(list, choices, label, notes), taken: rootChoices.map(e => e.field), label, notes });
            }
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = /** @type {bigint | null} */ (queue.shift());
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const keys = (await lib.store.chatQuery('activeChanges', { message })).map((/** @type {{ key: unknown }} */ c) => c.key)
                        .filter((/** @type {unknown} */ key) => typeof key === 'string' && key.startsWith(CHAT_CHOICE));
                    if (!keys.length) continue;
                    const here = await lib.store.chatQuery('state', { tree, at: message });
                    const field = chatStatementsAt(message);
                    const list = JSON.parse(here.find((/** @type {any} */ e) => e.field === field)?.json ?? '[]');
                    const choices = Object.fromEntries(here.filter((/** @type {any} */ e) => keys.includes(e.field)).map((/** @type {any} */ e) => [e.field.slice(CHAT_CHOICE.length), JSON.parse(e.json)]));
                    const key = chats.externalId((await chats.stored([message])).get(message));
                    const at = `${label} message=${q(key)}`;
                    /** @type {string[]} */
                    const notes = [];
                    chatWrites.push({ tree, at: message, key, field, list: choosing(list, choices, at, notes), taken: keys, label: at, notes });
                }
            }
        }
    }

    if (drafts.length) await writeDrafts(lib, drafts, { actor });
    for (const [entity, changes, label] of writes) {
        const kept = changes.filter(([field, value]) => value !== undefined || entity.values.some((/** @type {any} */ v) => v.field === field));
        if (!kept.length) continue;
        for (const line of notesOf.get(entity) ?? []) say(line);
        for (const [field] of kept) if (field.startsWith(CHOICE)) say(`removed ${label} ${field}`);
        /** @type {object[]} */
        const records = [];
        const stamped = historyWrites(await lib.stamper(actor, records));
        for (const [field, value] of kept) {
            const was = entity.values.find((/** @type {any} */ v) => v.field === field);
            if (value === undefined) records.push(...basedOn(entity, stamped.delete(entity.id, field)));
            else records.push(...basedOn(entity, stamped.json(entity.id, field, JSON.stringify(value), was?.json)));
        }
        await lib.store.commit(records);
    }
    for (const { tree, at, key, field, list, taken, label, notes } of chatWrites) {
        for (const line of notes) say(line);
        for (const key of taken) say(`removed ${label} ${key}`);
        const by = { user: handle, session: null };
        const done = await chats.mergeMetadata({ tree, at: key, set: list.length ? { [field]: list } : {}, unset: at === null ? taken : [], actor: by });
        if (!done.ok) throw new Error(`${label}: ${done.reason}`);
        if (key !== null) {
            const reverted = await chats.revertStatements({ tree, at: key, keys: taken, actor: by });
            if (!reverted.ok) throw new Error(`${label}: ${reverted.reason}`);
        }
    }
}

const handles = (args.user ? [args.user] : fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot) : []).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)));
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
        await restore(await userStore({ root: path.join(dataRoot, handle) }, handle), handle, path.join(dataRoot, handle), say);
    }
} finally {
    await closeUserStores();
}
