import crypto from 'node:crypto';

import sanitize from 'sanitize-filename';

import { settingsDocumentOf } from './settings-documents.js';
import { deleteBundleFile, listBundleFiles, readBundleFile, writeBundleFile } from './bundle-files.js';
import { CC_BIAS_KEY, SECTIONS, biasPresetNamed, biasSwitches, holdsSection, inSection, instructFile, isBiasPreset, ofOtherSection, sectionFile, sectionStatements, withBiasChoice } from './settings-model/presets.js';
import { storyWarnings } from './settings-model/story-string.js';
import { changed, singleOf, singlesOf } from './settings-cascade.js';

// Serves section presets in upstream's file format, built from the settings document; falls back to the files
// themselves until the user's settings are converted.

/**
 * @param {unknown} name
 */
function safeName(name) {
    return typeof name === 'string' ? sanitize(name) : '';
}

/**
 * @param {string} group
 */
const managed = group => SECTIONS.includes(group);

/**
 * Whether a section's files include their `name`.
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
 * A preset as a section file; `preset.openai` files also name the logit bias preset they enable (`CC_BIAS_KEY`).
 * @param {string} section
 * @param {import('./settings-model/presets.js').Preset} preset
 * @param {import('./settings-model/presets.js').Preset[]} presets
 */
function fileOf(section, preset, presets) {
    const file = { ...(holdsName(section) ? { name: preset.name } : {}), ...sectionFile(section, singlesOf(preset)) };
    const [bias] = section === 'preset.openai' ? biasSwitches(preset.statements, presets) : [];
    const biasName = presets.find(p => p.key === bias)?.name;
    return biasName === undefined ? file : { ...file, [CC_BIAS_KEY]: biasName };
}

/**
 * `statements` minus single-setting statements in section `group`, unless they are another section's as well.
 * @param {import('./settings-cascade.js').Statement[]} statements
 * @param {string} group
 */
function withoutSection(statements, group) {
    const overrides = singlesOf({ statements });
    return statements.filter((statement) => {
        const field = singleOf(statement);
        return field === undefined || !inSection(group, field) || ofOtherSection(group, field, overrides);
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
    return preset ? fileOf(group, preset, document.presets()) : null;
}

/**
 * Replaces section `group`'s settings in the preset named `name` (created if missing); other settings are kept.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} group
 * @param {unknown} name
 * @param {unknown} content
 * @param {string[]} [warnings] receives skipped parts of `content`
 * @returns {Promise<string | undefined>}
 */
export async function writeBundle(directories, group, name, content, warnings = []) {
    const document = settingsDocumentOf(directories);
    if (!document) return writeBundleFile(directories, group, name, content);
    const safe = safeName(name);
    if (!safe || !content || typeof content !== 'object' || !managed(group)) return undefined;
    const given = /** @type {Record<string, any>} */ (content);
    const file = group === 'template.instruct' ? instructFile(given) : given;
    const presets = document.presets();
    const preset = presets.find(p => p.name === safe);
    const set = sectionStatements(
        group, file, key => warnings.push(`unknown setting ${JSON.stringify(key)}; skipped`),
        lost => warnings.push(...storyWarnings(`${group === 'preset.openai' ? 'preset' : 'context template'} ${JSON.stringify(safe)}`, [lost])),
    );
    let statements = changed(withoutSection(preset?.statements ?? [], group), { set });
    if (group === 'preset.openai') {
        const bias = presets.filter(isBiasPreset).map(p => p.key);
        statements = withBiasChoice(statements, file, name => biasPresetNamed(presets, name), bias, name => warnings.push(`no logit bias preset ${JSON.stringify(name)}; choice skipped`));
    }
    await document.writePresets({ put: [{ key: preset?.key ?? crypto.randomUUID(), name: safe, statements }] });
    return safe;
}

/**
 * Removes section `group`'s settings from preset `name`; deletes the preset if nothing else is left.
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
    const kept = withoutSection(preset.statements, group);
    await document.writePresets(kept.length ? { put: [{ ...preset, statements: kept }] } : { delete: [preset.key] });
    return true;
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
    const all = document.presets();
    const presets = all.filter(p => holdsSection(group, singlesOf(p)));
    presets.sort(order === 'locale' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return presets.map(preset => {
        const file = fileOf(group, preset, all);
        return { name: preset.name, text: JSON.stringify(file, null, 4), file };
    });
}
