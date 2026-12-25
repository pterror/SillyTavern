import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { serverDirectory } from './server-directory.js';
import { contentHash } from './content-hash.js';
import { SECTION_LABELS, holdsSection, presetDraft, presetOf, presetsFromFiles, presetsIn } from './settings-model/presets.js';
import { singles, singlesOf } from './settings-cascade.js';
import { schemaOf, settingNames } from '../public/scripts/setting-schemas.js';
import { fileKeyOf } from './settings-model/upstream-files.js';
import { PROMPT_LAYOUT } from '../public/scripts/settings.js';

/** `default/content/index.json` type of the bundled files of each preset section (`SECTIONS`). */
export const BUNDLED_TYPES = Object.freeze({
    'preset.openai': 'openai_preset', 'preset.textgenerationwebui': 'textgen_preset', 'preset.novel': 'novel_preset',
    'preset.kobold': 'kobold_preset', 'template.instruct': 'instruct', 'template.context': 'context',
    'template.sysprompt': 'sysprompt', 'template.reasoning': 'reasoning', theme: 'theme',
});

/**
 * A bundled preset file. `name` is the file name without `.json`, as upstream named presets.
 * @typedef {{ section: string, name: string, file: Record<string, any> }} BundledPreset
 */

/** @type {BundledPreset[] | null} read once: the bundle changes only with the install */
let catalog = null;

/**
 * Bundled preset and theme files, in `index.json` order. Read-only: nothing writes them to a user's folders or store.
 * @returns {readonly BundledPreset[]}
 */
export function bundledPresets() {
    if (catalog) return catalog;
    const content = path.join(serverDirectory, 'default/content');
    /** @type {Map<string, string>} */
    const sectionOf = new Map(Object.entries(BUNDLED_TYPES).map(([section, type]) => [type, section]));
    /** @type {{ filename: string, type: string }[]} */
    const index = JSON.parse(fs.readFileSync(path.join(content, 'index.json'), 'utf8'));
    catalog = index.flatMap(({ filename, type }) => {
        const section = sectionOf.get(type);
        if (section === undefined) return [];
        try {
            return [{ section, name: path.parse(filename).name, file: JSON.parse(fs.readFileSync(path.join(content, filename), 'utf8')) }];
        } catch (error) {
            console.warn(`[bundledPresets] ${filename}: ${error}`);
            return [];
        }
    });
    return catalog;
}

/**
 * @param {string} section
 * @param {string} name
 * @returns {Record<string, any> | undefined}
 */
export function bundledFile(section, name) {
    return bundledPresets().find(p => p.section === section && p.name === name)?.file;
}

/** @type {Record<string, string[]> | null} `contentHash`es by `bundledId`; scripts/bundled-preset-history.mjs writes it */
let history = null;

/**
 * True if `file` equals, key order aside, the bundled file of the same section and name or any version the bundle
 * has had of it (deleted files included): an upstream copy the user never changed.
 * @param {string} section
 * @param {string} name
 * @param {unknown} file
 */
export function isBundledCopy(section, name, file) {
    const bundled = bundledFile(section, name);
    if (bundled !== undefined && isDeepStrictEqual(bundled, file)) return true;
    history ??= JSON.parse(fs.readFileSync(new URL('./bundled-preset-history.json', import.meta.url), 'utf8'));
    return history?.[bundledId(section, name)]?.includes(contentHash(file)) ?? false;
}

/** Id of a bundled preset for clients: `<section>/<name>`; names can't hold `/`. */
export const bundledId = (/** @type {string} */ section, /** @type {string} */ name) => `${section}/${name}`;

/**
 * @param {string} id `bundledId`
 * @returns {BundledPreset | undefined}
 */
export function bundledOfId(id) {
    const slash = id.indexOf('/');
    return slash === -1 ? undefined : bundledPresets().find(p => p.section === id.slice(0, slash) && p.name === id.slice(slash + 1));
}

/** @type {Map<string, import('./settings-cascade.js').Statement[]>} */
const statementsMemo = new Map();

/**
 * Values of every setting stored in `section`'s files that `values` leaves out: a `defaultFrom` setting takes the
 * value it stands in for, others their default. Stating them all lets a preset override every value of the section
 * a lower level (the model's) gives.
 * @param {string} section
 * @param {Record<string, unknown>} values
 * @returns {Record<string, unknown>}
 */
