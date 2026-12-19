import { TYPE } from '../library-codes.js';
import { presetLengthKeys } from '../../public/scripts/preset-file-keys.js';
import { CONNECTION_PRESET_KEYS } from '../../public/scripts/chat-completion-defaults.js';
import { draft } from './entity-draft.js';
import { onAspect, presetId, singles, singlesOf, switchesOf } from '../settings-cascade.js';
import { schemaOf, settingNames } from '../../public/scripts/setting-schemas.js';
import { migrateInstructModeSettings } from '../../public/scripts/formatting-template-fields.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './story-string.js';
import { foldedCcFile, unfoldedCcFile } from './merged-prompts.js';
import { fileOfTemplate, templateOfFile } from '../instruct-template-format.js';
import { CHAT_LOGIT_BIAS, KOBOLD_GUI_SETTINGS } from '../../public/scripts/settings.js';
import { valueFromUpstream, valueToUpstream } from '../../public/scripts/upstream-values.js';

/**
 * The sections of settings upstream keeps in files of their own, each a folder of presets of one kind: a setting a
 * section's files hold under a key of its own has the section among its `sections` and the key as its `file`; the
 * response and context lengths of the text presets are told apart by their keys (`lengthsOf`). A chat completion
 * preset file's connection is left out: a connection is a preset of its own.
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

/** The key of upstream's chat completion files naming the logit bias list the preset switches to. */
export const CC_BIAS_KEY = 'bias_preset_selected';

/** What tells a logit bias preset made from upstream's list apart from another preset with the list's name. */
export const BIAS_SUFFIX = ' (Logit Bias)';

/**
 * Whether a preset is a logit bias list: it states the logit bias alone.
 * @param {{ statements: Statement[] }} preset
 */
export function isBiasPreset(preset) {
    const stated = Object.keys(singlesOf(preset));
    return stated.length === 1 && stated[0] === CHAT_LOGIT_BIAS.name;
}

/**
 * The key of the logit bias preset a name of upstream's list names: the one with the name, else the one told apart
 * from another preset by `BIAS_SUFFIX`.
 * @param {Preset[]} presets
 * @param {string} name
 * @returns {string | undefined}
 */
export function biasPresetNamed(presets, name) {
    const bias = presets.filter(isBiasPreset);
    return (bias.find(p => p.name === name) ?? bias.find(p => p.name === `${name}${BIAS_SUFFIX}`))?.key;
}

/**
 * The logit bias presets a preset's statements switch on, by key, in the order read.
 * @param {Statement[]} statements
 * @param {Preset[]} presets
 * @returns {string[]}
 */
export function biasSwitches(statements, presets) {
    const bias = new Set(presets.filter(isBiasPreset).map(p => p.key));
    return Object.entries(switchesOf({ statements })).flatMap(([id, on]) => {
        const key = id.slice(presetId('').length);
        return on && id.startsWith(presetId('')) && bias.has(key) ? [key] : [];
    });
}

/**
 * A chat completion preset's statements with its switch of a logit bias preset that of the file's choice of one: none
 * when the file chooses none, and the file's choice left out (`unknown`) when no logit bias preset has its name; a
 * file without the key leaves the statements as they are, as upstream left its choice when loading such a file.
 * @param {Statement[]} statements
 * @param {Record<string, unknown>} file
 * @param {(name: string) => string | undefined} keyOf the key of the logit bias preset a name of upstream's list names
 * @param {string[]} [bias] the keys of the logit bias presets, whose switches the statements had are taken out
 * @param {(name: string) => void} [unknown]
 * @returns {Statement[]}
 */
export function withBiasChoice(statements, file, keyOf, bias = [], unknown = () => {}) {
    if (!Object.hasOwn(file, CC_BIAS_KEY)) return statements;
    const switched = new Set(bias.map(key => onAspect(presetId(key))));
    const others = statements.filter(statement => statement.set !== true || !switched.has(statement.aspect));
    const choice = file[CC_BIAS_KEY];
    if (typeof choice !== 'string' || choice === '') return others;
    const key = keyOf(choice);
    if (key === undefined) {
        unknown(choice);
        return others;
    }
    return [switchStatement(key), ...others];
}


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
    section.startsWith('preset.') && section !== 'preset.openai' ? presetLengthKeys(section, file) : {};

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
const REMOVED_FILE_KEYS = Object.freeze(['extensions', 'trim_sentences']);

