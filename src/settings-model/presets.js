import { TYPE } from '../library-codes.js';
import { presetLengthKeys } from '../../public/scripts/preset-file-keys.js';
import { CONNECTION_PRESET_KEYS, migrateChatCompletionSettings, settingsToUpdate } from '../../public/scripts/chat-completion-defaults.js';
import { connectionOfPage } from '../../public/scripts/connection-settings.js';
import { draft } from './entity-draft.js';
import { onAspect, presetId, singles, singlesOf, switchesOf } from '../settings-cascade.js';
import { schemaOf } from '../../public/scripts/setting-schemas.js';
import { migrateInstructModeSettings } from '../../public/scripts/formatting-template-fields.js';
import { storyWarnings } from './story-string.js';
import { isDefaultLayout, layoutOfContext, layoutOfMessages, messagesOfLayout, placesPutLast, storyOfLayout } from './upstream-layout.js';
import { FOLDED_SETTINGS, foldedCcFile, statesFoldedPrompt, unfoldedCcFile } from './merged-prompts.js';
import { fileOfTemplate, templateOfFile } from '../instruct-template-format.js';
import { CHAT_LOGIT_BIAS, KOBOLD_GUI_SETTINGS, PROMPT_LAYOUT } from '../../public/scripts/settings.js';
import { valueFromUpstream, valueToUpstream } from '../../public/scripts/upstream-values.js';
import { UPSTREAM_FILES, fileKeyOf, sectionsOf } from './upstream-files.js';

/**
 * Upstream preset folders. A setting stored in a section's files lists the section in its schema's `sections` and
 * its file key as `file`; text preset response/context lengths are mapped by key (`lengthsOf`). Connection keys
 * (CONNECTION_PRESET_KEYS) of chat completion files are not file settings; `presetsFromFiles` states them as
 * connection settings only when asked (`connectionOfFile`).
 */
export const SECTIONS = Object.freeze([
    'preset.openai', 'preset.textgenerationwebui', 'preset.novel', 'preset.kobold',
    'template.instruct', 'template.context', 'template.sysprompt', 'template.reasoning', 'theme',
]);

/** Upstream's preset kind names; appended to disambiguate a name shared across sections. */
export const SECTION_LABELS = Object.freeze({
    'preset.openai': 'Chat Completion', 'preset.textgenerationwebui': 'Text Completion', 'preset.novel': 'NovelAI',
    'preset.kobold': 'KoboldAI', 'template.instruct': 'Instruct', 'template.context': 'Context',
    'template.sysprompt': 'System Prompt', 'template.reasoning': 'Reasoning', theme: 'Theme',
});

/** Preset entity field holding its `Statement[]`, in read order. */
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
 * @param {string} key
 * @param {boolean} [on]
 * @returns {Statement}
 */
export const switchStatement = (key, on = true) => ({ set: true, aspect: onAspect(presetId(key)), value: on });

/** Upstream chat completion file key naming the preset's logit bias list. */
export const CC_BIAS_KEY = 'bias_preset_selected';

/** Name suffix for a logit bias preset whose list name collides with another preset. */
export const BIAS_SUFFIX = ' (Logit Bias)';

/**
 * True if the preset states only CHAT_LOGIT_BIAS.
 * @param {{ statements: Statement[] }} preset
 */
export function isBiasPreset(preset) {
    const stated = Object.keys(singlesOf(preset));
    return stated.length === 1 && stated[0] === CHAT_LOGIT_BIAS.name;
}

/**
 * Key of the logit bias preset named `name`, else `name` + BIAS_SUFFIX.
 * @param {Preset[]} presets
 * @param {string} name
 * @returns {string | undefined}
 */
export function biasPresetNamed(presets, name) {
    const bias = presets.filter(isBiasPreset);
    return (bias.find(p => p.name === name) ?? bias.find(p => p.name === `${name}${BIAS_SUFFIX}`))?.key;
}

/**
 * Keys of the logit bias presets `statements` switch on, in read order.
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
 * Replaces the logit bias preset switch in `statements` with the file's CC_BIAS_KEY choice. An empty choice removes
 * the switch; an unknown name removes it and calls `unknown`. A file without CC_BIAS_KEY leaves `statements`
 * unchanged, matching upstream, which kept the current choice on load.
 * @param {Statement[]} statements
 * @param {Record<string, unknown>} file
 * @param {(name: string) => string | undefined} keyOf logit bias preset key by upstream list name
 * @param {string[]} [bias] logit bias preset keys whose existing switches are removed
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


/**
 * @param {string} section
 * @param {string} field
 */
function ofSection(section, field) {
    return fileKeyOf(section, field) !== undefined;
}

/**
 * Length settings by file key, for text presets.
 * @param {string} section
 */
const lengthsOf = (section, /** @type {Record<string, unknown> | undefined} */ file) =>
    section.startsWith('preset.') && section !== 'preset.openai' ? presetLengthKeys(section, file) : {};

