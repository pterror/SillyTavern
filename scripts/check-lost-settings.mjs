#!/usr/bin/env node
// Read-only: per user folder, the upstream values set aside in settings.before-model/ that the user's settings no
// longer have. The expected model is `upstreamModel` of those originals; lines are:
//   missing <setting> (upstream <where>)       the importer drops a mapped value, or the store lost it since
//   differs <setting> <now> (upstream <where> <was>)
//   unmapped <where>                          an upstream value no setting holds
// Settings resolve at the user level, preset settings inside the preset of the same key or name. Values of
// connection/secret are never printed. Reads every user folder under data/ (ST_DATA_ROOT overrides, for tests); no
// chats. Stop the server first.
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
const { TYPE } = await import('../src/library-codes.js');
const { resolveField, singlesOf } = await import('../src/settings-cascade.js');
const { presetOf, presetsIn, sectionFile } = await import('../src/settings-model/presets.js');
const { assemble, catalogOf, isAppDefault, lostLeaves, unitOfPath } = await import('../src/settings-model/settings-compat.js');
const { readUserModel } = await import('../src/settings-model/user-store.js');
const { upstreamModel } = await import('../src/settings-document.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { upstreamActiveSecret } = await import('../src/endpoints/secrets.js');
const { processesHolding } = await import('../src/store-processes.js');
const { FILES_ASIDE } = await import('../src/settings-store.js');
const { BUNDLE_FOLDERS } = await import('../src/bundle-files.js');
const { foldedPrompts } = await import('../src/settings-model/merged-prompts.js');
const { CONVERTED_SETTINGS, valueFromUpstream } = await import('../public/scripts/upstream-values.js');
const { pagePathsOf, schemaOf, settingAtPage, settingNames } = await import('../public/scripts/setting-schemas.js');
const { connectionOfPage } = await import('../public/scripts/connection-settings.js');
const { CONNECTION_PRESET_KEYS, settingsToUpdate } = await import('../public/scripts/chat-completion-defaults.js');
const { CONNECTION_SECRET } = await import('../public/scripts/settings.js');

/** @typedef {import('../src/settings-model/settings-compat.js').UserModel} UserModel */

const SWITCH = 'on:preset:';
const PROFILE_HINT = 'preset:profile:';
const SHORT = 60;
/** Imported as logit bias presets and a switch of one; compared as presets. */
const BIAS_PATHS = ['oai_settings.bias_presets', 'oai_settings.bias_preset_selected'];

/** @param {unknown} a @param {unknown} b */
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** @param {string} name @param {unknown} value */
function shown(name, value) {
    if (name === CONNECTION_SECRET.name) return value === undefined || value === '' ? '(none)' : '(set)';
    const text = typeof value === 'string' && value !== '' && !/[\s"]/.test(value) ? value : JSON.stringify(value) ?? 'undefined';
    return text.length > SHORT ? `${text.slice(0, SHORT)}…` : text;
}

/** @param {string} name @param {unknown} value */
const isDefault = (name, value) => value === undefined || isAppDefault(value) || same(value, schemaOf(name)?.default);

/** @param {Record<string, any>} object @param {string} dotted */
const at = (object, dotted) => dotted.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);

/**
 * Upstream's settings as set aside: the split settings/ folder, else settings.json.
 * @param {string} aside
 * @returns {Record<string, any> | undefined}
 */
function readUpstream(aside) {
    const dir = path.join(aside, 'settings');
    if (fs.existsSync(dir)) {
        return Object.fromEntries(fs.readdirSync(dir).filter(file => file.endsWith('.json')).sort()
            .map(file => [file.slice(0, -'.json'.length), JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))]));
    }
    const file = path.join(aside, 'settings.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/**
 * Upstream settings with prompts folded and CONVERTED_SETTINGS in our forms, as `importUpstream` reads them.
 * @param {Record<string, any>} settings
 */
function inOurForms(settings) {
    const out = structuredClone(settings);
    if (out.oai_settings && Object.hasOwn(out.oai_settings, 'prompts')) out.oai_settings.prompts = foldedPrompts(out.oai_settings.prompts).prompts;
    for (const name of CONVERTED_SETTINGS) {
        for (const page of pagePathsOf(name)) {
            const keys = page.split('.');
            const last = /** @type {string} */ (keys.pop());
            const parent = at(out, keys.join('.'));
            if (parent && typeof parent === 'object' && Object.hasOwn(parent, last)) parent[last] = valueFromUpstream(name, parent[last]);
        }
    }
    return out;
}

/** @param {UserModel} model */
function resolverOf(model) {
    const catalog = catalogOf(presetsIn(model.entities).statements);
    const user = [{ level: 'user', statements: model.user.statements }];
    return (/** @type {string} */ name) => {
        const r = resolveField(user, name, catalog);
        return { value: isAppDefault(r.value) ? schemaOf(name)?.default : r.value, preset: r.level === 'preset' ? /** @type {string} */ (r.place) : undefined };
    };
}

/** @param {UserModel} model */
function presetsOf(model) {
    return model.entities.filter(e => e.type === TYPE.preset).map(e => ({ key: e.key, ...presetOf(e) }));
}

/** @param {{ statements: any[] }} preset @param {Map<string, string>} names */
const switchedNames = (preset, names) => preset.statements
    .filter(s => s.set === true && s.value === true && typeof s.aspect === 'string' && s.aspect.startsWith(SWITCH))
    .map(s => names.get(s.aspect.slice(SWITCH.length)) ?? s.aspect.slice(SWITCH.length));

/**
 * @param {string} handle
 * @param {string} root user folder
 * @param {Record<string, any>} upstream `readUpstream`
 * @param {any} lib
 * @param {(line: string) => void} say
 */
async function check(handle, root, upstream, lib, say) {
    const aside = path.join(root, FILES_ASIDE);
    const now = await readUserModel(lib, handle);
    if (!now) {
        say(`${handle}: missing settings model (upstream ${FILES_ASIDE})`);
        return;
    }
    /** @type {Map<string, string>} key -> `newKey` hint */
    const hints = new Map();
    const newKey = (/** @type {string} */ hint) => {
        const key = keyOf(handle, hint);
        hints.set(key, hint);
        return key;
    };
    const folders = Object.fromEntries(Object.values(BUNDLE_FOLDERS).map(key => [key, path.join(aside, key)]));
    const { made: was, warnings, skipped } = upstreamModel(upstream, folders, { newKey, activeSecret: key => upstreamActiveSecret({ root }, key) });
    const wasPresets = presetsOf(was);
    const nowPresets = presetsOf(now);
    const wasNames = new Map(wasPresets.map(p => [p.key, p.name]));
    const nowNames = new Map(nowPresets.map(p => [p.key, p.name]));
    const profiles = Array.isArray(upstream.extension_settings?.connectionManager?.profiles) ? upstream.extension_settings.connectionManager.profiles : [];

    /** Where upstream held preset `key`'s values. */
    const originOf = (/** @type {string} */ key) => {
        const hint = hints.get(key) ?? '';
        if (hint.startsWith(PROFILE_HINT)) {
            const id = hint.slice(PROFILE_HINT.length);
            const profile = profiles.find((/** @type {any} */ p, /** @type {number} */ i) => String(p?.id ?? i) === id);
            return `connection profile ${JSON.stringify(profile?.name ?? id)}`;
        }
        const section = Object.keys(BUNDLE_FOLDERS).find(s => hint.startsWith(`preset:${s}:`));
        if (section) return `${BUNDLE_FOLDERS[/** @type {keyof typeof BUNDLE_FOLDERS} */ (section)]}/${hint.slice(`preset:${section}:`.length)}.json`;
        if (hint.startsWith('preset:server:')) return `textgenerationwebui_settings.server_urls.${hint.slice('preset:server:'.length)}`;
        if (hint.startsWith('preset:logit_bias:')) return `oai_settings.bias_presets.${hint.slice('preset:logit_bias:'.length)}`;
        return `preset ${JSON.stringify(wasNames.get(key) ?? key)}`;
    };
    const sectionOf = (/** @type {string} */ key) => Object.keys(BUNDLE_FOLDERS).find(s => (hints.get(key) ?? '').startsWith(`preset:${s}:`));
    /** Upstream's file key and value for a preset value, when the preset came from a section file. */
    const fileEntry = (/** @type {string} */ key, /** @type {string} */ name, /** @type {unknown} */ value) => {
        const section = sectionOf(key);
        return section ? Object.entries(sectionFile(section, { [name]: value }))[0] : undefined;
    };

    const ours = inOurForms(upstream);
    /** @type {Set<string>} */
    const reported = new Set();
    /**
     * @param {string} name
     * @param {unknown} current
     * @param {string} where
     * @param {unknown} original in our form
     * @param {{ label?: string, upstream?: unknown }} [options] `upstream`: the original as upstream held it
     */
    const compare = (name, current, where, original, { label = '', upstream = original } = {}) => {
        if (same(current, original) || (isDefault(name, current) && isDefault(name, original))) return;
        reported.add(`${label}${name}`);
        if (isDefault(name, current)) say(`${handle}: missing ${label}${name} (upstream ${where})`);
        else say(`${handle}: differs ${label}${name} ${shown(name, current)} (upstream ${where} ${shown(name, upstream)})`);
    };

    // Upstream settings the importer itself drops; mapped ones are checked against the store.
    const resolveNow = resolverOf(now);
    for (const lost of lostLeaves(ours, assemble(was).settings)) {
        const dotted = lost.path.join('.');
        if (BIAS_PATHS.some(p => dotted === p || dotted.startsWith(`${p}.`))) continue;
        let page = dotted;
        while (page.includes('.') && settingAtPage(page) === undefined) page = page.slice(0, page.lastIndexOf('.'));
        const name = settingAtPage(page);
        if (name === undefined) {
            if (unitOfPath(lost.path).kind === 'unknown') say(`${handle}: unmapped ${dotted}`);
            else say(`${handle}: missing ${dotted}`);
            continue;
        }
        if (reported.has(name)) continue;
        const original = at(ours, page);
        compare(name, resolveNow(name).value, page, original);
        reported.add(name);
    }

    // Settings the import gave the user level, against what the user level gives now.
    const resolveWas = resolverOf(was);
    for (const name of settingNames()) {
        if (reported.has(name)) continue;
        const before = resolveWas(name);
        const page = pagePathsOf(name).find(p => same(at(ours, p), before.value)) ?? pagePathsOf(name).find(p => at(ours, p) !== undefined);
        const where = page ?? (before.preset ? originOf(before.preset) : 'import');
        compare(name, resolveNow(name).value, where, before.value);
    }

    // Presets the import made, against the store's preset of the same key, else name.
    const bindsConnection = upstream.oai_settings?.bind_preset_to_connection !== false;
    for (const preset of wasPresets) {
        const found = nowPresets.find(p => p.key === preset.key) ?? nowPresets.find(p => p.name === preset.name);
        const origin = originOf(preset.key);
        if (!found) {
            say(`${handle}: missing preset ${JSON.stringify(preset.name)} (upstream ${origin})`);
            continue;
        }
        const label = `preset ${JSON.stringify(found.name)} `;
        const had = singlesOf(found);
        for (const [name, value] of Object.entries(singlesOf(preset))) {
            const entry = name === CONNECTION_SECRET.name ? undefined : fileEntry(preset.key, name, value);
            compare(name, had[name], entry ? `${origin} ${entry[0]}` : origin, value, { label, upstream: entry ? entry[1] : value });
        }
        const switches = switchedNames(found, nowNames);
        for (const name of switchedNames(preset, wasNames)) {
            if (!switches.includes(name)) say(`${handle}: missing ${label}switch ${JSON.stringify(name)} (upstream ${origin})`);
        }
        // Upstream applied a chat completion preset's connection keys with it unless bind_preset_to_connection was off.
        if (sectionOf(preset.key) === 'preset.openai' && bindsConnection) {
            const file = JSON.parse(fs.readFileSync(path.join(aside, origin), 'utf8'));
            /** @type {Map<string, string>} file key by page path */
            const fileKeys = new Map(CONNECTION_PRESET_KEYS.filter(key => Object.hasOwn(file, key)).map(key => [`oai_settings.${settingsToUpdate[key][1]}`, key]));
            const page = { main_api: 'openai', oai_settings: Object.fromEntries([...fileKeys].map(([at, key]) => [at.slice('oai_settings.'.length), file[key]])) };
            for (const [name, value] of Object.entries(connectionOfPage(page))) {
                if (reported.has(`${label}${name}`)) continue;
                const keys = pagePathsOf(name).map(at => fileKeys.get(at)).filter(key => key !== undefined);
                const key = keys.find(k => same(file[k], value)) ?? keys[0];
                compare(name, had[name], key ? `${origin} ${key}` : origin, value, { label, upstream: key ? file[key] : value });
            }
        }
    }

    for (const { of, field, ref } of skipped) {
        const key = wasPresets.find(p => p.name === of)?.key;
        say(`${handle}: unmapped ${key ? originOf(key) : `preset ${JSON.stringify(of)}`} ${field}${ref === undefined ? '' : ` ${JSON.stringify(ref)}`}`);
    }
    // Profile fields, selections and bindings the importer drops; dead settings and passwords (secrets store) aren't losses.
    for (const warning of warnings) {
        if (warning.endsWith('; dropped') && !/unknown setting|no longer read|password/.test(warning)) say(`${handle}: unmapped ${warning.slice(0, -'; dropped'.length)}`);
    }
}

const handles = fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort() : [];
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by ${holders.join(', ')}; stop the server first`);
    process.exit(1);
}
/** @type {Record<string, number>} */
const counts = { missing: 0, differs: 0, unmapped: 0 };
let checked = 0;
const say = (/** @type {string} */ line) => {
    const kind = line.slice(line.indexOf(': ') + 2).split(' ')[0];
    counts[kind] = (counts[kind] ?? 0) + 1;
    console.log(line);
};
for (const handle of handles) {
    const root = path.join(dataRoot, handle);
    const upstream = readUpstream(path.join(root, FILES_ASIDE));
    if (!upstream) continue;
    checked++;
    // Opened without `userStore`, which resumes worldbuilding jobs (writes) and waits for them on close.
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, STORE_DIR));
    try {
        await check(handle, root, upstream, lib, say);
    } finally {
        await lib.close();
    }
}
console.log(`${checked} users: ${counts.missing} missing, ${counts.differs} differs, ${counts.unmapped} unmapped`);