/**
 * A section's file as the settings it states, each value in our form (`valueFromUpstream`); its name is the preset's.
 * A key naming no setting (none the schema has) is left out.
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
        // A chat completion file's choice of a logit bias list is a switch of a preset (`withBiasChoice`).
        if (key === 'name' || REMOVED_FILE_KEYS.includes(key) || (section === 'preset.openai' && (CONNECTION_PRESET_KEYS.includes(key) || key === CC_BIAS_KEY))) continue;
        const setting = lengths[key] ?? BY_FILE_KEY.get(section)?.get(key);
        if (setting === undefined || schemaOf(setting) === undefined) leftOut(key);
        else out[setting] = valueFromUpstream(setting, value);
    }
    // Upstream's KoboldAI choice was its own settings or a preset, never both: a preset of its turns them off.
    if (section === 'preset.kobold') out[KOBOLD_GUI_SETTINGS.name] = false;
    return out;
}

/**
 * The settings of a section a preset states, as the section's file, each value in upstream's form.
 * @param {string} section
 * @param {Record<string, unknown>} overrides
 * @returns {Record<string, unknown>}
 */
export function sectionFile(section, overrides) {
    /** @type {Record<string, unknown>} */
    const file = {};
    for (const [field, value] of Object.entries(overrides)) if (ofSection(section, field)) file[/** @type {string} */ (schemaOf(field)?.file)] = valueToUpstream(field, value);
    for (const [key, setting] of Object.entries(lengthsOf(section, file))) if (Object.hasOwn(overrides, setting)) file[key] = overrides[setting];
    if (section === 'template.instruct') return fileOfTemplate(file);
    return section === 'preset.openai' ? unfoldedCcFile(file, overrides) : file;
}

/**
 * The settings of a section: those its files hold under keys of their own, and the lengths of a text preset's.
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
 * What an import left out, as its warning tells it, for a tool that prints it by name.
 * @typedef {object} Skipped
 * @property {string} of the preset's name, or the upstream record's
 * @property {string} field upstream's field or setting left out
 * @property {string} [ref] the name or id the field named, where it named another record
 */

/**
 * Upstream's preset files as presets, one each, named as its file; a name files of several sections have, or a preset
 * has, is followed by the section's label, and by a number if that is taken too.
 * @param {(section: string) => { name: string, file: Record<string, any> }[]} list each section's files
 * @param {(hint: string) => string} newKey
 * @param {Set<string>} [taken] the names of the presets there are
 * @param {(name: string) => string | undefined} [biasKeyOf] the key of the logit bias preset a chat completion file's
 *   choice of upstream's list names (`withBiasChoice`)
 * @returns {{ drafts: EntityDraft[], presets: Presets, warnings: string[], skipped: Skipped[] }} `skipped`: what the
 *   warnings tell, by the preset's name
 */
export function presetsFromFiles(list, newKey, taken = new Set(), biasKeyOf = () => undefined) {
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {string[]} */
    const warnings = [];
    /** @type {Skipped[]} */
    const skipped = [];
    const files = SECTIONS.flatMap(section => list(section).map(({ name, file }) => ({ section, name, file })));
    /** @type {Map<string, number>} */
    const count = new Map([...taken].map(name => [name, 1]));
    for (const { name } of files) count.set(name, (count.get(name) ?? 0) + 1);
    const used = new Set(taken);
    /** @type {Map<string, string>} */
    const byFile = new Map();
    for (const { section, name, file } of files) {
        const base = /** @type {number} */ (count.get(name)) > 1 ? `${name} (${SECTION_LABELS[section]})` : name;
        let unique = base;
        for (let n = 2; used.has(unique); n++) unique = `${base} ${n}`;
        used.add(unique);
        let read = file;
        if (section === 'template.context') {
            const { context, unconverted } = contextWithStoryPrompts(file);
            warnings.push(...unconvertedWarnings(`context template ${JSON.stringify(name)}`, unconverted));
            skipped.push(...unconverted.map(({ part }) => ({ of: unique, field: 'story_string', ref: part })));
            read = context;
        }
        if (section === 'template.instruct') read = instructFile(file);
        const key = newKey(`preset:${section}:${name}`);
        byFile.set(`${section}/${name}`, key);
        const label = `${SECTION_LABELS[section]} preset ${JSON.stringify(name)}`;
        const statements = singles(sectionStatements(section, read, leftOut => {
            warnings.push(`${label}: ${JSON.stringify(leftOut)} isn't a setting this app knows; left out`);
            skipped.push({ of: unique, field: leftOut });
        }));
        drafts.push(presetDraft(key, unique, section === 'preset.openai'
            ? withBiasChoice(statements, read, biasKeyOf, [], choice => {
                warnings.push(`${label}: no logit bias list is named ${JSON.stringify(choice)}; its choice of one left out`);
                skipped.push({ of: unique, field: 'bias_preset_selected', ref: String(choice) });
            })
            : statements));
    }
    const presets = presetsIn(drafts);
    return {
        drafts,
        presets: { ...presets, named: (section, name) => byFile.get(`${section}/${name}`) ?? presets.named(section, name) },
        warnings,
        skipped,
    };
}
