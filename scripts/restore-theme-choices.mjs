#!/usr/bin/env node
// Repair for stores already converted by convert-settings-statements.mjs: merges template presets made of same-named
// upstream templates into one preset of that name, makes presets of pre-preset (54a149325)
// theme, sampler preset, template and connection profile entities (and set-aside files with no entity) that no
// conversion read, re-applies each level's choice of them, and removes default theme colors the page wrote only because
// its color pickers showed defaults (fixed in 069468333). Run with the server stopped; repair-converted-settings.mjs
// runs it with the other repairs.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/restore-theme-choices.mjs
For each converted store under data/ (or --data-root, --user):
- template presets the conversion or this script named "<name> (<template label>)" are merged into one preset
  named "<name>", and switches and orders naming them name it instead
- each pre-preset theme, sampler preset, template and connection profile record, and each set-aside file with no
  record, becomes a preset unless a same-named preset of that kind exists (a template joins the template preset of
  its name); connection presets state upstream's active secret for their type if they name none
- each connection profile preset an earlier run made states the connection type, mode, URL, model and secret of
  its upstream profile where it states none or ""
- each level (user, tab, device, world, character, group, bookmark, chat) that chose a theme, sampler preset or
  template switches it on again, unless it already switches one of that kind on
- each connection upstream's set-aside settings kept per source becomes a preset unless a preset states it
- the user switches on its chosen connection profile, removing its own statements of the settings that preset states
  (if already switched on, only those of settings this run gave the preset);
  where the user is then given no connection, the one it had at the conversion, else upstream's in use
- theme settings nothing gives the user are restored from the list the conversion wrote, else from upstream's,
  and upstream's chosen theme is switched on where the user chose none
