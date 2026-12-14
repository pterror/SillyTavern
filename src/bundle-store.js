import crypto from 'node:crypto';

import sanitize from 'sanitize-filename';

import { settingsDocumentOf } from './settings-documents.js';
import { deleteBundleFile, listBundleFiles, readBundleFile, renameBundleFile, writeBundleFile } from './bundle-files.js';
import { SECTIONS, holdsSection, inSection, sectionFile, sectionStatements } from './settings-model/presets.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './settings-model/story-string.js';

// A section's presets, as upstream's files of the section: the settings of the section a preset states, named by the
// preset. Before the user's settings are a model, the files themselves.

/**
 * @param {unknown} name
 */
function safeName(name) {
    return typeof name === 'string' ? sanitize(name) : '';
}

/**
 * Whether a section's files hold their name.
 * @param {string} section
 */
const holdsName = section => section.startsWith('template.') || section === 'theme';

/**
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {string} section
 * @param {string} name
 */
function presetOfSection(document, section, name) {
    return document.presets().find(p => p.name === name && holdsSection(section, p.overrides));
}

/**
 * @param {string} section
 * @param {import('./settings-model/presets.js').Preset} preset
 */
function fileOf(section, preset) {
    return { ...(holdsName(section) ? { name: preset.name } : {}), ...sectionFile(section, preset.overrides) };
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} group
 * @param {unknown} name
 * @returns {Promise<Record<string, any> | null>}
 */
export async function readBundle(directories, group, name) {
    const document = settingsDocumentOf(directories);
    if (!document) return readBundleFile(directories, group, name);
    const preset = presetOfSection(document, group, safeName(name));
    return preset ? fileOf(group, preset) : null;
}

/**
 * Writes a section's settings into the preset of the section with the name, else into a new preset; the preset's
 * other settings stay.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} group
 * @param {unknown} name
 * @param {unknown} content
 * @param {string[]} [warnings] gets what of the content couldn't be imported
 * @returns {Promise<string | undefined>}
 */
export async function writeBundle(directories, group, name, content, warnings = []) {
    const document = settingsDocumentOf(directories);
    if (!document) return writeBundleFile(directories, group, name, content);
    const safe = safeName(name);
    if (!safe || !content || typeof content !== 'object' || !SECTIONS.includes(group)) return undefined;
    let file = /** @type {Record<string, any>} */ (content);
    if (group === 'template.context') {
        const { context, unconverted } = contextWithStoryPrompts(file);
        warnings.push(...unconvertedWarnings(`context template ${JSON.stringify(safe)}`, unconverted));
        file = context;
    }
    const preset = presetOfSection(document, group, safe);
    const kept = Object.fromEntries(Object.entries(preset?.overrides ?? {}).filter(([field]) => !inSection(group, field)));
    await document.writePresets({ put: [{ key: preset?.key ?? crypto.randomUUID(), name: safe, overrides: { ...kept, ...sectionStatements(group, file) } }] });
    return safe;
}

/**
 * Takes a section's settings out of the preset of the section with the name, and the preset with them when it states
 * nothing else.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} group
 * @param {unknown} name
 * @returns {Promise<boolean>}
 */
export async function deleteBundle(directories, group, name) {
    const document = settingsDocumentOf(directories);
    if (!document) return deleteBundleFile(directories, group, name);
    const preset = presetOfSection(document, group, safeName(name));
    if (!preset) return false;
    const kept = Object.fromEntries(Object.entries(preset.overrides).filter(([field]) => !inSection(group, field)));
    await document.writePresets(Object.keys(kept).length ? { put: [{ ...preset, overrides: kept }] } : { delete: [preset.key] });
    return true;
}

/**
 * Renames the preset of the section with the name; a name is taken when a preset holding any of its sections has it.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} group
 * @param {unknown} name
 * @param {unknown} newName
 * @returns {Promise<'renamed' | 'missing' | 'taken' | 'invalid'>}
 */
export async function renameBundle(directories, group, name, newName) {
    const document = settingsDocumentOf(directories);
    if (!document) return renameBundleFile(directories, group, name, newName);
    const [from, to] = [safeName(name), safeName(newName)];
    if (!from || !to || !SECTIONS.includes(group)) return 'invalid';
    const preset = presetOfSection(document, group, from);
    if (!preset) return 'missing';
    const sections = SECTIONS.filter(section => holdsSection(section, preset.overrides));
    if (document.presets().some(p => p.key !== preset.key && p.name === to && sections.some(section => holdsSection(section, p.overrides)))) return 'taken';
    await document.writePresets({ put: [{ ...preset, name: to }] });
    return 'renamed';
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} group
 * @param {{ order?: 'locale' | 'code' }} [options]
 * @returns {Promise<{ name: string, text: string, file: any }[]>}
 */
export async function listBundles(directories, group, { order = 'code' } = {}) {
    const document = settingsDocumentOf(directories);
    if (!document) return listBundleFiles(directories, group, { order });
    const presets = document.presets().filter(p => holdsSection(group, p.overrides));
    presets.sort(order === 'locale' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return presets.map(preset => {
        const file = fileOf(group, preset);
        return { name: preset.name, text: JSON.stringify(file, null, 4), file };
    });
}
