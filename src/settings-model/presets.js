import { TYPE } from '../library-codes.js';
import { presetLengthKeys } from '../../public/scripts/preset-file-keys.js';
import { settingsToUpdate } from '../../public/scripts/chat-completion-defaults.js';
import { draft } from './entity-draft.js';
import { onAspect, presetId, singles, singlesOf } from '../settings-cascade.js';
import { schemaOf, settingAtPage, settingNames } from '../../public/scripts/setting-schemas.js';
import { migrateInstructModeSettings } from '../../public/scripts/formatting-template-fields.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './story-string.js';
import { foldedCcFile, unfoldedCcFile } from './merged-prompts.js';
import { fileOfTemplate, templateOfFile } from '../instruct-template-format.js';

/**
 * The sections of settings upstream keeps in files of their own, each a folder of presets of one kind: a setting a
 * section's files hold under a key of its own has the section among its `sections` and the key as its `file`; the
 * response and context lengths of the text presets and the connection a chat completion preset holds are told apart
 * by their keys (`lengthsOf`).
 */
export const SECTIONS = Object.freeze([
    'preset.openai', 'preset.textgenerationwebui', 'preset.novel', 'preset.kobold',
    'template.instruct', 'template.context', 'template.sysprompt', 'template.reasoning', 'theme',
]);

/** Told apart by these when files of several sections have a name; upstream's names of its preset kinds. */
export const SECTION_LABELS = Object.freeze({
    'preset.openai': 'Chat Completion', 'preset.textgenerationwebui': 'Text Completion', 'preset.novel': 'NovelAI',
    'preset.kobold': 'KoboldAI', 'template.instruct': 'Instruct', 'template.context': 'Context',
    'template.sysprompt': 'System Prompt', 'template.reasoning': 'Reasoning', theme: 'Theme',
});

/** On a preset's entity: its statements, in the order they are read (`Statement[]`). */
const STATEMENTS = 'statements';

/**
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {import('../settings-cascade.js').Statement} Statement
 * @typedef {{ key: string, name: string, statements: Statement[] }} Preset
 */

/**
 * @param {string} key
 * @param {string} name
 * @param {Statement[]} statements
 * @returns {EntityDraft}
 */
export function presetDraft(key, name, statements) {
    return draft(TYPE.preset, key, { name, [STATEMENTS]: statements.filter(statement => statement.value !== undefined) });
}

/**
 * @param {EntityDraft} stored
 * @returns {Preset}
 */
export function presetOf(stored) {
    const statements = stored.values[STATEMENTS];
    return { key: stored.key, name: typeof stored.values.name === 'string' ? stored.values.name : stored.key, statements: Array.isArray(statements) ? statements : [] };
}

/**
 * The statement switching a preset on (or off) for every setting.
 * @param {string} key
 * @param {boolean} [on]
 * @returns {Statement}
 */
export const switchStatement = (key, on = true) => ({ set: true, aspect: onAspect(presetId(key)), value: on });

const CC_CONNECTION = Object.freeze(Object.fromEntries(Object.entries(settingsToUpdate)
    .filter(([, [, , , isConnection]]) => isConnection)
    .map(([presetKey, [, settingKey]]) => [presetKey, settingAtPage(`oai_settings.${settingKey}`) ?? `oai_settings.${settingKey}`])));

/** The setting a section's files hold under a key, by section and key. @type {Map<string, Map<string, string>>} */
const BY_FILE_KEY = new Map();
for (const name of settingNames()) {
    const { file, sections = [] } = schemaOf(name) ?? {};
    if (file === undefined) continue;
    for (const section of sections) BY_FILE_KEY.set(section, (BY_FILE_KEY.get(section) ?? new Map()).set(file, name));
}

/**
 * Whether a section's files hold a setting under a key of its own.
 * @param {string} section
 * @param {string} field
 */
function ofSection(section, field) {
    const meta = schemaOf(field);
    return meta?.file !== undefined && (meta.sections ?? []).includes(section);
}

/**
 * The keys of a section's file that are settings of their own, and the settings.
 * @param {string} section
 */
const lengthsOf = (section, /** @type {Record<string, unknown> | undefined} */ file) =>
    section === 'preset.openai' ? CC_CONNECTION : section.startsWith('preset.') ? presetLengthKeys(section, file) : {};

/**
 * An instruct template file with upstream's older keys renamed as its page does (`migrateInstructModeSettings`):
 * `separator_sequence` is `output_suffix`, `names` and `names_force_groups` are `names_behavior`. Keys the file
 * doesn't hold aren't given defaults.
 * @param {Record<string, unknown>} file
 * @returns {Record<string, unknown>}
 */
export function instructFile(file) {
    const migrated = structuredClone(file);
    migrateInstructModeSettings(migrated);
    const held = new Set(Object.keys(file));
    if (held.has('separator_sequence')) held.add('output_suffix');
    if (held.has('names') || held.has('names_force_groups')) held.add('names_behavior');
    return Object.fromEntries(Object.entries(migrated).filter(([key]) => held.has(key)));
}

/** Keys of upstream's files whose settings were removed, as no code read them: left out without a word. */
const REMOVED_FILE_KEYS = Object.freeze(['extensions', 'trim_sentences', 'single_line']);

/**
 * A section's file as the settings it states; its name is the preset's. A key naming no setting (none the schema
 * has) is left out.
 * @param {string} section
 * @param {Record<string, unknown>} file
 * @param {(key: string) => void} [leftOut] told each key left out
 * @returns {Record<string, unknown>}
 */