- old chat choice keys are removed
- theme colors at their default, added since the conversion, are removed
Prints one change per line, by setting and preset name; values only of connection settings set, never secrets.
Idempotent. Stop the server first.`;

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
const { ORDER, VALUE, presetId, singleOf, singles, singlesOf } = await import('../src/settings-cascade.js');
const { SECTIONS, SECTION_LABELS, biasPresetNamed, holdsSection, presetDraft, presetsFromFiles, presetsIn, sectionStatements, switchStatement } = await import('../src/settings-model/presets.js');
const { profilePresets, secretKeyOf } = await import('../src/settings-model/settings-compat.js');
const { upstreamActiveSecret } = await import('../src/endpoints/secrets.js');
const { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_SECRET, CONNECTION_TYPE, CONNECTION_URL } = await import('../public/scripts/settings.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { schemaOf } = await import('../public/scripts/setting-schemas.js');
const { THEME_FIELDS } = await import('../public/scripts/theme-fields.js');
const { CHAT_CHOICE, CHOICE, asideConnectionManager, asideSettings, formerBindings, formerConnections, formerProfiles, formerRecords, presetNamed, presetOfRecord, proxiesOf, upstreamConnections, withOriginalConnection } = await import('./former-choices.mjs');
const { SecretManager } = await import('../src/endpoints/secrets.js');
setStoreEngine(() => loadEngine().binding);

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const LIST = 'stmt:settings';
const BOOKMARK_LIST = 'stmt:settings:';
const SWITCH = 'on:preset:';
/** Writes as the converter's session so the converter treats these changes as converted. */
const CONVERTER_SESSION = 'convert-settings-statements';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
/** Theme color settings (those with a CSS variable), which the page's color pickers wrote when shown. */
const { THEME_VARIABLES } = await import('../public/scripts/theme-fields.js');
const COLORS = Object.keys(THEME_VARIABLES);

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};
/** @param {unknown} value */
const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** Pre-preset (54a149325^ refs.js) profile choice: profile entity id. */
const PROFILE_CHOICE = 's:profile';
/** Per-source connection entity ids before b2e31417f: kept ones, and the one in use. */
const SOURCES = 's:sources';
const IN_USE = 's:textGeneration';
const SOURCE_FIELDS = Object.freeze([SOURCES, IN_USE, 's:remembered.openai', 's:remembered.textgenerationwebui']);
/** `SECRET_KEYS.PROXY` */
const PROXY_SECRET_KEY = 'api_key_proxy';
const q = JSON.stringify;
/**
 * @param {string} subject
 * @param {import('../src/settings-model/presets.js').Skipped} skip
 */
const skippedLine = (subject, skip) => `skipped ${subject} ${skip.field}${skip.ref === undefined ? '' : `=${q(skip.ref)}`}`;

/**
 * `rgb()`/`rgba()` -> "r,g,b,a" (alpha defaults to 1); undefined for other values.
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

/**
 * @param {any} lib
 * @param {{ user: string, session: string }} actor
 * @param {any} entity
 * @param {[string, unknown][]} changes JSON values by field
 */
async function commitJson(lib, actor, entity, changes) {
    /** @type {object[]} */
    const records = [];
    const stamped = historyWrites(await lib.stamper(actor, records));
    for (const [field, value] of changes) {
        const was = entity.values.find((/** @type {any} */ v) => v.field === field);
        records.push(...basedOn(entity, stamped.json(entity.id, field, JSON.stringify(value), was?.json)));
    }
    await lib.store.commit(records);
}

const TEMPLATES = SECTIONS.filter(section => section.startsWith('template.'));

/**
 * True if every statement sets one template setting's value.
 * @param {Statement[]} statements
 */
const templateOnly = statements => statements.length > 0 && statements.every(statement => {
    const name = singleOf(statement);
    return name !== undefined && TEMPLATES.some(section => holdsSection(section, { [name]: true }));
});

/**
 * `list` then the statements of `more` it lacks; undefined if `more` gives a setting of `list` another value.
 * Both are `templateOnly`.
 * @param {Statement[]} list
 * @param {Statement[]} more
 * @returns {Statement[] | undefined}
 */
function joined(list, more) {
    const out = [...list];
    for (const statement of more) {
        const same = out.find(each => singleOf(each) === singleOf(statement));
        if (!same) out.push(statement);
        else if (JSON.stringify(same.value) !== JSON.stringify(statement.value)) return undefined;
    }
    return out;
}

/** Settings a profile preset's connection is; `withConnectionOf` fills them. */
const PROFILE_CONNECTION = Object.freeze([CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_MODEL, CONNECTION_SECRET].map(setting => setting.name));

/**
 * `list` stating each PROFILE_CONNECTION setting `from` states other than '' that `list` leaves out or states as '';
 * `set`: those, by name and value.
 * @param {Statement[]} list
 * @param {Statement[]} from
 * @returns {{ list: Statement[], set: [string, unknown][] }}
 */
function withConnectionOf(list, from) {
    const own = singlesOf({ statements: list });
    const wanted = singlesOf({ statements: from });
    /** @type {[string, unknown][]} */
    const set = PROFILE_CONNECTION.filter(name => wanted[name] !== undefined && wanted[name] !== '' && (own[name] === undefined || own[name] === ''))
        .map(name => [name, wanted[name]]);
    if (!set.length) return { list, set };
    const names = new Set(set.map(([name]) => name));
    return { list: [...list.filter(statement => statement.aspect !== VALUE || !names.has(String(singleOf(statement)))), ...singles(Object.fromEntries(set))], set };
}

/**
 * `list` with its switches and orders of `moved` presets pointing at the presets they moved into, less statements
 * that become duplicates; `list` itself if it names none. `to`: the target keys it now names instead.
 * @param {Statement[]} list
 * @param {Map<string, string>} moved preset key -> target preset key
 * @returns {{ list: Statement[], to: string[] }}
 */
function repointed(list, moved) {
    const ids = new Map([...moved].map(([from, to]) => [presetId(from), presetId(to)]));
    const targetIds = new Map([...moved].map(([from, to]) => [presetId(from), to]));
    /** @type {Set<string>} */
    const rewritten = new Set();
    const mapped = list.map(statement => {
        let next = statement;
        const from = statement.aspect.startsWith(SWITCH) ? statement.aspect.slice(SWITCH.length) : undefined;
        if (from !== undefined && moved.has(from)) next = { ...statement, aspect: `${SWITCH}${moved.get(from)}` };
        else if (statement.aspect === ORDER && Array.isArray(statement.value) && statement.value.some(id => ids.has(id))) {
            next = { ...statement, value: [...new Set(statement.value.map(id => ids.get(id) ?? id))] };
        }
        if (next !== statement) rewritten.add(JSON.stringify(next));
        return next;
    });
    if (!rewritten.size) return { list, to: [] };
    /** @type {Set<string>} */
    const emitted = new Set();
    const out = mapped.filter(statement => {
        const json = JSON.stringify(statement);
        if (!rewritten.has(json)) return true;
        if (emitted.has(json)) return false;
        emitted.add(json);
        return true;
    });
    return { list: out, to: [...new Set(list.flatMap(statement => {
        if (statement.aspect.startsWith(SWITCH)) return moved.get(statement.aspect.slice(SWITCH.length)) ?? [];
        return statement.aspect === ORDER && Array.isArray(statement.value) ? statement.value.flatMap(id => targetIds.get(id) ?? []) : [];
    }))] };
}

/**
 * Statement lists of every chat root and message that has its own.
 * @param {any} store
 * @returns {AsyncGenerator<{ tree: bigint, key: string | null, field: string, list: Statement[], label: string }>}
 */
async function* chatLists(store) {
    const { lib, chats } = store;
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            const label = `chat ${q(owner.key)}`;
            const root = JSON.parse((await lib.store.chatQuery('state', { tree })).find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? 'null');
            if (Array.isArray(root)) yield { tree, key: null, field: CHAT_STATEMENTS, list: root, label };
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = /** @type {bigint | null} */ (queue.shift());
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const field = chatStatementsAt(message);
                    if (!(await lib.store.chatQuery('activeChanges', { message })).some((/** @type {{ key: unknown }} */ c) => c.key === field)) continue;
                    const list = JSON.parse((await lib.store.chatQuery('state', { tree, at: message })).find((/** @type {any} */ e) => e.field === field)?.json ?? 'null');
                    if (!Array.isArray(list)) continue;
                    const key = chats.externalId((await chats.stored([message])).get(message));
                    yield { tree, key, field, list, label: `${label} message=${q(key)}` };
                }
            }
        }
    }
}

/**
 * Merges the template presets the conversion or an earlier run of this script made of same-named upstream templates,
 * named `<name> (<template label>)`, into the template-only preset named `<name>` (the first of them, renamed, if
 * there is none), points every switch and order at it, and removes them.
 * @param {any} store
 * @param {string} handle
 * @param {bigint} session converter session id
 * @param {{ user: string, session: string }} actor
 * @param {(line: string) => void} say
 */
async function mergeLabeled(store, handle, session, actor, say) {
    const { lib, chats } = store;
    /** @type {{ entity: any, key: string, name: string, statements: Statement[] }[]} */
    const all = [];
    for await (const entity of entitiesOf(lib, TYPE.preset)) {
        all.push({ entity, key: entity.key, name: String(valueAt(entity, 'name') ?? entity.key), statements: valueAt(entity, 'statements') ?? [] });
    }
    const byName = new Map(all.map(preset => [preset.name, preset]));
    /** @type {Map<string, (typeof all[number] & { section: string })[]>} */
    const groups = new Map();
    for (const preset of all) {
        const found = /^(.*) \(([^()]*)\)$/.exec(preset.name);
        const section = found ? TEMPLATES.find(each => SECTION_LABELS[/** @type {keyof typeof SECTION_LABELS} */ (each)] === found[2]) : undefined;
        if (!found || !section || preset.key !== keyOf(handle, `preset:${section}:${found[1]}`) || !templateOnly(preset.statements)) continue;
        // A user's own preset of such a name is left alone.
        if ((await changesOf(lib, preset.entity.id, 'name')).at(-1)?.session !== session) continue;
        groups.set(found[1], [...(groups.get(found[1]) ?? []), { ...preset, section }]);
    }
    /** @type {Map<string, string>} */
    const moved = new Map();
    /** @type {Map<string, string>} */
    const targetNames = new Map();
    /** @type {typeof all} */
    const gone = [];
    for (const [name, labeled] of groups) {
        labeled.sort((a, b) => TEMPLATES.indexOf(a.section) - TEMPLATES.indexOf(b.section));
        let target = byName.get(name);
        if (target && !templateOnly(target.statements)) {
            console.error(`skipped preset ${q(name)} not_template`);
            continue;
        }
        const lines = target ? [] : [`renamed ${q(labeled[0].name)} -> ${q(name)}`];
        target ??= labeled.shift();
        if (!target) continue;
        let statements = target.statements;
        for (const preset of labeled) {
            const next = joined(statements, preset.statements);
            if (!next) {
                console.error(`skipped preset ${q(preset.name)} conflicts_with=${q(name)}`);
                continue;
            }
            statements = next;
            moved.set(preset.key, target.key);
            gone.push(preset);
            lines.push(`merged ${q(preset.name)} -> ${q(name)}`);
        }
        if (!lines.length) continue;
        await writeDrafts(lib, [presetDraft(target.key, name, statements)], { actor });
        targetNames.set(target.key, name);
        for (const line of lines) say(line);
    }
    if (!moved.size) return;

    const linked = (/** @type {string} */ subject, /** @type {string[]} */ to) => {
        for (const key of to) say(`linked ${subject} -> ${q(targetNames.get(key))}`);
    };
    /**
     * @param {any} entity
     * @param {string} field
     * @param {string} subject
     */
    const repoint = async (entity, field, subject) => {
        const list = valueAt(entity, field);
        if (!Array.isArray(list)) return;
        const next = repointed(list, moved);
        if (next.list === list) return;
        await commitJson(lib, actor, entity, [[field, next.list]]);
        linked(subject, next.to);
    };
    for (const preset of all) {
        if (!gone.includes(preset) && !targetNames.has(preset.key)) await repoint(preset.entity, 'statements', q(preset.name));
    }
    const user = await lib.entity(TYPE.user, handle);
    if (user) await repoint(user, LIST, 'user');
    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) await repoint(entity, LIST, `${TYPE_NAMES.get(type)} ${q(entity.key)}`);
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        for (const field of await fieldsOf(lib, marks.id)) {
            if (typeof field !== 'string' || !field.startsWith(BOOKMARK_LIST)) continue;
            // Each write changes the entity's version, which the next write is based on.
            await repoint(await lib.entity(TYPE.bookmarkSettings, marks.key), field, `bookmarks ${q(marks.key)} ${field}`);
        }
    }
    for await (const { tree, key, field, list, label } of chatLists(store)) {
        const next = repointed(list, moved);
        if (next.list === list) continue;
        const done = await chats.mergeMetadata({ tree, at: key, set: { [field]: next.list }, unset: [], actor: { user: handle, session: null } });
        if (!done.ok) throw new Error(`${label}: ${done.reason}`);
        linked(label, next.to);
    }

    /** @type {object[]} */
    const records = [];
    const stamp = await lib.stamper(actor, records);
    for (const preset of gone) records.push({ kind: 'histEntityDelete', entity: preset.entity.id, ...stamp() });
    await lib.store.commit(records);
    for (const preset of gone) say(`removed ${q(preset.name)}`);
}

/** @param {any} lib @param {bigint} entity @param {string} field @param {bigint} id */
async function valueAfter(lib, entity, field, id) {
    const found = await lib.store.worldQuery('historyValue', { entity, field, id });
    return found === null ? undefined : found.json ? JSON.parse(found.value) : found.value;
}

/**
 * Returns the list the converter wrote (`written`, null if none) and the newest value before it (`before`). The
 * conversion is the oldest write by the converter session, since later one-off scripts (this one too) use it as well.
 * @param {any} lib
 * @param {bigint} entity
 * @param {string} field
 * @param {bigint} session converter session id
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
 * Current value, else the newest value in history.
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
 * Key of the pre-preset chosen profile entity.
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
 * @param {string} root user folder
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
    await mergeLabeled(store, handle, session, actor, say);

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
    // Bias presets come from convert-logit-bias-and-last-opened.mjs, which runs first.
    const biasKeyOf = (/** @type {string} */ name) => biasPresetNamed([...presets].map(([key, statements]) => ({ key, name: nameOf(key), statements })), name);
    const into = { names, presets, taken: new Set(names.keys()), newKey, biasKeyOf };
    const former = await formerRecords(lib, entitiesOf, root);
    /** @type {any[]} */
    const drafts = [];
    const holds = (/** @type {string} */ section, /** @type {string} */ key) => holdsSection(section, singlesOf({ statements: presets.get(key) ?? [] }));
    /**
     * Undoes the bookkeeping of a `presetOfRecord` draft that is discarded.
     * @param {ReturnType<typeof presetOfRecord>} found
     */
    const forget = found => {
        if (!found.draft || found.name === undefined) return;
        presets.delete(found.key);
        names.delete(found.name);
        into.taken.delete(found.name);
    };
    /** @type {Map<string, Statement[]>} stored presets a former template joined, by key */
    const joinedStored = new Map();
    /**
     * `presetOfRecord`, except that a template no preset holds joins the template-only preset of its name, as
     * `mergeLabeled` would.
     * @param {import('./former-choices.mjs').FormerRecord} record
     * @returns {ReturnType<typeof presetOfRecord>}
     */
    const presetFor = record => {
        const target = names.get(record.name);
        if (!TEMPLATES.includes(record.section) || target === undefined || presetNamed(record.section, record.name, into) !== undefined
            || !templateOnly(presets.get(target) ?? [])) return presetOfRecord(record, into);
        const made = presetsFromFiles(each => (each === record.section ? [{ name: record.name, file: record.file }] : []), newKey);
        const statements = /** @type {Statement[]} */ (made.drafts[0].values.statements);
        const next = holdsSection(record.section, singlesOf({ statements })) ? joined(presets.get(target) ?? [], statements) : undefined;
        if (!next) return presetOfRecord(record, into);
        presets.set(target, next);
        const pending = drafts.find(each => each.key === target);
        if (pending) pending.values.statements = next;
        else {
            joinedStored.set(target, next);
            say(`merged ${record.section} ${q(record.name)} -> ${q(record.name)}`);
        }
        for (const skip of made.skipped) say(skippedLine(`preset ${q(record.name)}`, skip));
        return { key: target, warnings: made.warnings, skipped: [] };
    };

    // Make presets from former records and set-aside files unless a same-named preset holds the section. Switches are
    // added below by `choosing`.
    for (const record of former.all) {
        const found = presetFor(record);
        if (!found.draft) continue;
        // A preset not holding its section would be made again on every run.
        if (!holds(record.section, found.key)) {
            forget(found);
            console.error(`skipped ${record.section} ${q(record.name)} empty`);
            continue;
        }
        drafts.push(found.draft);
        say(`created preset ${q(found.name)}`);
        for (const skip of found.skipped) say(skippedLine(`preset ${q(found.name)}`, skip));
    }

    // Former and set-aside connection profiles -> connection presets as the upstream import makes them, with upstream's
    // active secret if none is named. Presets from an earlier run exist under the same key.
    const manager = asideConnectionManager(root);
    const profiles = (await formerProfiles(lib, entitiesOf)).map(profile => withOriginalConnection(profile, manager));
    for (const profile of Array.isArray(manager?.profiles) ? manager.profiles : []) {
        if (profile && typeof profile === 'object' && !(await lib.entity(TYPE.connectionProfile, String(profile.id)))) profiles.push(profile);
    }
    /** @type {Map<string, string>} */
    const regexPresets = new Map();
    for (const profile of profiles) {
        const id = profile['regex-preset'];
        if (typeof id === 'string' && presets.has(newKey(`preset:regex:${id}`))) regexPresets.set(id, newKey(`preset:regex:${id}`));
    }
    // Profiles reference presets by file name, which resolves to the preset made from that file whatever its name.
    const view = {
        ...presetsIn([...presets].map(([key, statements]) => presetDraft(key, nameOf(key), statements))),
        named: (/** @type {string} */ section, /** @type {string} */ name) => presetNamed(section, name, into),
    };
    const proxies = await proxiesOf(lib, entitiesOf);
    /**
     * Adds upstream's active secret for the draft's type if it states no secret. Mutates `draft`.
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
    /** @type {[any, [string, unknown][], string][]} */
    const writes = [];
    /** @type {Map<string, Set<string>>} connection settings `withConnectionOf` gave stored profile presets, by key */
    const gained = new Map();
    const switchesOf = (/** @type {Statement[]} */ statements) => statements.filter(statement => statement.value === true && statement.aspect.startsWith(SWITCH));
    const linked = (/** @type {string} */ from, /** @type {Statement} */ statement) => say(`linked ${q(from)} -> ${q(nameOf(statement.aspect.slice(SWITCH.length)))}`);
    const made = profilePresets({ profiles }, await formerBindings(lib, entitiesOf), view, newKey, proxies, regexPresets);
    let createdProfile = false;
    for (const [index, draft] of made.drafts.entries()) {
        const of = String(profiles[index].name ?? profiles[index].id ?? index + 1);
        // Same-named templates are one preset, which the profile names once per kind.
        draft.values.statements = draft.values.statements.filter((/** @type {Statement} */ statement, /** @type {number} */ at, /** @type {Statement[]} */ all) =>
            !statement.aspect.startsWith(SWITCH) || all.findIndex(each => each.aspect === statement.aspect) === at);
        const switches = switchesOf(draft.values.statements);
        const stored = await lib.entity(TYPE.preset, draft.key);
        if (stored) {
            // From an earlier run, which omitted switches of presets it couldn't find and, before
            // withOriginalConnection, the connection; add the missing ones.
            const list = /** @type {Statement[]} */ (valueAt(stored, 'statements') ?? []);
            const lacking = switches.filter(statement => !list.some(each => each.aspect === statement.aspect));
            const filled = withConnectionOf(list, draft.values.statements);
            if (!lacking.length && !filled.set.length) continue;
            const next = [...filled.list, ...lacking];
            presets.set(draft.key, next);
            gained.set(draft.key, new Set(filled.set.map(([name]) => name)));
            writes.push([stored, [['statements', next]], `preset ${q(nameOf(draft.key))}`]);
            for (const statement of lacking) linked(nameOf(draft.key), statement);
            for (const [name, value] of filled.set) say(`set ${q(nameOf(draft.key))} ${name}${name === CONNECTION_SECRET.name ? '' : ` ${value}`}`);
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

    // Each kept per-source connection -> connection preset named "<type> connection" (plus "(<model>)" if the user
    // kept several of the type). Skipped if a preset already states exactly that connection. Only the in-use one is
    // switched on, and only if the user chose no profile (`withConnection`).
    const user = await lib.entity(TYPE.user, handle);
    /** @type {Set<string>} */
    const sourceIds = new Set();
    for (const field of user ? SOURCE_FIELDS : []) {
        const value = await formerValue(lib, user, field);
        for (const id of Array.isArray(value) ? value : [value]) if (typeof id === 'string' && /^\d+$/.test(id)) sourceIds.add(id);
    }
    const sources = await formerConnections(lib, [...sourceIds]);
    const inUse = user ? await formerValue(lib, user, IN_USE) : undefined;
    /** @type {string | undefined} */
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
        // With a reverse proxy, its URL is the server and its password the secret (no active secret fallback).
        if (source.proxy) {
            draft.values.statements = [...draft.values.statements.filter((/** @type {Statement} */ s) => singleOf(s) !== CONNECTION_URL.name), ...singles({ [CONNECTION_URL.name]: source.proxy.url })];
        }
        if (!source.proxy) withActiveSecret(draft);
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

    // Upstream's own connections, from the settings set aside: a preset each, named as a kept per-source connection
    // is, unless a preset states that connection. The one upstream had in use is switched on where the user has no
    // connection (`withConnection`).
    const original = asideSettings(root);
    /** @type {string | undefined} */
    let originalInUse;
    const coreOf = (/** @type {Statement[]} */ statements) => {
        const stated = singlesOf({ statements });
        return JSON.stringify([CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_MODEL].map(setting => stated[setting.name] ?? null));
    };
    const upstream = original ? upstreamConnections(original) : [];
    for (const connection of upstream) {
        const key = newKey(`preset:upstream:${connection.type}:${connection.values[CONNECTION_MODE.name] ?? ''}`);
        const statements = singles(connection.values);
        const same = presets.has(key) ? key : [...presets].find(([, stated]) => coreOf(stated) === coreOf(statements))?.[0];
        if (same !== undefined) {
            if (connection.active) originalInUse = same;
            continue;
        }
        const draft = presetDraft(key, '', statements);
        withActiveSecret(draft);
        const model = connection.values[CONNECTION_MODEL.name];
        const base = upstream.filter(each => each.type === connection.type).length > 1 && typeof model === 'string' ? `${connection.type} connection (${model})` : `${connection.type} connection`;
        let name = base;
        for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
        draft.values.name = name;
        add(draft);
        if (connection.active) originalInUse = key;
        say(`created preset ${q(name)}`);
    }

    /**
     * Single-setting values `list` gives, its own or by the presets it switches on, closest first.
     * @param {Statement[]} list
     * @returns {Record<string, unknown>}
     */
    const effective = list => {
        /** @type {Record<string, unknown>} */
        const out = {};
        const seen = new Set();
        const read = (/** @type {Statement[]} */ statements) => {
            for (const statement of statements) {
                const name = singleOf(statement);
                if (name !== undefined && !Object.hasOwn(out, name)) out[name] = statement.value;
            }
            for (const statement of statements) {
                const key = statement.value === true && statement.aspect.startsWith(SWITCH) ? statement.aspect.slice(SWITCH.length) : undefined;
                if (key === undefined || seen.has(key)) continue;
                seen.add(key);
                read(presets.get(key) ?? []);
            }
        };
        read(list);
        return out;
    };
    const atDefault = (/** @type {string} */ name, /** @type {unknown} */ value) => {
        const fallback = /** @type {any} */ (schemaOf(name))?.default;
        return JSON.stringify(value) === JSON.stringify(fallback) || (channels(value) !== undefined && channels(value) === channels(fallback));
    };
    /** Upstream's theme settings (`power_user`), as the settings they are. */
    const upstreamTheme = original?.power_user && typeof original.power_user === 'object'
        ? sectionStatements('theme', Object.fromEntries(THEME_FIELDS.filter(key => Object.hasOwn(original.power_user, key)).map(key => [key, original.power_user[key]])))
        : {};

    /**
     * Restores the user's theme settings and connection where nothing gives them now: from the list the conversion
     * wrote, else from upstream's settings. A connection is restored whole, only where no connection type is given.
     * @param {Statement[]} list
     * @param {Statement[] | null} written
     */
    const withLost = (list, written) => {
        let out = list;
        const restore = (/** @type {Statement[]} */ statements) => {
            if (!statements.length) return;
            for (const statement of statements) say(`restored user ${singleOf(statement)}`);
            out = [...out, ...statements];
        };
        const converted = (written ?? []).filter(statement => singleOf(statement) !== undefined);
        if (!Object.hasOwn(effective(out), CONNECTION_TYPE.name)) {
            const connection = converted.filter(statement => String(singleOf(statement)).startsWith('connection/'));
            if (connection.some(statement => singleOf(statement) === CONNECTION_TYPE.name)) restore(connection);
        }
        const given = effective(out);
        /** @type {Map<string, unknown>} */
        const theme = new Map();
        for (const statement of converted) {
            const name = String(singleOf(statement));
            if (holdsSection('theme', { [name]: true }) && !theme.has(name)) theme.set(name, statement.value);
        }
        for (const [name, value] of Object.entries(upstreamTheme)) if (!theme.has(name)) theme.set(name, value);
        restore(singles(Object.fromEntries([...theme].filter(([name, value]) => !Object.hasOwn(given, name) && !atDefault(name, value)))));
        return out;
    };

    /**
     * Appends a switch for each pre-preset choice unless the list already switches on a preset of that section.
     * @param {Statement[]} list
     * @param {Record<string, unknown>} choices ref by section
     * @param {string} label
     * @param {string[]} notes receives skip lines, printed when the level is written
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
            const found = presetFor(record);
            // A preset not holding its section would be made again on every run.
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
     * Removes default-valued theme colors not in `written` (all of them if `written` is null).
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
     * Appends a switch for the connection preset `key` (the chosen profile's, else the in-use connection's) unless the
     * list already switches it. Removes the list's own statements of connection settings that preset states, as applying
     * a preset does; if the list switched it on already, only those of settings this run gave the preset (`gained`).
     * @param {Statement[]} list
     * @param {string | undefined} key
     */
    const withConnection = (list, key) => {
        if (key === undefined || !presets.has(key)) return list;
        const on = list.some(statement => statement.aspect === `${SWITCH}${key}`);
        const gives = on ? gained.get(key) ?? new Set() : new Set(Object.keys(singlesOf({ statements: presets.get(key) ?? [] })).filter(name => name.startsWith('connection/')));
        const taken = list.filter(statement => gives.has(String(singleOf(statement))));
        if (on && !taken.length) return list;
        for (const statement of taken) say(`removed user ${singleOf(statement)}`);
        if (!on) say(`switched-on user ${q(nameOf(key))}`);
        return [...list.filter(statement => !taken.includes(statement)), ...(on ? [] : [switchStatement(key)])];
    };

    /** @type {Map<any, string[]>} skip lines by entity, printed when it is written */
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
            // Deleted since: use the newest value; `choosing` keeps an existing switch for the section.
            const history = await changesOf(lib, user.id, field);
            const last = history.find(change => change.kind !== 'delete');
            if (last) choices[field.slice(CHOICE.length)] = await valueAfter(lib, user.id, field, last.id);
        }
        const { written } = await aroundConversion(lib, user.id, LIST, session);
        /** @type {string[]} */
        const notes = [];
        const profile = await chosenProfile(lib, user) ?? manager?.selectedProfile;
        if (choices.theme === undefined && typeof original?.power_user?.theme === 'string') choices.theme = original.power_user.theme;
        const picked = typeof profile === 'string' && profile !== '' ? newKey(`preset:profile:${profile}`) : inUseKey;
        let list = withLost(withConnection(unpinned(choosing(now, choices, 'user', notes), written, 'user'), picked), written);
        if (!Object.hasOwn(effective(list), CONNECTION_TYPE.name)) list = withConnection(list, originalInUse);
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

    // Chat choice keys at the root and at messages; each is removed after conversion.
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
    for (const [key, list] of joinedStored) writes.push([await lib.entity(TYPE.preset, key), [['statements', list]], `preset ${q(nameOf(key))}`]);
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
        // Prefix lines with the handle when there are several stores, like grep with several files.
        const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
        await restore(await userStore({ root: path.join(dataRoot, handle) }, handle), handle, path.join(dataRoot, handle), say);
    }
} finally {
    await closeUserStores();
}
