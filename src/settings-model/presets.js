import { TYPE } from '../library-codes.js';
import { presetLengthKeys } from '../../public/scripts/preset-file-keys.js';
import { settingsToUpdate } from '../../public/scripts/chat-completion-defaults.js';
import { draft } from './entity-draft.js';
import { connectionIdOf } from './connections.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './story-string.js';

/**
 * The sections of settings upstream keeps in files of their own, each a folder of presets of one kind: a section's
 * settings are named `<section>/<key>`, but for the response and context lengths of the text presets and the
 * connection a chat completion preset holds, which are the settings of their own.
 */
export const SECTIONS = Object.freeze([
    'preset.openai', 'preset.textgenerationwebui', 'preset.novel', 'preset.kobold',
    'template.instruct', 'template.context', 'template.sysprompt', 'template.reasoning', 'theme',
]);

/**
 * The presets holding connection settings (`connection/`) and no section's: the connection profiles. Its picker is a
 * section's, but no files are of it, and a chat completion preset holding a connection isn't one.
 */
export const CONNECTION = 'connection';

/** Told apart by these when files of several sections have a name; upstream's names of its preset kinds. */
export const SECTION_LABELS = Object.freeze({
    'preset.openai': 'Chat Completion', 'preset.textgenerationwebui': 'Text Completion', 'preset.novel': 'NovelAI',
    'preset.kobold': 'KoboldAI', 'template.instruct': 'Instruct', 'template.context': 'Context',
    'template.sysprompt': 'System Prompt', 'template.reasoning': 'Reasoning', theme: 'Theme',
});

const OVERRIDE = 'o:';

/**
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {{ key: string, name: string, overrides: Record<string, unknown> }} Preset
 */

/**
 * @param {string} key
 * @param {string} name
 * @param {Record<string, unknown>} overrides
 * @returns {EntityDraft}
 */
export function presetDraft(key, name, overrides) {
    /** @type {Record<string, unknown>} */
    const values = { name };
    for (const [field, value] of Object.entries(overrides)) if (value !== undefined) values[`${OVERRIDE}${field}`] = value;
    return draft(TYPE.preset, key, values);
}

/**
 * @param {EntityDraft} stored
 * @returns {Preset}
 */
export function presetOf(stored) {
    /** @type {Record<string, unknown>} */
    const overrides = {};
    for (const [field, value] of Object.entries(stored.values)) if (field.startsWith(OVERRIDE)) overrides[field.slice(OVERRIDE.length)] = value;
    return { key: stored.key, name: typeof stored.values.name === 'string' ? stored.values.name : stored.key, overrides };
}

const CC_CONNECTION = Object.freeze(Object.fromEntries(Object.entries(settingsToUpdate)
    .filter(([, [, , , isConnection]]) => isConnection)
    .map(([presetKey, [, settingKey]]) => [presetKey, connectionIdOf(`oai_settings.${settingKey}`) ?? `oai_settings.${settingKey}`])));

/**
 * The keys of a section's file that are settings of their own, and the settings.
 * @param {string} section
 */
const lengthsOf = (section, /** @type {Record<string, unknown> | undefined} */ file) =>
    section === 'preset.openai' ? CC_CONNECTION : section.startsWith('preset.') ? presetLengthKeys(section, file) : {};

/**
 * A section's file as the settings it states; its name is the preset's.
 * @param {string} section
 * @param {Record<string, unknown>} file
 * @returns {Record<string, unknown>}
 */
export function sectionStatements(section, file) {
    const lengths = lengthsOf(section, file);
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, value] of Object.entries(file)) {
        if (key === 'name') continue;
        out[lengths[key] ?? `${section}/${key}`] = value;
    }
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
    for (const [field, value] of Object.entries(overrides)) if (field.startsWith(`${section}/`)) file[field.slice(section.length + 1)] = value;
    for (const [key, setting] of Object.entries(lengthsOf(section, file))) if (Object.hasOwn(overrides, setting)) file[key] = overrides[setting];
    return file;
}

/**
 * The settings of a section: those named under it, and the lengths of a text preset's or the connection of a chat
 * completion preset's.
 * @param {string} section
 * @param {string} field
 */