function leftOut(section, values) {
    /** @type {Record<string, unknown>} */
    const out = {};
    const valueOf = (/** @type {string} */ name, /** @type {string[]} */ seen) => {
        if (Object.hasOwn(values, name)) return values[name];
        const meta = schemaOf(name);
        if (typeof meta?.defaultFrom === 'string' && !seen.includes(meta.defaultFrom)) return valueOf(meta.defaultFrom, [name, ...seen]);
        return structuredClone(meta?.default);
    };
    for (const name of settingNames()) {
        // The model gives no layout, so there is none to override.
        if (fileKeyOf(section, name) === undefined || Object.hasOwn(values, name) || name === PROMPT_LAYOUT.name) continue;
        const value = valueOf(name, []);
        if (value !== undefined) out[name] = value;
    }
    return out;
}

/**
 * The bundled file's statements, converted as the upstream importer converts a folder file, plus `leftOut`: every
 * other setting of the section.
 * @param {string} section
 * @param {string} name
 * @returns {import('./settings-cascade.js').Statement[] | undefined} a fresh copy
 */
export function bundledStatements(section, name) {
    const id = bundledId(section, name);
    if (!statementsMemo.has(id)) {
        const file = bundledFile(section, name);
        if (file === undefined) return undefined;
        const made = presetsFromFiles(s => (s === section ? [{ name, file }] : []), hint => hint);
        const { statements } = presetOf(made.drafts[0]);
        statementsMemo.set(id, [...statements, ...singles(leftOut(section, singlesOf({ statements })))]);
    }
    return structuredClone(statementsMemo.get(id));
}

/**
 * `presets`, plus a stored preset made of a bundled file the first time a lookup names one `presets` lacks; the
 * importer links (switches on) what it looks up. Same-named templates of different kinds share one preset, as
 * upstream picked them together. A name a preset already has gets the kind's label (`SECTION_LABELS`).
 * @param {import('./settings-model/presets.js').Presets} presets
 * @param {(hint: string) => string} newKey
 * @returns {{ presets: import('./settings-model/presets.js').Presets, drafts: import('./settings-model/entity-draft.js').EntityDraft[] }}
 *   `drafts`: the presets made, in the order first looked up
 */
export function withBundledPresets(presets, newKey) {
    /** @type {import('./settings-model/entity-draft.js').EntityDraft[]} */
    const drafts = [];
    /** @type {Map<string, string>} preset key by `bundledId` */
    const made = new Map();
    /** @type {Map<string, number>} index in `drafts` of the template preset made of templates named so */
    const templates = new Map();
    const taken = (/** @type {string} */ name) => presets.has(name) || drafts.some(d => presetOf(d).name === name);
    const make = (/** @type {string} */ section, /** @type {string} */ name) => {
        const id = bundledId(section, name);
        if (made.has(id)) return made.get(id);
        const statements = bundledStatements(section, name);
        if (statements === undefined) return undefined;
        const template = section.startsWith('template.');
        const at = template ? templates.get(name) ?? -1 : -1;
        if (at !== -1 && !holdsSection(section, singlesOf(presetOf(drafts[at])))) {
            const { key, name: named, statements: had } = presetOf(drafts[at]);
            drafts[at] = presetDraft(key, named, [...had, ...statements]);
            made.set(id, key);
            return key;
        }
        const base = taken(name) ? `${name} (${SECTION_LABELS[section]})` : name;
        let unique = base;
        for (let n = 2; taken(unique); n++) unique = `${base} ${n}`;
        const key = newKey(`preset:bundled:${id}`);
        if (template && at === -1) templates.set(name, drafts.length);
        drafts.push(presetDraft(key, unique, statements));
        made.set(id, key);
        return key;
    };
    const ours = () => presetsIn(drafts);
    return {
        drafts,
        presets: {
            statements: key => presets.statements(key) ?? ours().statements(key),
            values: key => presets.values(key) ?? ours().values(key),
            named: (section, name) => presets.named(section, name) ?? make(section, name),
            has: name => taken(name),
            keys: () => [...presets.keys(), ...ours().keys()],
        },
    };
}