/**
 * Renames old instruct keys like `migrateInstructModeSettings` (`separator_sequence` -> `output_suffix`, `names` and
 * `names_force_groups` -> `names_behavior`) without adding defaults for missing keys.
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

/**
 * A chat completion file's connection keys (CONNECTION_PRESET_KEYS) as connection settings, read as upstream's page
 * applied them when `bind_preset_to_connection` was on.
 * @param {Record<string, unknown>} file
 * @returns {Record<string, unknown>}
 */
export function connectionOfFile(file) {
    const oai = Object.fromEntries(CONNECTION_PRESET_KEYS.filter(key => Object.hasOwn(file, key)).map(key => [settingsToUpdate[key][1], file[key]]));
    return connectionOfPage({ main_api: 'openai', oai_settings: oai });
}

/**
 * A chat completion file with upstream's page migrations of old keys (`migrateChatCompletionSettings`), which
 * upstream ran on each preset it loaded.
 * @param {Record<string, unknown>} file
 */
function migratedCcFile(file) {
    const migrated = structuredClone(file);
    migrateChatCompletionSettings(/** @type {any} */ (migrated));
    return migrated;
}

/** Upstream file keys of removed (never read) settings; dropped without a warning. */
const REMOVED_FILE_KEYS = Object.freeze(['extensions', 'trim_sentences']);

/** File keys that make up the layout, by section. @type {Readonly<Record<string, readonly string[]>>} */
const LAYOUT_KEYS = Object.freeze({
    'preset.openai': ['prompts', 'prompt_order', 'wi_format'],
    'template.context': ['story_string', 'story_string_position', 'story_string_depth', 'story_string_role', 'prompts', 'prompt_order'],
});

/**
 * The layout a section file has, unless it is the default or one nobody chose.
 * @param {string} section
 * @param {Record<string, unknown>} file
 * @param {(lost: import('./story-string.js').Lost) => void} lose
 * @returns {Record<string, unknown>}
 */
function layoutStatement(section, file, lose) {
    if (!LAYOUT_KEYS[section]?.some(key => Object.hasOwn(file, key))) return {};
    if (section === 'preset.openai') {
        const layout = layoutOfMessages(file);
        placesPutLast(file).forEach(lose);
        return isDefaultLayout(layout) ? {} : { [PROMPT_LAYOUT.name]: layout };
    }
    const { layout, lost } = layoutOfContext(file);
    lost.forEach(lose);
    return layout === null ? {} : { [PROMPT_LAYOUT.name]: layout };
}

/**
 * Converts a section file to setting values (`valueFromUpstream`). `name` is the preset's, not a setting. Keys
 * without a schema are dropped and passed to `leftOut`.
 * @param {string} section
 * @param {Record<string, unknown>} file
 * @param {(key: string) => void} [leftOut]
 * @param {(lost: import('./story-string.js').Lost) => void} [lose] called for what a story string loses
 * @returns {Record<string, unknown>}
 */
export function sectionStatements(section, file, leftOut = () => {}, lose = () => {}) {
    const lengths = lengthsOf(section, file);
    const folded = section === 'preset.openai' ? foldedCcFile(migratedCcFile(file)) : { file: section === 'template.instruct' ? templateOfFile(file) : file, settings: {} };
    /** @type {Record<string, unknown>} */
    const out = { ...folded.settings, ...layoutStatement(section, folded.file, lose) };
    for (const [key, value] of Object.entries(folded.file)) {
        // CC_BIAS_KEY becomes a preset switch (`withBiasChoice`).
        if (key === 'name' || REMOVED_FILE_KEYS.includes(key) || LAYOUT_KEYS[section]?.includes(key) || (section === 'preset.openai' && (CONNECTION_PRESET_KEYS.includes(key) || key === CC_BIAS_KEY))) continue;
        const setting = lengths[key] ?? (Object.hasOwn(UPSTREAM_FILES[section] ?? {}, key) ? UPSTREAM_FILES[section][key] : undefined);
        if (setting === undefined || schemaOf(setting) === undefined) leftOut(key);
        else out[setting] = valueFromUpstream(setting, value);
    }
    // Upstream's KoboldAI used either GUI settings or a preset, so a kobold preset turns KOBOLD_GUI_SETTINGS off.
    if (section === 'preset.kobold') out[KOBOLD_GUI_SETTINGS.name] = false;
    return out;
}

/**
 * Inverse of `sectionStatements`.
 * @param {string} section
 * @param {Record<string, unknown>} overrides
 * @param {(lost: string) => void} [lose] called for what upstream's file can't say
 * @returns {Record<string, unknown>}
 */
