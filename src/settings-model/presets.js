import { TYPE } from '../library-codes.js';
import { presetLengthKeys } from '../../public/scripts/preset-file-keys.js';
import { draft } from './entity-draft.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './story-string.js';

/**
 * The sections of settings upstream keeps in files of their own, each a folder of presets of one kind: a section's
 * settings are named `<section>/<key>`, but for the response and context lengths of the text presets.
 */
export const SECTIONS = Object.freeze([
    'preset.openai', 'preset.textgenerationwebui', 'preset.novel', 'preset.kobold',
    'template.instruct', 'template.context', 'template.sysprompt', 'template.reasoning', 'theme',
]);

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

/**
 * @param {string} section
 */
const lengthsOf = (section, /** @type {Record<string, unknown> | undefined} */ file) =>
    section.startsWith('preset.') && section !== 'preset.openai' ? presetLengthKeys(section, file) : {};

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
 * The settings of a section: those named under it, and the lengths of a text preset's.
 * @param {string} section
 * @param {string} field
 */
export function inSection(section, field) {
    if (field.startsWith(`${section}/`)) return true;
    return Object.values(lengthsOf(section, undefined)).includes(field);
}

/**
 * Whether a preset holds settings of a section; the lengths alone don't make a preset one of a section's.
 * @param {string} section
 * @param {Record<string, unknown>} overrides
 */
export function holdsSection(section, overrides) {
    return Object.keys(overrides).some(field => field.startsWith(`${section}/`));
}


/**
 * The presets settings are read with, and how settings name them. A name names one preset of each section: of the
 * presets holding a section's settings, no two have the same name.
 * @typedef {object} Presets
 * @property {(key: string) => Record<string, unknown> | undefined} statements
 * @property {(section: string, name: string) => string | undefined} named the key of the preset a section's selection
 *   names: for the app's own settings a preset's name, for upstream's a file's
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
    };
}

/**
 * Upstream's preset files as presets, one each, named as its file.
 * @param {(section: string) => { name: string, file: Record<string, any> }[]} list each section's files
 * @param {(hint: string) => string} newKey
 * @returns {{ drafts: EntityDraft[], presets: Presets, warnings: string[] }}
 */
export function presetsFromFiles(list, newKey) {
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {string[]} */
    const warnings = [];
    for (const section of SECTIONS) {
        for (const { name, file } of list(section)) {
            let read = file;
            if (section === 'template.context') {
                const { context, unconverted } = contextWithStoryPrompts(file);
                warnings.push(...unconvertedWarnings(`context template ${JSON.stringify(name)}`, unconverted));
                read = context;
            }
            drafts.push(presetDraft(newKey(`preset:${section}:${name}`), name, sectionStatements(section, read)));
        }
    }
    return { drafts, presets: presetsIn(drafts), warnings };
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
 * section's settings it selects give way to `key`, and those selected farther are taken back.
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
    const items = [...list.items.filter(k => !holds(k)), ...(key === undefined ? [] : [key])];
    const minus = [...new Set([...(list.minus ?? []), ...read.filter(k => holds(k) && !items.includes(k) && !list.items.includes(k))])].filter(k => k !== key);
    return minus.length ? { items, minus } : items;
}
