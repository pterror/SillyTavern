import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { serverDirectory } from './server-directory.js';
import { presetOf, presetsFromFiles } from './settings-model/presets.js';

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

/**
 * True if `file` equals the bundled file of the same section and name (key order aside): an upstream copy the user
 * never changed.
 * @param {string} section
 * @param {string} name
 * @param {unknown} file
 */
export function isBundledCopy(section, name, file) {
    const bundled = bundledFile(section, name);
    return bundled !== undefined && isDeepStrictEqual(bundled, file);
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
 * The bundled file's statements, converted as the upstream importer converts a folder file.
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
        statementsMemo.set(id, presetOf(made.drafts[0]).statements);
    }
    return structuredClone(statementsMemo.get(id));
}