export function sectionFile(section, overrides, lose = () => {}) {
    /** @type {Record<string, unknown>} */
    const file = {};
    // Upstream's file has the prompts' texts in its list.
    const layout = overrides[PROMPT_LAYOUT.name] ?? (section === 'preset.openai' && statesFoldedPrompt(overrides) ? PROMPT_LAYOUT.schema.default : undefined);
    if (Array.isArray(layout) && Object.hasOwn(LAYOUT_KEYS, section)) {
        const written = section === 'preset.openai' ? messagesOfLayout(layout) : storyOfLayout(layout);
        Object.assign(file, written.file);
        written.lost.forEach(lose);
    }
    for (const [field, value] of Object.entries(overrides)) {
        if (field === PROMPT_LAYOUT.name) continue;
        const key = fileKeyOf(section, field);
        if (key !== undefined) file[key] = valueToUpstream(field, value);
    }
    for (const [key, setting] of Object.entries(lengthsOf(section, file))) if (Object.hasOwn(overrides, setting)) file[key] = overrides[setting];
    if (section === 'template.instruct') return fileOfTemplate(file);
    return section === 'preset.openai' ? unfoldedCcFile(file, overrides) : file;
}

/**
 * @param {string} section
 * @param {string} field
 */
export function inSection(section, field) {
    if (ofSection(section, field)) return true;
    return Object.values(lengthsOf(section, undefined)).includes(field);
}

/**
 * Whether `field`, which files of several sections hold, belongs to another section's in a preset: that section has
 * settings of its own there. FOLDED_SETTINGS don't tell, since chat completion files hold them too.
 * @param {string} section
 * @param {string} field
 * @param {Record<string, unknown>} overrides `singlesOf` the preset
 */
export function ofOtherSection(section, field, overrides) {
    return sectionsOf(field).some(other => other !== section
        && Object.keys(overrides).some(each => ofSection(other, each) && sectionsOf(each).length === 1 && !FOLDED_SETTINGS.includes(each)));
}

/**
 * True if `overrides` has a setting stored in the section's files; length settings alone don't count.
 * @param {string} section
 * @param {Record<string, unknown>} overrides `singlesOf` the preset
 * @returns {boolean}
 */
export function holdsSection(section, overrides) {
    return Object.keys(overrides).some(field => ofSection(section, field) && !ofOtherSection(section, field, overrides));
}


/**
 * Preset lookup. Preset names are unique.
 * @typedef {object} Presets
 * @property {(key: string) => Statement[] | undefined} statements
 * @property {(key: string) => Record<string, unknown> | undefined} values `singlesOf` the preset
 * @property {(section: string, name: string) => string | undefined} named key of the section preset a selection
 *   names: a preset name for our settings, a file name for upstream's
 * @property {(name: string) => boolean} has
 * @property {() => string[]} keys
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
 * Structured form of an import warning, for tools that report by name.
 * @typedef {object} Skipped
 * @property {string} of preset or upstream record name
 * @property {string} field dropped upstream field or setting
 * @property {string} [ref] the name or id the field referenced, if any
 */

/**
 * One preset per upstream file, named after the file. A name shared across sections or with a `taken` name gets the
 * SECTION_LABELS suffix, then a number if still taken.
 * @param {(section: string) => { name: string, file: Record<string, any> }[]} list files by section
 * @param {(hint: string) => string} newKey
 * @param {Set<string>} [taken] existing preset names
 * @param {(name: string) => string | undefined} [biasKeyOf] `keyOf` for `withBiasChoice`
 * @param {{ connections?: boolean }} [options] `connections`: chat completion presets also state their file's
 *   connection (`connectionOfFile`), as upstream applied it with `bind_preset_to_connection` on
 * @returns {{ drafts: EntityDraft[], presets: Presets, warnings: string[], skipped: Skipped[] }}
 */
export function presetsFromFiles(list, newKey, taken = new Set(), biasKeyOf = () => undefined, { connections = false } = {}) {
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
        const read = section === 'template.instruct' ? instructFile(file) : file;
        const key = newKey(`preset:${section}:${name}`);
        byFile.set(`${section}/${name}`, key);
        const label = `${SECTION_LABELS[section]} preset ${JSON.stringify(name)}`;
        const statements = singles({
            ...sectionStatements(section, read, leftOut => {
                warnings.push(`${label}: unknown setting ${JSON.stringify(leftOut)}; dropped`);
                skipped.push({ of: unique, field: leftOut });
            }, lost => {
                const messages = section === 'preset.openai';
                warnings.push(...storyWarnings(messages ? label : `context template ${JSON.stringify(name)}`, [lost]));
                skipped.push({ of: unique, field: messages ? 'prompt_order' : 'story_string', ref: lost.part });
            }),
            ...(section === 'preset.openai' && connections ? connectionOfFile(migratedCcFile(read)) : {}),
        });
        drafts.push(presetDraft(key, unique, section === 'preset.openai'
            ? withBiasChoice(statements, read, biasKeyOf, [], choice => {
                warnings.push(`${label}: unknown logit bias list ${JSON.stringify(choice)}; dropped ${CC_BIAS_KEY}`);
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
