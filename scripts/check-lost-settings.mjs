#!/usr/bin/env node
// Read-only: per user folder, the upstream values set aside in settings.before-model/ that the user's settings no
// longer have. The expected model is `upstreamModel` of those originals; lines are:
//   missing <setting> (upstream <where>)       the importer drops a mapped value, or the store lost it since
//   differs <setting> <now> (upstream <where> <was>)
//   unmapped <where>                          an upstream value no setting holds
// Settings resolve at the user level, preset settings inside the stored preset `counterpartOf` finds. Values of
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
const { singlesOf } = await import('../src/settings-cascade.js');
const { sectionFile } = await import('../src/settings-model/presets.js');
const { assemble, lostLeaves, unitOfPath } = await import('../src/settings-model/settings-compat.js');
const { readUserModel } = await import('../src/settings-model/user-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { FILES_ASIDE } = await import('../src/settings-store.js');
const { BUNDLE_FOLDERS } = await import('../src/bundle-files.js');
const { pagePathsOf, settingAtPage, settingNames } = await import('../public/scripts/setting-schemas.js');
const { CONNECTION_SECRET } = await import('../public/scripts/settings.js');
const { PROFILE_HINT, SERVER_HINT, at, counterpartOf, inOurForms, isDefault, presetsOf, readUpstream, resolverOf, same, switchedKeys, upstreamOf } = await import('./lost-settings.mjs');

const SHORT = 60;
/** Imported as presets (logit bias and regex presets) and switches of them; compared as presets. */
const PRESET_PATHS = ['oai_settings.bias_presets', 'oai_settings.bias_preset_selected', 'extension_settings.regex_presets'];

/** @param {string} name @param {unknown} value */
function shown(name, value) {
    if (name === CONNECTION_SECRET.name) return value === undefined || value === '' ? '(none)' : '(set)';
    const text = typeof value === 'string' && value !== '' && !/[\s"]/.test(value) ? value : JSON.stringify(value) ?? 'undefined';
    return text.length > SHORT ? `${text.slice(0, SHORT)}…` : text;
}

/**
 * @param {string} handle
 * @param {string} root user folder
 * @param {any} lib
 * @param {(line: string) => void} say
 */
async function check(handle, root, lib, say) {
    const now = await readUserModel(lib, handle);
    if (!now) {
        say(`${handle}: missing settings model (upstream ${FILES_ASIDE})`);
        return;
    }
    const { upstream, was, hints, warnings, skipped } = /** @type {NonNullable<ReturnType<typeof upstreamOf>>} */ (upstreamOf(handle, root));
    const wasPresets = presetsOf(was);
    const nowPresets = presetsOf(now);
    const wasNames = new Map(wasPresets.map(p => [p.key, p.name]));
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
        if (hint.startsWith(SERVER_HINT)) return `textgenerationwebui_settings.server_urls.${hint.slice(SERVER_HINT.length)}`;
        if (hint.startsWith('preset:logit_bias:')) return `oai_settings.bias_presets.${hint.slice('preset:logit_bias:'.length)}`;
        return `preset ${JSON.stringify(wasNames.get(key) ?? key)}`;
    };
    /** Upstream's file key and value for a preset value, when the preset came from a section file. */
    const fileEntry = (/** @type {string} */ key, /** @type {string} */ name, /** @type {unknown} */ value) => {
        const section = Object.keys(BUNDLE_FOLDERS).find(s => (hints.get(key) ?? '').startsWith(`preset:${s}:`));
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
        if (PRESET_PATHS.some(p => dotted === p || dotted.startsWith(`${p}.`))) continue;
        let page = dotted;
        while (page.includes('.') && settingAtPage(page) === undefined) page = page.slice(0, page.lastIndexOf('.'));
        const name = settingAtPage(page);
        if (name === undefined) {
            if (unitOfPath(lost.path).kind === 'unknown') say(`${handle}: unmapped ${dotted}`);
            else say(`${handle}: missing ${dotted}`);
            continue;
        }
        if (reported.has(name)) continue;
        compare(name, resolveNow(name).value, page, at(ours, page));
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

    // Presets the import made, against their stored counterparts; switches compare the counterparts they name.
    const counterparts = new Map(wasPresets.map(preset => [preset.key, counterpartOf(preset, nowPresets, hints)]));
    for (const preset of wasPresets) {
        const found = counterparts.get(preset.key);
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
        const switches = switchedKeys(found);
        for (const key of switchedKeys(preset)) {
            if (!switches.includes(counterparts.get(key)?.key ?? key)) say(`${handle}: missing ${label}switch ${JSON.stringify(counterparts.get(key)?.name ?? wasNames.get(key) ?? key)} (upstream ${origin})`);
        }
    }

    const nowScripts = new Set(now.statements.regexScripts ?? []);
    for (const script of was.entities.filter(e => e.type === TYPE.regexScript)) {
        if (!nowScripts.has(script.key)) say(`${handle}: missing regex script ${JSON.stringify(script.values.scriptName ?? script.key)} (upstream extension_settings.regex)`);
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
    if (!readUpstream(path.join(root, FILES_ASIDE))) continue;
    checked++;
    // Opened without `userStore`, which resumes worldbuilding jobs (writes) and waits for them on close.
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, STORE_DIR));
    try {
        await check(handle, root, lib, say);
    } finally {
        await lib.close();
    }
}
console.log(`${checked} users: ${counts.missing} missing, ${counts.differs} differs, ${counts.unmapped} unmapped`);
