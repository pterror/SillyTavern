import crypto from 'node:crypto';

import sanitize from 'sanitize-filename';

import { settingsDocumentOf } from './settings-documents.js';
import { deleteBundleFile, listBundleFiles, readBundleFile, renameBundleFile, writeBundleFile } from './bundle-files.js';
import { CONNECTION, SECTIONS, holdsSection, inSection, instructFile, sectionFile, sectionStatements } from './settings-model/presets.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './settings-model/story-string.js';
import { changed, singleOf, singlesOf } from './settings-cascade.js';

// A section's presets, as upstream's files of the section: the settings of the section a preset states, named by the
// preset. Before the user's settings are a model, the files themselves.

/**
 * @param {unknown} name
 */
function safeName(name) {
    return typeof name === 'string' ? sanitize(name) : '';
}

/**
 * Whether a group is managed here: a section, or the connection profiles, whose files are their connection settings
 * named without `connection/`.
 * @param {string} group
 */
const managed = group => SECTIONS.includes(group) || group === CONNECTION;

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
    return document.presets().find(p => p.name === name && holdsSection(section, singlesOf(p)));
}

/**
 * @param {string} section
 * @param {import('./settings-model/presets.js').Preset} preset
 */
function fileOf(section, preset) {
    return { ...(holdsName(section) ? { name: preset.name } : {}), ...sectionFile(section, singlesOf(preset)) };
}

/**
 * A preset's statements but those of a section's settings, each alone.
 * @param {import('./settings-cascade.js').Statement[]} statements
 * @param {string} group
 */
function withoutSection(statements, group) {
    return statements.filter((statement) => {
        const field = singleOf(statement);
        return field === undefined || !inSection(group, field);
    });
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
 * Writes a section's settings into the preset with the name, which then holds them if it didn't, else into a new
 * preset; the preset's other settings stay.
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
    if (!safe || !content || typeof content !== 'object' || !managed(group)) return undefined;
    let file = /** @type {Record<string, any>} */ (content);
    if (group === 'template.context') {
        const { context, unconverted } = contextWithStoryPrompts(file);
        warnings.push(...unconvertedWarnings(`context template ${JSON.stringify(safe)}`, unconverted));
        file = context;
    }
    if (group === 'template.instruct') file = instructFile(file);
    const preset = document.presets().find(p => p.name === safe);
    // A preset holding a section's settings would hold the connection without being a profile.
    if (group === CONNECTION && preset && SECTIONS.some(section => holdsSection(section, singlesOf(preset)))) return undefined;
    const statements = changed(withoutSection(preset?.statements ?? [], group), { set: sectionStatements(group, file, key => warnings.push(`${JSON.stringify(key)} isn't a setting this app knows; left out`)) });
    await document.writePresets({ put: [{ key: preset?.key ?? crypto.randomUUID(), name: safe, statements }] });
    return safe;
}

/**
 * Takes a section's settings out of the preset of the section with the name, and the preset with them when it states
 * nothing else; a profile goes whole.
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
    const kept = group === CONNECTION ? [] : withoutSection(preset.statements, group);
    await document.writePresets(kept.length ? { put: [{ ...preset, statements: kept }] } : { delete: [preset.key] });
    return true;
}

/**
 * Renames the preset of the section with the name; no two presets have a name.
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
    if (!from || !to || !managed(group)) return 'invalid';
    const preset = presetOfSection(document, group, from);
    if (!preset) return 'missing';
    if (document.presets().some(p => p.key !== preset.key && p.name === to)) return 'taken';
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
    const presets = document.presets().filter(p => holdsSection(group, singlesOf(p)));
    presets.sort(order === 'locale' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return presets.map(preset => {
        const file = fileOf(group, preset);
        return { name: preset.name, text: JSON.stringify(file, null, 4), file };
    });
}