export function sectionStatements(section, file, leftOut = () => {}) {
    const lengths = lengthsOf(section, file);
    const folded = section === 'preset.openai' ? foldedCcFile(file) : { file: section === 'template.instruct' ? templateOfFile(file) : file, settings: {} };
    /** @type {Record<string, unknown>} */
    const out = { ...folded.settings };
    for (const [key, value] of Object.entries(folded.file)) {
        if (key === 'name' || REMOVED_FILE_KEYS.includes(key)) continue;
        const setting = lengths[key] ?? BY_FILE_KEY.get(section)?.get(key);
        if (setting === undefined || schemaOf(setting) === undefined) leftOut(key);
        else out[setting] = value;
    }
    // Upstream's KoboldAI choice was its own settings or a preset, never both: a preset of its turns them off.
    if (section === 'preset.kobold') out['kobold/gui_settings'] = false;
    return out;
}

/**
 * The settings of a section a preset states, as the section's file.
 * @param {string} section
 * @param {Record<string, unknown>} overrides
 * @returns {Record<string, unknown>}
 */
export function sectionFile(section, overrides) {
    /** @type {Record<string, unknown>} */
    const file = {};
    for (const [field, value] of Object.entries(overrides)) if (ofSection(section, field)) file[/** @type {string} */ (schemaOf(field)?.file)] = value;
    for (const [key, setting] of Object.entries(lengthsOf(section, file))) if (Object.hasOwn(overrides, setting)) file[key] = overrides[setting];
    if (section === 'template.instruct') return fileOfTemplate(file);
    return section === 'preset.openai' ? unfoldedCcFile(file, overrides) : file;
}

/**
 * The settings of a section: those its files hold under keys of their own, and the lengths of a text preset's or the
 * connection of a chat completion preset's.
 * @param {string} section
 * @param {string} field
 */
export function inSection(section, field) {
    if (ofSection(section, field)) return true;
    return Object.values(lengthsOf(section, undefined)).includes(field);
}

/**
 * Whether a preset holds settings of a section; the settings of their own alone don't make a preset one of a section's.
 * @param {string} section
 * @param {Record<string, unknown>} overrides the settings the preset gives a value of alone (`singlesOf`)
 * @returns {boolean}
 */
export function holdsSection(section, overrides) {
    return Object.keys(overrides).some(field => ofSection(section, field));
}


/**
 * The presets settings are read with, and how settings name them. No two presets have the same name.
 * @typedef {object} Presets
 * @property {(key: string) => Statement[] | undefined} statements
 * @property {(key: string) => Record<string, unknown> | undefined} values the settings the preset gives a value of alone
 * @property {(section: string, name: string) => string | undefined} named the key of the preset holding a section's
 *   settings a section's selection names: for the app's own settings a preset's name, for upstream's a file's
 * @property {(name: string) => boolean} has whether a preset has the name
 * @property {() => string[]} keys every preset's key
 */

/**
 * @param {EntityDraft[]} entities
 * @returns {Presets}
 */
export function presetsIn(entities) {
    const all = entities.filter(e => e.type === TYPE.preset).map(preset => ({ ...presetOf(preset), values: singlesOf(presetOf(preset)) }));
    const byKey = new Map(all.map(p => [p.key, p]));
    return {
        statements: key => byKey.get(key)?.statements,
        values: key => byKey.get(key)?.values,
        named: (section, name) => all.find(p => p.name === name && holdsSection(section, p.values))?.key,
        has: name => all.some(p => p.name === name),
        keys: () => all.map(p => p.key),
    };
}

/**
 * Upstream's preset files as presets, one each, named as its file; a name files of several sections have, or a preset
 * has, is followed by the section's label, and by a number if that is taken too.
 * @param {(section: string) => { name: string, file: Record<string, any> }[]} list each section's files
 * @param {(hint: string) => string} newKey
 * @param {Set<string>} [taken] the names of the presets there are
 * @returns {{ drafts: EntityDraft[], presets: Presets, warnings: string[] }}
 */
export function presetsFromFiles(list, newKey, taken = new Set()) {
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {string[]} */
    const warnings = [];
    const files = SECTIONS.flatMap(section => list(section).map(({ name, file }) => ({ section, name, file })));
    /** @type {Map<string, number>} */
    const count = new Map([...taken].map(name => [name, 1]));
    for (const { name } of files) count.set(name, (count.get(name) ?? 0) + 1);
    const used = new Set(taken);
    /** @type {Map<string, string>} */
    const byFile = new Map();
    for (const { section, name, file } of files) {
        let read = file;
        if (section === 'template.context') {
            const { context, unconverted } = contextWithStoryPrompts(file);
            warnings.push(...unconvertedWarnings(`context template ${JSON.stringify(name)}`, unconverted));
            read = context;
        }
        if (section === 'template.instruct') read = instructFile(file);
        const base = /** @type {number} */ (count.get(name)) > 1 ? `${name} (${SECTION_LABELS[section]})` : name;
        let unique = base;
        for (let n = 2; used.has(unique); n++) unique = `${base} ${n}`;
        used.add(unique);
        const key = newKey(`preset:${section}:${name}`);
        byFile.set(`${section}/${name}`, key);
        drafts.push(presetDraft(key, unique, singles(sectionStatements(section, read, leftOut => warnings.push(`${SECTION_LABELS[section]} preset ${JSON.stringify(name)}: ${JSON.stringify(leftOut)} isn't a setting this app knows; left out`)))));
    }
    const presets = presetsIn(drafts);
    return {
        drafts,
        presets: { ...presets, named: (section, name) => byFile.get(`${section}/${name}`) ?? presets.named(section, name) },
        warnings,
    };
}
