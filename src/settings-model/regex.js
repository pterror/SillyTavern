import { TYPE } from '../library-codes.js';
import { draft, keyedPart, partRecord, without } from './entity-draft.js';
import { presetDraft } from './presets.js';
import { singles } from '../settings-cascade.js';
import { REGEX_GLOBAL, REGEX_PRESET, REGEX_SCOPED } from './settings.js';

const SCRIPT_LISTS = Object.freeze(['trimStrings', 'placement']);

/** An upstream regex preset's lists, by scope, and the setting each is. */
const PRESET_LISTS = Object.freeze({ global: REGEX_GLOBAL.name, scoped: REGEX_SCOPED.name, preset: REGEX_PRESET.name });

/** @typedef {import('./entity-draft.js').EntityDraft} EntityDraft */

/**
 * @param {Record<string, any>[]} records
 * @param {string} what
 * @param {(hint: string) => string} newKey
 * @param {string[]} warnings
 * @returns {{ record: Record<string, any>, key: string, keyed: boolean }[]}
 */
function keyedById(records, what, newKey, warnings) {
    const seen = new Set();
    return (Array.isArray(records) ? records : []).map((record, index) => {
        const id = record?.id;
        if (typeof id === 'string' && id !== '' && !id.startsWith('#') && !seen.has(id)) {
            seen.add(id);
            return { record: record ?? {}, key: id, keyed: true };
        }
        const key = `#${newKey(`${what} ${index}`)}`;
        warnings.push(`${what} ${index + 1} has ${typeof id === 'string' && id !== '' ? 'a repeated' : 'no usable'} id; kept as ${JSON.stringify(key)}`);
        return { record: record ?? {}, key, keyed: false };
    });
}

/**
 * @param {EntityDraft} entity
 */
function catalogRecord(entity) {
    return entity.key.startsWith('#') ? { ...entity.values } : { id: entity.key, ...entity.values };
}

/**
 * @param {EntityDraft} script
 * @param {Record<string, any>} record
 */
function withScriptLists(script, record) {
    SCRIPT_LISTS.forEach((field, list) => {
        const items = script.lists?.[list];
        if (items) record[field] = items.map(item => JSON.parse(/** @type {string} */ (item)));
    });
    return record;
}

/**
 * @param {Record<string, any>[]} scripts
 * @param {{ newKey: (hint: string) => string } | { holder: string }} keying
 * @returns {{ scripts: EntityDraft[], warnings: string[] }}
 */
export function regexScriptsFromUpstream(scripts, keying) {
    /** @type {string[]} */
    const warnings = [];
    const records = (Array.isArray(scripts) ? scripts : []).map(script => (script && typeof script === 'object' ? script : {}));
    const catalogKeys = 'newKey' in keying ? keyedById(records, 'regex script', keying.newKey, warnings) : [];
    const seen = new Set();
    const drafts = records.map((record, index) => {
        const values = without(record, SCRIPT_LISTS.filter(field => Array.isArray(record[field])));
        /** @type {Record<number, string[]>} */
        const lists = {};
        SCRIPT_LISTS.forEach((field, list) => {
            if (Array.isArray(record[field])) lists[list] = record[field].map(item => JSON.stringify(item));
        });
        if ('holder' in keying) {
            const part = keyedPart(TYPE.regexScript, keying.holder, values, { idField: 'id', index, seen, warnings, what: 'regex script' });
            return draft(part.type, part.key, part.values, lists);
        }
        const { key, keyed } = catalogKeys[index];
        return draft(TYPE.regexScript, key, keyed ? without(values, ['id']) : values, lists);
    });
    return { scripts: drafts, warnings };
}

/**
 * @param {EntityDraft[]} scripts
 * @param {string} [holder]
 * @returns {Record<string, unknown>[]}
 */
export function regexScriptsToUpstream(scripts, holder) {
    return scripts.map(script => withScriptLists(script, holder === undefined ? catalogRecord(script) : partRecord(script, holder, 'id')));
}

/**
 * Upstream's regex presets as presets: each states, per scope, the scripts it turns on (`regex/global`, `regex/scoped`,
 * `regex/preset`: upstream's lists, by script id). A name another preset has gets " (Regex)", then a number.
 * @param {Record<string, any>[]} presets
 * @param {{ newKey: (hint: string) => string, has: (name: string) => boolean }} options `has`: whether a preset has a name
 * @returns {{ drafts: EntityDraft[], keyOf: Map<string, string>, selected: string | undefined, warnings: string[] }}
 *   `keyOf`: each upstream id's preset
 */
export function regexPresetsFromUpstream(presets, { newKey, has }) {
    /** @type {string[]} */
    const warnings = [];
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {Map<string, string>} */
    const keyOf = new Map();
    const used = new Set();
    let selected;
    for (const [index, record] of (Array.isArray(presets) ? presets : []).entries()) {
        if (!record || typeof record !== 'object') continue;
        const taken = (/** @type {string} */ name) => used.has(name) || has(name);
        const named = typeof record.name === 'string' && record.name !== '' ? record.name : `Regex preset ${index + 1}`;
        const base = taken(named) ? `${named} (Regex)` : named;
        let name = base;
        for (let n = 2; taken(name); n++) name = `${base} ${n}`;
        used.add(name);
        const key = newKey(`preset:regex:${record.id ?? index}`);
        if (typeof record.id === 'string' && record.id !== '' && !keyOf.has(record.id)) keyOf.set(record.id, key);
        if (record.isSelected === true) {
            if (selected === undefined) selected = key;
            else warnings.push(`regex preset ${JSON.stringify(name)} is also marked selected; the first one marked is`);
        }
        /** @type {Record<string, unknown>} */
        const overrides = {};
        for (const [field, setting] of Object.entries(PRESET_LISTS)) {
            if (Array.isArray(record[field])) overrides[setting] = record[field].map(item => String(item?.id));
        }
        drafts.push(presetDraft(key, name, singles(overrides)));
    }
    return { drafts, keyOf, selected, warnings };
}