export function inSection(section, field) {
    if (field.startsWith(`${section}/`)) return true;
    return Object.values(lengthsOf(section, undefined)).includes(field);
}

/**
 * Whether a preset holds settings of a section, or is a connection profile (`CONNECTION`); the settings of their own
 * alone don't make a preset one of a section's.
 * @param {string} section
 * @param {Record<string, unknown>} overrides
 * @returns {boolean}
 */
export function holdsSection(section, overrides) {
    if (section === CONNECTION) return Object.keys(overrides).some(field => field.startsWith(`${CONNECTION}/`)) && !SECTIONS.some(s => holdsSection(s, overrides));
    return Object.keys(overrides).some(field => field.startsWith(`${section}/`));
}


/**
 * The presets settings are read with, and how settings name them. No two presets have the same name.
 * @typedef {object} Presets
 * @property {(key: string) => Record<string, unknown> | undefined} statements
 * @property {(section: string, name: string) => string | undefined} named the key of the preset holding a section's
 *   settings a section's selection names: for the app's own settings a preset's name, for upstream's a file's
 * @property {(name: string) => boolean} has whether a preset has the name
 */

/**
 * @param {EntityDraft[]} entities
 * @returns {Presets}
 */
export function presetsIn(entities) {
    const all = entities.filter(e => e.type === TYPE.preset).map(presetOf);
    const byKey = new Map(all.map(p => [p.key, p]));
    return {
        statements: key => byKey.get(key)?.overrides,
        named: (section, name) => all.find(p => p.name === name && holdsSection(section, p.overrides))?.key,
        has: name => all.some(p => p.name === name),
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
        const base = /** @type {number} */ (count.get(name)) > 1 ? `${name} (${SECTION_LABELS[section]})` : name;
        let unique = base;
        for (let n = 2; used.has(unique); n++) unique = `${base} ${n}`;
        used.add(unique);
        const key = newKey(`preset:${section}:${name}`);
        byFile.set(`${section}/${name}`, key);
        drafts.push(presetDraft(key, unique, sectionStatements(section, read)));
    }
    const presets = presetsIn(drafts);
    return {
        drafts,
        presets: { ...presets, named: (section, name) => byFile.get(`${section}/${name}`) ?? presets.named(section, name) },
        warnings,
    };
}

/**
 * A statement of `presets`, as its items and what it takes back.
 * @param {unknown} stated
 * @returns {{ items: string[], minus?: string[] }}
 */
export function presetList(stated) {
    if (Array.isArray(stated)) return { items: stated.filter(key => typeof key === 'string') };
    if (!stated || typeof stated !== 'object') return { items: [] };
    const { items, minus } = /** @type {{ items?: unknown, minus?: unknown }} */ (stated);
    return {
        items: Array.isArray(items) ? items.filter(key => typeof key === 'string') : [],
        ...(Array.isArray(minus) ? { minus: minus.filter(key => typeof key === 'string') } : {}),
    };
}

/**
 * A place's statement of `presets` with the selection of a section's preset replaced: the presets holding the
 * section's settings it selects give way to `key`, in the first one's place, else last, and those selected farther are
 * taken back.
 * @param {unknown} stated the place's statement
 * @param {string} section
 * @param {string | undefined} key undefined: no preset of the section
 * @param {string[]} read the presets read now
 * @param {(key: string) => Record<string, unknown> | undefined} statements
 * @returns {string[] | { items: string[], minus: string[] }}
 */
export function selectingIn(stated, section, key, read, statements) {
    const list = presetList(stated);
    const holds = (/** @type {string} */ k) => holdsSection(section, statements(k) ?? {});
    const at = list.items.findIndex(holds);
    const kept = list.items.filter(k => !holds(k));
    const position = at === -1 ? kept.length : list.items.slice(0, at).filter(k => !holds(k)).length;
    const items = key === undefined ? kept : [...kept.slice(0, position), key, ...kept.slice(position)];
    const minus = [...new Set([...(list.minus ?? []), ...read.filter(k => holds(k) && !items.includes(k) && !list.items.includes(k))])].filter(k => k !== key);
    return minus.length ? { items, minus } : items;
}
