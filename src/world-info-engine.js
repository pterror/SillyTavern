import { POSITION_GAP, basedOn, historyWrites, pushAll, valueRecords } from './entity-values.js';
import { FIELD, NAME_STYLE_FIELD, TYPE } from './library-codes.js';
import { bookKey } from './world-info-keys.js';
import { cardBookOf, convertCharacterBook } from './world-info/card-book-entries.js';
import { LOOP_CHECK_VISITS_PER_WRITE, RELATION_CHANGES_PER_STEP, WALK_STEPS_PER_REQUEST } from '@st/worldbuilding/protocol';
import { WorldbuildingJobs } from './world-info/worldbuilding-jobs.js';
import { SHARED_NAME_STYLE_ID, SHARED_NAME_STYLE_NAME_AT_MOST, storedNameStyle } from '@st/name-styles/name-style';
import { filterClauses } from './world-info/worldbuilding-search.js';
import { entityAsOf, mergeEntry, unmerged } from './world-info/entry-merge.js';
import { isRelationOrder, relationListsAfter, relationOrderForFile, relationPlaces } from './world-info/relation-order.js';
import { SPACE } from './actor-ids.js';
import { DamagedItem, readableOf } from './damaged.js';
import { wellFormed } from './well-formed.js';

// The index of a key is its field code, so none can go: `uid` and `displayIndex` belong to an entry's place in a lorebook.
const ENTRY_KEYS = Object.freeze([
    'uid', 'key', 'keysecondary', 'comment', 'content', 'constant', 'vectorized', 'selective', 'selectiveLogic',
    'addMemo', 'order', 'position', 'disable', 'ignoreBudget', 'excludeRecursion', 'preventRecursion',
    'matchPersonaDescription', 'matchCharacterDescription', 'matchCharacterPersonality', 'matchCharacterDepthPrompt',
    'matchScenario', 'matchCreatorNotes', 'delayUntilRecursion', 'probability', 'useProbability', 'depth', 'outletName',
    'group', 'groupOverride', 'groupWeight', 'scanDepth', 'caseSensitive', 'matchWholeWords', 'useGroupScoring',
    'automationId', 'role', 'sticky', 'cooldown', 'delay', 'characterFilterNames', 'characterFilterTags',
    'characterFilterExclude', 'triggers', 'displayIndex', 'characterFilter', 'extensions',
    'keys', 'secondary_keys', 'insertion_order', 'enabled', 'case_sensitive', 'name', 'priority', 'id',
]);
const ENTRY_CODE_BASE = 100;
const EXTENSION_KEYS = Object.freeze([
    'position', 'exclude_recursion', 'prevent_recursion', 'delay_until_recursion', 'display_index', 'probability',
    'useProbability', 'depth', 'selectiveLogic', 'outlet_name', 'group', 'group_override', 'group_weight',
    'scan_depth', 'case_sensitive', 'match_whole_words', 'use_group_scoring', 'automation_id', 'role', 'vectorized',
    'sticky', 'cooldown', 'delay', 'match_persona_description', 'match_character_description',
    'match_character_personality', 'match_character_depth_prompt', 'match_scenario', 'match_creator_notes',
    'triggers', 'ignore_budget',
]);
const EXTENSION_CODE_BASE = 160;
const EXTENSION_CODE = new Map(EXTENSION_KEYS.map((k, i) => [k, EXTENSION_CODE_BASE + i]));
const EXTENSION_NAME = new Map(EXTENSION_KEYS.map((k, i) => [EXTENSION_CODE_BASE + i, k]));
const EXTENSION_MARK = '\u0001';
const KEY_ESCAPE = '\u0002';
const EXTENSION_ORDER = 99;
const WHOLE = 96;
const ORDER = 98;
const DEFINED = 41;

const ENTRY_CODE = new Map(ENTRY_KEYS.map((k, i) => [k, ENTRY_CODE_BASE + i]));
const EXTENSIONS = /** @type {number} */ (ENTRY_CODE.get('extensions'));
const ENTRY_NAME = new Map(ENTRY_KEYS.map((k, i) => [ENTRY_CODE_BASE + i, k]));
const ENTRY_LIST = new Map([['key', 0], ['keysecondary', 1], ['triggers', 2], ['keys', 3], ['secondary_keys', 4]]);
const ENTRY_LIST_NAME = new Map([...ENTRY_LIST].map(([k, v]) => [v, k]));

export const MAX_UID = 1_000_000;


/**
 * @typedef {{ entry: string, kind: string, entries: string[] }} UnreachableLoop
 */

/**
 * `places`: relations to put last in the lists of the kind merged into, in turn, once `rewrites` are written.
 * @typedef {{ rewrites: { entity: bigint, before: string | null, json: string }[], places: { entity: bigint, target: bigint }[], more: boolean }} RelationRewrites
 */

export { RELATION_CHANGES_PER_STEP };

const NO_NAME_SUGGESTION = 'No names to mark in this world.';

/**
 * @param {NameSuggestionStatus} nameSuggestion
 * @returns {boolean}
 */
export const nameSuggestionVisible = nameSuggestion => nameSuggestion.state === null && nameSuggestion.namedEntries === 0 && nameSuggestion.suggestedEntries > 0;

/**
 * @typedef {{ state: 'marking' | 'done' | 'declined' | 'undoing' | null, namedEntries: number, suggestedEntries: number, marks: number, example: { thing: string, text: string, labelKind: 'name' | 'title' | 'opening' } | null }} NameSuggestionStatus
 */

/**
 * @typedef {{ book: bigint, changedSources: bigint[], unreachableLoops?: UnreachableLoop[], touched: 'relations' | 'names' | 'entries' }} JobStep
 */

/**
 * @typedef {{ delete: true } | { takeOut: true } | { set: Record<string, unknown>, scope?: EditScope } | { moveTo: { kind: string, target: string } } | { alsoPutIn: { kind: string, target: string } } | { moveToWorld: string } | { putIn: string } | { fillTitles: true, scope?: EditScope }} BulkAction
 * @typedef {{ entries: string[] } | { world: true } | { query: string, chips: { kind: string, target: string, depth: 'directly' | 'anyDepth' }[] }} BulkSelected
 * `set`: the delete's id; what it deletes or takes out is stored under it for `restoreSet`. Constant across steps.
 * @typedef {{ action: BulkAction | { restoreSet: string }, selected: BulkSelected, except: string[], actor: Actor | null, set?: string }} BulkJob
 */

/**
 * @param {BulkSelected} selected
 * @param {string[]} except
 */
const selectedArgs = (selected, except) => ({
    except: except.map(BigInt),
    ...('entries' in selected
        ? { selected: 'entries', entries: selected.entries.map(BigInt) }
        : 'world' in selected
            ? { selected: 'world' }
            : { selected: 'filter', clauses: filterClauses(selected.query), chips: selected.chips.map(chip => ({ kind: Number(chip.kind), target: BigInt(chip.target), depth: chip.depth })) }),
});

/**
 * @typedef {object} Actor
 * @property {string} user
 * @property {string | null} [session]
 */

/**
 * An entry can be in several lorebooks. `everywhere` changes it in all of them; `here` makes this lorebook show a changed
 * copy, with the entry's history.
 * @typedef {'everywhere' | 'here'} EditScope
 */

/**
 * An entry as one lorebook has it. In all that is about one lorebook (its pages, search, relations), "the entry" is `place`;
 * what names an entry wherever it is names `entity.id`.
 * @typedef {object} Listed
 * @property {bigint} place id of its place in the lorebook
 * @property {string} key upstream's `uid`
 * @property {number} position
 * @property {number | null} displayIndex
 * @property {import('./entity-values.js').StoredEntity} entity the entry
 * @property {import('./entity-values.js').StoredEntity} own the place; its values are read only as far as its relations
 */

/**
 * What undoes an edit: the entry's versions before and after it, or, for one made here, the entry shown before, the copy and
 * the copy's version.
 * @typedef {{ before: string, after: string } | { was: string, copy: string, after: string }} EntryUndo
 */

/**
 * An edit that conflicts with changes since its base version: the current version, and each field changed on both
 * sides (world entry form).
 * @typedef {{ version: bigint, fields: import('./world-info/entry-merge.js').FieldConflict[] }} EntryConflict
 */

const isPlainObject = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * @param {unknown} v
 * @returns {v is { entries: object[] }}
 */
export function isEntryList(v) {
    return isPlainObject(v) && Array.isArray(/** @type {any} */ (v).entries) && /** @type {any} */ (v).entries.every(isPlainObject);
}

/**
 * Compares book names by their file names (`bookKey`).
 * @param {string} a
 * @param {string} b
 */
export const compareBookKeys = (a, b) => `${a}.json`.localeCompare(`${b}.json`);

/**
 * @param {Record<string, unknown>} o
 * @param {string} key
 * @param {unknown} value
 */
function setOwn(o, key, value) {
    Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * @param {string[]} keys
 * @param {string[]} canonical
 * @returns {string | null}
 */
function orderValue(keys, canonical) {
    if (keys.every((k, i) => k === canonical[i])) return null;
    const canonicalIndex = new Map(canonical.map((k, i) => [k, i]));
    return keys.map(k => String.fromCharCode(0x20 + /** @type {number} */ (canonicalIndex.get(k)))).join('');
}

/**
 * @param {string[]} canonical
 * @param {string | undefined} order
 */
function ordered(canonical, order) {
    if (order === undefined || order.length !== canonical.length) return canonical;
    return [...order].map(c => canonical[c.charCodeAt(0) - 0x20]);
}

function entryCanonical(/** @type {string[]} */ keys) {
    const known = keys.filter(k => ENTRY_CODE.has(k)).sort((a, b) => /** @type {number} */ (ENTRY_CODE.get(a)) - /** @type {number} */ (ENTRY_CODE.get(b)));
    const other = keys.filter(k => !ENTRY_CODE.has(k)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return [...known, ...other];
}

function extensionCanonical(/** @type {string[]} */ keys) {
    const known = keys.filter(k => EXTENSION_CODE.has(k)).sort((a, b) => /** @type {number} */ (EXTENSION_CODE.get(a)) - /** @type {number} */ (EXTENSION_CODE.get(b)));
    const other = keys.filter(k => !EXTENSION_CODE.has(k)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return [...known, ...other];
}

const ownKeyField = (/** @type {string} */ k) => (k.startsWith(EXTENSION_MARK) || k.startsWith(KEY_ESCAPE) ? KEY_ESCAPE + k : k);
const ownKeyOfField = (/** @type {string} */ field) => (field.startsWith(KEY_ESCAPE) ? field.slice(1) : field);

const RELATIONS_FIELD = `${EXTENSION_MARK}relations`;
const RELATION_KINDS = 'relationKinds';
const RELATION_ORDER = 'relationOrder';
const RELATION_KIND_FIELD = `${EXTENSION_MARK}relationKind:`;
const RELATION_KIND_MERGE_FIELD = `${EXTENSION_MARK}relationKindMergingInto:`;
const NAMES_FIELD = `${EXTENSION_MARK}names`;
export const NAME_SUGGESTION_FIELD = `${EXTENSION_MARK}nameSuggestion`;
const PLACE_FIELD = `${EXTENSION_MARK}place`;
const OWN_VALUES = Object.freeze({ fields: [RELATIONS_FIELD], lists: [] });
const TRANSFER_TARGET_MISSING = 'That world no longer exists.';
const NO_FREE_NUMBER = 'This world has no free entry number left.';
const CHANGED_SINCE = 'It was changed since, so this can no longer be undone.';

const TITLE_FROM_KEYS_AT_MOST = 100;

/**
 * For an untitled entry with keys, returns `comment` set to its joined keys; otherwise `{}`.
 * @param {Record<string, unknown>} entry
 * @returns {{ comment?: string }}
 */
const titleFromKeys = entry => {
    const keys = Array.isArray(entry.key) ? entry.key.filter(key => typeof key === 'string' && key !== '') : [];
    if ((typeof entry.comment === 'string' && entry.comment.trim() !== '') || keys.length === 0) return {};
    return { comment: keys.join(', ').slice(0, TITLE_FROM_KEYS_AT_MOST) };
};

/**
 * Target world id of a `moveToWorld`/`putIn` bulk action, else null.
 * @param {BulkAction | { restoreSet: string }} action
 * @returns {bigint | null}
 */
const transferTargetOf = action => ('moveToWorld' in action ? BigInt(action.moveToWorld) : 'putIn' in action ? BigInt(action.putIn) : null);
// Image id in the user's image store. Not exported in world files.
export const WORLD_PICTURE_FIELD = `${EXTENSION_MARK}picture`;
// Per-user view settings. Never exported in world files.
export const USER_VIEWS_FIELD = `${EXTENSION_MARK}views`;
const BULK_JOB_FIELD = `${EXTENSION_MARK}bulkJob:`;
const BULK_JOB_CURSOR_FIELD = `${EXTENSION_MARK}bulkJobCursor:`;
const isBulkJobField = (/** @type {unknown} */ field) => typeof field === 'string' && (field.startsWith(BULK_JOB_FIELD) || field.startsWith(BULK_JOB_CURSOR_FIELD));
const relationKindField = (/** @type {number} */ id) => `${RELATION_KIND_FIELD}${id}`;
const relationKindMergeField = (/** @type {number} */ id) => `${RELATION_KIND_MERGE_FIELD}${id}`;
const isWholeId = (/** @type {unknown} */ n) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

const NAME_STYLE_KEY = 'nameStyle';
const SHARED_NAME_STYLES_KEY = 'sharedNameStyles';
export const SHARED_NAME_STYLE_FIELD = `${EXTENSION_MARK}sharedNameStyle:`;
export const FONT_FIELD = `${EXTENSION_MARK}font:`;
const isFontField = (/** @type {unknown} */ field) => typeof field === 'string' && field.startsWith(FONT_FIELD);

/**
 * Sanitized name style to store; values the sanitizer rejects are stored as given and have no effect.
 * @param {unknown} value
 */
export const nameStyleToStore = value => storedNameStyle(value, 'any').nameStyle ?? value;

/**
 * @typedef {{ id: string, name: string, nameStyle: unknown }} SharedNameStyle
 */

/**
 * @param {unknown} value
 * @returns {SharedNameStyle[] | null}
 */
function sharedNameStylesOf(value) {
    if (!Array.isArray(value)) return null;
    const seen = new Set();
    for (const shared of value) {
        if (!isPlainObject(shared) || typeof shared.id !== 'string' || !SHARED_NAME_STYLE_ID.test(shared.id) || seen.has(shared.id)) return null;
        if (typeof shared.name !== 'string' || shared.name.trim() === '' || shared.name.length > SHARED_NAME_STYLE_NAME_AT_MOST) return null;
        if (Object.keys(shared).some(field => field !== 'id' && field !== 'name' && field !== 'nameStyle')) return null;
        seen.add(shared.id);
    }
    return /** @type {SharedNameStyle[]} */ (value);
}

/**
 * @param {{ field: number | string, json?: string }[]} values
 * @returns {SharedNameStyle[]}
 */
export function sharedNameStylesOfFields(values) {
    /** @type {SharedNameStyle[]} */
    const found = [];
    for (const value of values) {
        if (typeof value.field !== 'string' || !value.field.startsWith(SHARED_NAME_STYLE_FIELD) || value.json === undefined) continue;
        const { name, nameStyle } = JSON.parse(value.json);
        found.push({ id: value.field.slice(SHARED_NAME_STYLE_FIELD.length), name, nameStyle });
    }
    return found.sort((one, other) => (one.name < other.name ? -1 : one.name > other.name ? 1 : one.id < other.id ? -1 : 1));
}

/**
 * @param {unknown} value
 * @returns {boolean} whether `value` is a world file font list (only present in exports and imports)
 */
export function isFontList(value) {
    return Array.isArray(value) && value.every(font => isPlainObject(font) && typeof font.id === 'string' && typeof font.name === 'string');
}

/**
 * @typedef {{ id: number, name: string, mergingInto?: number }} RelationKind
 */

/**
 * @param {unknown} value
 * @returns {RelationKind[] | null}
 */
function relationKindsOf(value) {
    if (!Array.isArray(value)) return null;
    const ids = new Set(value.map(kind => (isPlainObject(kind) ? kind.id : undefined)));
    const seen = new Set();
    for (const kind of value) {
        if (!isPlainObject(kind) || !isWholeId(kind.id) || typeof kind.name !== 'string' || kind.name === '' || seen.has(kind.id)) return null;
        const extra = Object.keys(kind).filter(field => field !== 'id' && field !== 'name');
        if (extra.some(field => field !== 'mergingInto')) return null;
        if ('mergingInto' in kind && (!isWholeId(kind.mergingInto) || kind.mergingInto === kind.id || !ids.has(kind.mergingInto))) return null;
        seen.add(kind.id);
    }
    return /** @type {RelationKind[]} */ (value);
}

/**
 * @param {{ field: number | string, text?: string }[]} values
 * @returns {RelationKind[]}
 */
function relationKindsOfFields(values) {
    /** @type {Map<number, RelationKind>} */
    const kinds = new Map();
    /** @type {Map<number, number>} */
    const merges = new Map();
    for (const value of values) {
        if (typeof value.field !== 'string' || value.text === undefined) continue;
        if (value.field.startsWith(RELATION_KIND_FIELD)) kinds.set(Number(value.field.slice(RELATION_KIND_FIELD.length)), { id: Number(value.field.slice(RELATION_KIND_FIELD.length)), name: value.text });
        else if (value.field.startsWith(RELATION_KIND_MERGE_FIELD)) merges.set(Number(value.field.slice(RELATION_KIND_MERGE_FIELD.length)), Number(value.text));
    }
    for (const [kind, into] of merges) {
        const found = kinds.get(kind);
        if (found) found.mergingInto = into;
    }
    return [...kinds.values()].sort((one, other) => one.id - other.id);
}

const TARGET_ENTRY = 'targetEntry';

/**
 * @param {unknown} key
 * @returns {string | null}
 */
function fileTargetKey(key) {
    if (typeof key === 'string' && key !== '') return key;
    if (typeof key === 'number' && Number.isSafeInteger(key) && key >= 0) return String(key);
    return null;
}

/**
 * @param {string} key
 * @returns {string | number}
 */
const keyForFile = key => (/^(0|[1-9]\d{0,15})$/.test(key) && Number.isSafeInteger(Number(key)) ? Number(key) : key);

/**
 * @param {Record<string, unknown>} relation
 * @param {string} from
 * @param {string} to
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function renamedField(relation, from, to, value) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const field of Object.keys(relation)) {
        if (field === from) setOwn(out, to, value);
        else setOwn(out, field, relation[field]);
    }
    return out;
}

/**
 * @param {unknown} entry
 * @returns {unknown[] | null}
 */
function relationsListOf(entry) {
    if (!isPlainObject(entry)) return null;
    const extensions = /** @type {any} */ (entry).extensions;
    return isPlainObject(extensions) && Array.isArray(extensions.relations) ? extensions.relations : null;
}

/**
 * @param {unknown} entry
 * @param {unknown[]} relations
 * @returns {unknown}
 */
function withRelationsList(entry, relations) {
    const entryFields = /** @type {Record<string, any>} */ (entry);
    return { ...entryFields, extensions: { ...entryFields.extensions, relations } };
}

/**
 * @param {unknown} relation
 * @returns {string | null}
 */
function targetEntryOf(relation) {
    if (!isPlainObject(relation)) return null;
    const target = /** @type {Record<string, unknown>} */ (relation)[TARGET_ENTRY];
    return typeof target === 'string' ? target : null;
}

/**
 * An entry's relations as a file has them: targets named by key; one whose target isn't in the lorebook is left out.
 * @param {unknown[]} relations
 * @param {Map<string, string>} keyOfPlace
 * @returns {unknown[]}
 */
function relationsForFile(relations, keyOfPlace) {
    return relations.flatMap(relation => {
        const target = targetEntryOf(relation);
        if (target === null) return [relation];
        const key = keyOfPlace.get(target);
        return key === undefined ? [] : [renamedField(/** @type {Record<string, unknown>} */ (relation), TARGET_ENTRY, 'target', keyForFile(key))];
    });
}

/**
 * The relations to store for `entry`. Stored ones to a place that isn't live now stay, since it can come back.
 * @param {unknown} entry
 * @param {RelationTargets} targets
 * @param {unknown[]} storedRelations
 * @returns {unknown[]}
 */
function relationsToStore(entry, targets, storedRelations) {
    /** @type {unknown[]} */
    const written = [];
    for (const relation of relationsListOf(entry) ?? []) {
        if (!isPlainObject(relation)) {
            written.push(relation);
            continue;
        }
        const fields = /** @type {Record<string, unknown>} */ (relation);
        const kind = fields.kind;
        if (targets.kinds && typeof kind === 'number' && isWholeId(kind) && !targets.kinds.has(kind)) continue;
        if ('target' in fields) {
            const key = fileTargetKey(fields.target);
            const place = key === null ? undefined : targets.placeOfKey.get(key);
            if (place !== undefined && targets.liveAfter.has(String(place))) written.push(renamedField(fields, 'target', TARGET_ENTRY, String(place)));
            continue;
        }
        const target = targetEntryOf(fields);
        if (target !== null && !targets.liveAfter.has(target)) continue;
        written.push(relation);
    }
    const kept = storedRelations.filter(relation => {
        const target = targetEntryOf(relation);
        return target !== null && !targets.liveAfter.has(target);
    });
    return [...written, ...kept];
}

/**
 * @param {import('./entity-values.js').StoredEntity | null | undefined} stored
 * @returns {unknown[]}
 */
function storedRelationsOf(stored) {
    const field = stored?.values.find(value => value.field === RELATIONS_FIELD);
    if (!field || field.json === undefined) return [];
    try {
        const relations = JSON.parse(field.json);
        return Array.isArray(relations) ? relations : [];
    } catch {
        return [];
    }
}

/**
 * @param {unknown} entry
 * @returns {string[]}
 */
function fileTargetKeysOf(entry) {
    return (relationsListOf(entry) ?? []).flatMap(relation => {
        const fields = isPlainObject(relation) ? /** @type {Record<string, unknown>} */ (relation) : null;
        const key = fields && 'target' in fields ? fileTargetKey(fields.target) : null;
        return key === null ? [] : [key];
    });
}

/**
 * @param {unknown} entry
 * @returns {string[]}
 */
function storeTargetsOf(entry) {
    return (relationsListOf(entry) ?? []).flatMap(relation => {
        const target = targetEntryOf(relation);
        return target === null ? [] : [target];
    });
}

/**
 * @param {import('./entity-values.js').StoredEntity} stored
 * @returns {string[]}
 */
function storedTargetsOf(stored) {
    return storedRelationsOf(stored).flatMap(relation => {
        const target = targetEntryOf(relation);
        return target === null ? [] : [target];
    });
}

/**
 * @typedef {{ placeOfKey: Map<string, bigint>, liveAfter: Set<string>, kinds?: Set<number> }} RelationTargets
 */

/**
 * @param {{ values: Map<number | string, { text?: string, json?: string }>, lists: Map<number, string[]> }} next
 * @param {import('./entity-values.js').StoredEntity | null} stored
 */
function withBookOwnFields(next, stored) {
    for (const value of stored?.values ?? []) {
        if ((value.field === FIELD.name || value.field === NAME_SUGGESTION_FIELD || value.field === WORLD_PICTURE_FIELD || value.field === USER_VIEWS_FIELD || isBulkJobField(value.field) || isFontField(value.field)) && value.text !== undefined) {
            next.values.set(value.field, { text: value.text });
            continue;
        }
        if (typeof value.field !== 'string' || !value.field.startsWith(RELATION_KIND_MERGE_FIELD) || value.text === undefined) continue;
        const kind = Number(value.field.slice(RELATION_KIND_MERGE_FIELD.length));
        if (!next.values.has(relationKindField(kind)) && !next.values.has(value.field)) next.values.set(value.field, { text: value.text });
    }
    return next;
}

const relationKindIds = (/** @type {Record<string, unknown>} */ book) => new Set((relationKindsOf(book[RELATION_KINDS]) ?? []).map(kind => kind.id));

function bookCanonical(/** @type {string[]} */ keys) {
    return [...keys.filter(k => k !== 'entries').sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), ...(keys.includes('entries') ? ['entries'] : [])];
}

/**
 * @param {unknown} entry
 * @returns {string[]}
 */
export function keysOfEntry(entry) {
    if (!isPlainObject(entry)) return [];
    const fields = /** @type {Record<string, unknown>} */ (entry);
    const keys = Array.isArray(fields.key) ? fields.key : Array.isArray(fields.keys) ? fields.keys : [];
    return keys.filter(k => typeof k === 'string');
}

/**
 * @param {unknown} entry
 * @returns {unknown}
 */
function withNamesOfItsKeys(entry) {
    if (!isPlainObject(entry)) return entry;
    const fields = /** @type {Record<string, any>} */ (entry);
    if (!isPlainObject(fields.extensions) || !Array.isArray(fields.extensions.names)) return entry;
    const marked = new Set(fields.extensions.names);
    const names = [...new Set(keysOfEntry(entry).filter(k => marked.has(k)))];
    const stored = fields.extensions.names;
    if (names.length === stored.length && names.every((name, i) => name === stored[i])) return entry;
    return { ...fields, extensions: { ...fields.extensions, names } };
}

const put = (/** @type {unknown} */ v) => (typeof v === 'string' ? { text: v } : { json: JSON.stringify(v) });

const OF_THE_PLACE = new Set(['uid', 'displayIndex']);

/**
 * The entry's own values: without what belongs to its place in a lorebook.
 * @param {unknown} entry
 */
export function entryValues(entry) {
    entry = withNamesOfItsKeys(entry);
    /** @type {Map<number | string, { text?: string, json?: string }>} */
    const values = new Map();
    /** @type {Map<number, string[]>} */
    const lists = new Map();
    if (!isPlainObject(entry)) {
        values.set(WHOLE, { json: JSON.stringify(entry) ?? 'null' });
        return { values, lists };
    }
    const o = /** @type {Record<string, unknown>} */ (entry);
    const keys = Object.keys(o).filter(k => o[k] !== undefined && !OF_THE_PLACE.has(k));
    for (const k of keys) {
        const v = o[k];
        const list = ENTRY_LIST.get(k);
        if (list !== undefined && Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string')) {
            lists.set(list, v);
            continue;
        }
        if (k === 'extensions' && isPlainObject(v)) {
            const ext = /** @type {Record<string, unknown>} */ (v);
            const extKeys = Object.keys(ext).filter(x => ext[x] !== undefined && x !== 'relations');
            values.set(EXTENSIONS, { json: '' });
            for (const x of extKeys) values.set(EXTENSION_CODE.get(x) ?? EXTENSION_MARK + x, put(x === NAME_STYLE_KEY ? nameStyleToStore(ext[x]) : ext[x]));
            const extOrder = orderValue(extKeys, extensionCanonical(extKeys));
            if (extOrder !== null) values.set(EXTENSION_ORDER, { text: extOrder });
            continue;
        }
        values.set(ENTRY_CODE.get(k) ?? ownKeyField(k), put(v));
    }
    const order = orderValue(keys, entryCanonical(keys));
    if (order !== null) values.set(ORDER, { text: order });
    return { values, lists };
}

/**
 * @param {unknown} entry
 * @returns {number | null}
 */
function displayIndexOf(entry) {
    const index = isPlainObject(entry) ? /** @type {any} */ (entry).displayIndex : undefined;
    return index == null || !Number.isFinite(Number(index)) ? null : Number(index);
}

/**
 * The entry as upstream's world files have it, but for its relations' targets, which are place ids unless `keyOfPlace` names
 * them.
 * @param {Listed} listed
 * @param {Map<string, string>} [keyOfPlace]
 * @returns {Record<string, any>}
 */
export function entryAsWorld({ entity, own, key, displayIndex }, keyOfPlace) {
    const entry = entryObject(entity);
    if (!isPlainObject(entry)) return entry;
    /** @type {Record<string, unknown>} */
    const out = { uid: keyForFile(key), ...entry, ...(displayIndex === null ? {} : { displayIndex }) };
    const relations = own.values.length === 0 ? [] : storedRelationsOf(own);
    if (relations.length > 0) {
        const extensions = isPlainObject(entry.extensions) ? /** @type {Record<string, unknown>} */ (entry.extensions) : {};
        out.extensions = { ...extensions, relations: keyOfPlace ? relationsForFile(relations, keyOfPlace) : relations };
    }
    return out;
}

/**
 * @param {import('./entity-values.js').StoredEntity} e
 * @returns {Record<string, any>}
 */
export function entryObject(e) {
    /** @type {Map<string, unknown>} */
    const found = new Map();
    let order;
    let extOrder;
    /** @type {Map<string, unknown> | null} */
    let ext = null;
    /** @type {Map<string, unknown>} */
    const extFound = new Map();
    /** @type {Map<number, { text?: string, json?: string }>} */
    const items = new Map();
    for (const v of e.values) {
        if (typeof v.field === 'number' && v.field >= 1024) {
            items.set(v.field, v);
            continue;
        }
        if (v.field === WHOLE) return JSON.parse(/** @type {string} */ (v.json));
        if (v.field === ORDER) {
            order = v.text;
            continue;
        }
        if (v.field === EXTENSION_ORDER) {
            extOrder = v.text;
            continue;
        }
        const value = () => (v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));
        if (v.field === EXTENSIONS && v.json === '') {
            ext = extFound;
            found.set('extensions', null);
            continue;
        }
        const extName = typeof v.field === 'number' ? EXTENSION_NAME.get(v.field) : v.field.startsWith(EXTENSION_MARK) ? v.field.slice(1) : undefined;
        if (extName !== undefined) {
            extFound.set(extName, value());
            continue;
        }
        const name = typeof v.field === 'number' ? ENTRY_NAME.get(v.field) : v.field.startsWith(KEY_ESCAPE) ? v.field.slice(1) : v.field;
        if (name === undefined) continue;
        found.set(name, value());
    }
    if (ext !== null) {
        /** @type {Record<string, unknown>} */
        const o = {};
        for (const k of ordered(extensionCanonical([...extFound.keys()]), extOrder)) setOwn(o, k, extFound.get(k));
        found.set('extensions', o);
    }
    /** @type {Map<number, string[]>} */
    const lists = new Map();
    for (const { list, item } of [...e.items].sort((a, b) => a.position - b.position)) {
        if (!lists.has(list)) lists.set(list, []);
        lists.get(list)?.push(items.get(1024 + item * 8 + list)?.text ?? '');
    }
    for (const [list, texts] of lists) {
        const name = ENTRY_LIST_NAME.get(list);
        if (name !== undefined) found.set(name, texts);
    }
    const keys = ordered(entryCanonical([...found.keys()]), order);
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const k of keys) setOwn(out, k, found.get(k));
    return out;
}

/**
 * Without `originalData`, the card's lorebook that upstream keeps beside the entries it made of it.
 * @param {Record<string, unknown>} book
 */
function bookValues(book) {
    /** @type {Map<number | string, { text?: string, json?: string }>} */
    const values = new Map();
    const keys = Object.keys(book).filter(k => book[k] !== undefined && k !== 'originalData');
    for (const k of keys) {
        if (k === 'entries') continue;
        if (k === NAME_STYLE_KEY) {
            values.set(NAME_STYLE_FIELD, put(nameStyleToStore(book[k])));
            continue;
        }
        const shared = k === SHARED_NAME_STYLES_KEY ? sharedNameStylesOf(book[k]) : null;
        if (shared) {
            for (const { id, name, nameStyle } of shared) values.set(SHARED_NAME_STYLE_FIELD + id, { json: JSON.stringify({ name, nameStyle: nameStyleToStore(nameStyle ?? {}) }) });
            continue;
        }
        if (k === 'fonts' && isFontList(book[k])) continue;
        if (k === RELATION_ORDER && isRelationOrder(book[k])) continue;
        const kinds = k === RELATION_KINDS ? relationKindsOf(book[k]) : null;
        if (kinds) {
            for (const { id, name, mergingInto } of kinds) {
                values.set(relationKindField(id), { text: name });
                if (mergingInto !== undefined) values.set(relationKindMergeField(id), { text: String(mergingInto) });
            }
            continue;
        }
        values.set(ownKeyField(k), put(book[k]));
    }
    const order = orderValue(keys, bookCanonical(keys));
    if (order !== null) values.set(ORDER, { text: order });
    values.set(DEFINED, { json: '' });
    return { values, lists: new Map() };
}

/**
 * @typedef {object} StoredBook
 * @property {bigint} id
 * @property {import('./entity-values.js').StoredEntity | null} entity
 * @property {Listed[]} entries in list order
 * @property {import('./world-info/relation-order.js').RelationList[]} relationOrders of two relations or more
 */

/**
 * @param {() => import('./entity-values.js').Stamp} stamp
 */
function whoAndWhen(stamp) {
    const { time, session, user } = stamp();
    return { time, ...(session === undefined ? {} : { session }), ...(user === undefined ? {} : { user }) };
}

/**
 * @param {bigint} place
 * @param {{ entry: bigint, position: number, displayIndex: number | null }} value
 * @param {import('./entity-values.js').StoredEntity | null} own
 * @param {import('./entity-values.js').Writes} writes
 */
const placeRecords = (place, { entry, position, displayIndex }, own, writes) => basedOn(own, writes.json(
    place, PLACE_FIELD, JSON.stringify({ entry: String(entry), position, ...(displayIndex === null ? {} : { displayIndex }) }), undefined,
));

/**
 * @param {bigint} place
 * @param {unknown[]} relations
 * @param {import('./entity-values.js').StoredEntity | null} own
 * @param {import('./entity-values.js').Writes} writes
 */
function relationRecords(place, relations, own, writes) {
    if (relations.length === 0 && storedRelationsOf(own).length === 0) return [];
    return valueRecords(place, own, { values: new Map([[RELATIONS_FIELD, { json: JSON.stringify(relations) }]]), lists: new Map() }, writes);
}

export class WorldInfoEngine {
    /**
     * @param {import('./library-engine.js').LibraryEngine} lib
     */
    constructor(lib) {
        this.lib = lib;
        this.store = lib.store;
        this.jobs = new WorldbuildingJobs(this);
    }

    /**
     * @template T
     * @param {bigint[]} books
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    lane(books, write) {
        const sorted = [...new Set(books)].sort((a, b) => (a < b ? -1 : 1));
        const run = (/** @type {number} */ i) => (i === sorted.length ? write() : this.lib.serialized(TYPE.book, String(sorted[i]), () => run(i + 1)));
        return /** @type {Promise<T>} */ (run(0));
    }

    /**
     * The lane of what makes or fills the placeholder of a name (`placeholder`). It is taken before any `lane`.
     * @template T
     * @param {string} name
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    nameLane(name, write) {
        return this.lib.serialized(TYPE.book, `name:${bookKey(name)}`, write);
    }

    /**
     * @param {string} name
     * @returns {Promise<{ id: bigint, defined: boolean }[]>} by id
     */
    async named(name) {
        const stored = bookKey(name);
        return stored === '' ? [] : this.store.worldQuery('booksNamed', { name: stored });
    }

    /**
     * The lorebook meant by a name from outside, where there is no id: in upstream's files, in a card, in a command. Where
     * several have the name, it is the first of `own` that does, else the one made first.
     * @param {string} name
     * @param {bigint[]} [own] the lorebooks of the character it is about, the main one first
     * @returns {Promise<{ id: bigint } | null>}
     */
    async find(name, own = []) {
        const there = (await this.named(name)).filter(book => book.defined);
        if (there.length > 1 && own.length > 0) {
            /** @type {({ id: bigint } | null)[]} */
            const linked = await this.store.worldQuery('resolved', { ids: own });
            const mine = linked.find(book => there.some(({ id }) => id === book?.id));
            if (mine) return { id: mine.id };
        }
        return there.length > 0 ? { id: there[0].id } : null;
    }

    /**
     * What cards link that name a lorebook which isn't there. A lorebook that gets the name takes its place.
     * @param {string} name
     * @returns {Promise<bigint | null>}
     */
    async placeholder(name) {
        return (await this.named(name)).find(book => !book.defined)?.id ?? null;
    }

    /**
     * Records that make `book` take the place of the placeholder of `name`, if there is one.
     * @param {string} name
     * @param {bigint} book
     * @returns {Promise<object[]>}
     */
    async placeholderRecords(name, book) {
        const from = await this.placeholder(name);
        return from === null || from === book ? [] : [{ kind: 'bookForward', from, into: book }, { kind: 'entityDelete', entity: from }];
    }

    /**
     * @param {Actor | null | undefined} actor
     * @param {object[]} records
     * @returns {Promise<() => import('./entity-values.js').Stamp>}
     */
    stamper(actor, records) {
        return this.lib.stamper(actor, records);
    }

    /**
     * Those of `rows` whose entry is still there.
     * @param {{ id: bigint, entry: bigint, key: string, position: number, displayIndex: number | null }[]} rows
     * @returns {Promise<Listed[]>}
     */
    async withValues(rows) {
        const [entities, own] = await Promise.all([this.lib.entities(rows.map(r => r.entry)), this.lib.entities(rows.map(r => r.id), OWN_VALUES)]);
        return rows.flatMap(({ id, key, position, displayIndex }, i) => {
            const [entity, place] = [entities[i], own[i]];
            return entity && place ? [{ place: id, key, position, displayIndex, entity, own: place }] : [];
        });
    }

    /**
     * Everything in `book`, in list order.
     * @param {bigint} book
     * @returns {Promise<Listed[]>}
     */
    async listed(book) {
        /** @type {{ id: bigint, entry: bigint, key: string, position: number, displayIndex: number | null }[]} */
        const rows = [];
        let after;
        for (;;) {
            const page = await this.store.worldQuery('entries', { book, after, limit: 1000 });
            pushAll(rows, page.entries);
            if (!page.more) break;
            const last = rows[rows.length - 1];
            after = { position: last.position, place: last.id };
        }
        return this.withValues(rows);
    }

    /**
     * @param {bigint} book
     * @param {bigint[]} places
     * @returns {Promise<Map<bigint, Listed>>} without those not in `book` now
     */
    async listedAt(book, places) {
        if (places.length === 0) return new Map();
        /** @type {({ place: bigint, book: bigint, entry: bigint, key: string, position: number, displayIndex: number | null } | null)[]} */
        const found = await this.store.worldQuery('places', { ids: places });
        const rows = found.flatMap(p => (p && p.book === book ? [{ ...p, id: p.place }] : []));
        return new Map((await this.withValues(rows)).map(x => [x.place, x]));
    }

    /**
     * @param {bigint} id
     * @returns {Promise<StoredBook>}
     */
    async stored(id) {
        const [entity] = await this.lib.entities([id]);
        return { id, entity, entries: await this.listed(id), relationOrders: await this.relationOrders(id) };
    }

    /**
     * @param {bigint} book
     * @returns {Promise<import('./world-info/relation-order.js').RelationList[]>}
     */
    async relationOrders(book) {
        /** @type {import('./world-info/relation-order.js').RelationList[]} */
        const lists = [];
        /** @type {{ kind: number, target: bigint } | null} */
        let after = null;
        do {
            const page = await this.store.worldQuery('worldbuildingRelationOrders', { book, limit: 10_000, ...(after ? { afterKind: after.kind, afterTarget: after.target } : {}) });
            pushAll(lists, page.lists);
            after = page.next;
        } while (after);
        return lists;
    }

    /**
     * The name of a lorebook that isn't in the bin or a placeholder.
     * @param {bigint} book
     * @returns {Promise<string | null>}
     */
    async nameOf(book) {
        const [found] = await this.store.worldQuery('resolved', { ids: [book] });
        return found?.id === book && found.defined ? found.name : null;
    }

    /**
     * @param {bigint} book
     */
    async read(book) {
        return await this.nameOf(book) === null ? null : assembleBook(await this.stored(book));
    }

    /**
     * By name, those of one name by id.
     * @returns {Promise<{ id: bigint, name: string }[]>}
     */
    async all() {
        /** @type {{ id: bigint, name: string }[]} */
        const books = [];
        let after;
        for (;;) {
            const page = await this.store.worldQuery('books', { after, limit: 1000 });
            pushAll(books, page.books);
            if (!page.more) break;
            after = books[books.length - 1];
        }
        return books.sort((a, b) => compareBookKeys(a.name, b.name));
    }

    /**
     * @returns {Promise<{ file_id: string, name: string, extensions: object }[]>}
     */
    async list() {
        const books = await this.all();
        const entities = await this.lib.entities(books.map(b => b.id));
        return books.map((b, i) => {
            const entity = entities[i]?.damaged ? null : entities[i];
            const values = new Map((entity?.values ?? []).filter(v => typeof v.field === 'string').map(v => [v.field, v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json))]));
            const extensions = values.get('extensions');
            return {
                file_id: b.name,
                name: /** @type {string} */ (values.get('name') || b.name),
                extensions: typeof extensions === 'object' && extensions !== null ? extensions : {},
            };
        });
    }

    /**
     * For each entry, the lorebooks it is in and its place there. Lorebooks in the bin are left out.
     * @param {bigint[]} entries
     * @returns {Promise<{ place: bigint, book: bigint, name: string }[][]>}
     */
    async holders(entries) {
        return entries.length === 0 ? [] : this.store.worldQuery('entryPlaces', { entries });
    }

    /**
     * Records of a new entry in `book`.
     * @param {bigint} book
     * @param {{ place: bigint, key: string, position: number, displayIndex: number | null, next: unknown, targets: RelationTargets }} made
     * @param {import('./entity-values.js').Writes} writes
     */
    newEntryRecords(book, { place, key, position, displayIndex, next, targets }, writes) {
        const entry = this.lib.nextId++;
        return [
            ...valueRecords(entry, null, entryValues(next), writes),
            { kind: 'entityCreate', entity: entry, type: TYPE.entry, key: String(entry), added: 0 },
            ...placeRecords(place, { entry, position, displayIndex }, null, writes),
            ...relationRecords(place, relationsToStore(next, targets, []), null, writes),
            { kind: 'entityCreate', entity: place, type: TYPE.place, key: `${book}:${key}`, added: 0 },
        ];
    }

    /**
     * The `count` lowest entry numbers of `book` that no place has, not even one whose entry is in the bin.
     * @param {bigint} book
     * @param {number} count
     * @param {{ has(key: string): boolean }} [reserved] numbers to leave out
     * @returns {Promise<string[] | null>} null: not enough are left
     */
    async freeKeys(book, count, reserved = new Set()) {
        /** @type {string[]} */
        const free = [];
        let { freeKey: next } = await this.store.worldQuery('numbers', { book });
        while (free.length < count) {
            const tried = Array.from({ length: Math.min(count + 100, MAX_UID - next) }, (_, i) => String(next + i));
            if (tried.length === 0) return null;
            const taken = await this.lib.ids(TYPE.place, tried.map(key => `${book}:${key}`));
            pushAll(free, tried.filter((key, i) => taken[i] === null && !reserved.has(key)));
            next += tried.length;
        }
        return free.slice(0, count);
    }

    /**
     * Records that put an entry in `book` too, last in its order.
     * @param {bigint} book
     * @param {import('./entity-values.js').StoredEntity} entry
     * @param {string} key a free one
     * @param {{ maxIndex: number | null, lastPosition: number | null }} numbers `book`'s
     * @param {number} nth how many the same commit puts in before
     * @param {import('./entity-values.js').Writes} writes
     * @returns {{ place: bigint, records: object[] }}
     */
    putInRecords(book, entry, key, numbers, nth, writes) {
        // The commit would read its texts for the indexes of `book` and fail without naming it.
        if (entry.damaged) throw new DamagedItem(entry, 'entity');
        const place = this.lib.nextId++;
        const position = (numbers.lastPosition ?? 0) + POSITION_GAP * (nth + 1);
        const displayIndex = Math.max(-1, numbers.maxIndex ?? -1) + 1 + nth;
        return {
            place,
            records: [
                ...placeRecords(place, { entry: entry.id, position, displayIndex }, null, writes),
                { kind: 'entityCreate', entity: place, type: TYPE.place, key: `${book}:${key}`, added: 0 },
            ],
        };
    }

    /**
     * Records that make `book` show `next` for each. What belongs to the place (display order, relations) changes there in
     * either scope.
     * @param {bigint} book
     * @param {{ from: Listed, next: Record<string, unknown> }[]} changes
     * @param {EditScope} scope
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @returns {Promise<{ records: object[], copies: Map<bigint, bigint> }>} `copies`: by place, the entry it shows from now on
     */
    async changeRecords(book, changes, scope, stamp) {
        const listed = changes.map(({ from }) => from);
        const targets = await this.relationTargets(book, changes.map(({ next }) => next), listed, new Map(listed.map(x => [x.key, x.place])));
        const holders = scope === 'here' ? await this.holders(listed.map(x => x.entity.id)) : [];
        const writes = historyWrites(stamp);
        /** @type {object[]} */
        const records = [];
        /** @type {Map<bigint, bigint>} */
        const copies = new Map();
        for (const [i, { from, next }] of changes.entries()) {
            const values = entryValues(next);
            const shared = holders[i]?.some(holder => holder.book !== book) ?? false;
            if (shared && valueRecords(from.entity.id, from.entity, values).length > 0) {
                const copy = this.lib.nextId++;
                copies.set(from.place, copy);
                const count = BigInt(await this.store.worldQuery('entryChangeCount', { entry: from.entity.id }));
                const ids = await this.lib.nextIds();
                pushAll(records, basedOn(from.entity, [{ kind: 'entryCopy', entry: copy, from: from.entity.id, change: ids.change, changes: Number(count) }]));
                ids.change += count;
                pushAll(records, valueRecords(copy, from.entity, values, writes).map(record => ({ ...record, basis: null })));
            } else {
                pushAll(records, valueRecords(from.entity.id, from.entity, values, writes));
            }
            const displayIndex = displayIndexOf(next);
            if (copies.has(from.place) || displayIndex !== from.displayIndex) {
                pushAll(records, placeRecords(from.place, { entry: copies.get(from.place) ?? from.entity.id, position: from.position, displayIndex }, from.own, writes));
            }
            pushAll(records, relationRecords(from.place, relationsToStore(next, targets, storedRelationsOf(from.own)), from.own, writes));
        }
        return { records, copies };
    }

    /**
     * Records that take entries out of `book`, or delete them everywhere. One that no other lorebook has goes to the bin
     * either way.
     * @param {bigint} book
     * @param {Listed[]} listed
     * @param {'takeOut' | 'delete'} how
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @param {bigint | null} set what `restoreSet` finds them by
     * @returns {Promise<object[]>}
     */
    async removeRecords(book, listed, how, stamp, set) {
        const holders = how === 'delete' ? [] : await this.holders(listed.map(x => x.entity.id));
        return listed.flatMap(({ place, entity }, i) => {
            const elsewhere = holders[i]?.some(holder => holder.book !== book) ?? false;
            return [
                elsewhere ? { kind: 'histEntityDelete', entity: place, ...stamp() } : { kind: 'binned', entity: entity.id, ...whoAndWhen(stamp) },
                ...(set === null ? [] : [{ kind: 'deletedIn', entry: place, book, set }]),
            ];
        });
    }

    /**
     * Records that make the lorebook what `data` (a world file) says. Its entries are matched by key; one whose key
     * belongs to an entry in the bin gets a free one.
     * @param {bigint} id
     * @param {StoredBook | null} s
     * @param {Record<string, unknown>} data
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @returns {Promise<object[]>}
     */
    async bookRecords(id, s, data, stamp) {
        const records = valueRecords(id, s?.entity ?? null, await this.withKindsKeptRelationsNeed(id, withBookOwnFields(bookValues(data), s?.entity ?? null), s?.entity ?? null));
        const raw = typeof data.entries === 'object' && data.entries !== null ? /** @type {Record<string, unknown>} */ (data.entries) : {};
        const incoming = Object.entries(raw).filter(([, entry]) => entry !== undefined);
        const stored = new Map((s?.entries ?? []).map(x => [x.key, x]));
        /** @type {Map<string, bigint>} */
        const placeOfKey = new Map(incoming.map(([key]) => [key, stored.get(key)?.place ?? this.lib.nextId++]));
        const added = incoming.map(([key]) => key).filter(key => !stored.has(key));
        const heldBy = s && added.length > 0 ? await this.lib.ids(TYPE.place, added.map(key => `${id}:${key}`)) : [];
        const unusable = added.filter((_, i) => (heldBy[i] ?? null) !== null);
        const others = unusable.length > 0 ? await this.freeKeys(id, unusable.length, placeOfKey) : [];
        if (!others) throw new Error(NO_FREE_NUMBER);
        const keyInstead = new Map(unusable.map((key, i) => [key, others[i]]));
        const targets = { placeOfKey, liveAfter: new Set([...placeOfKey.values()].map(String)), kinds: relationKindIds(data) };
        pushAll(records, await this.removeRecords(id, [...stored.values()].filter(x => !placeOfKey.has(x.key)), 'takeOut', stamp, null));
        const positions = placeEntries(incoming.map(([key]) => key), new Map([...stored].map(([key, x]) => [key, x.position])));
        const writes = historyWrites(stamp);
        /** @type {{ id: bigint, before: unknown, after: unknown }[]} */
        const related = [];
        for (const [key, next] of incoming) {
            const place = /** @type {bigint} */ (placeOfKey.get(key));
            const had = stored.get(key);
            const before = storedRelationsOf(had?.own ?? null);
            const relations = relationsToStore(next, targets, before);
            related.push({ id: place, before, after: relations });
            const displayIndex = displayIndexOf(next);
            const position = /** @type {number} */ (positions.get(key) ?? had?.position);
            if (!had) {
                pushAll(records, this.newEntryRecords(id, { place, key: keyInstead.get(key) ?? key, position, displayIndex, next, targets }, writes));
                continue;
            }
            pushAll(records, valueRecords(had.entity.id, had.entity, entryValues(next), writes));
            if (position !== had.position || displayIndex !== had.displayIndex) pushAll(records, placeRecords(place, { entry: had.entity.id, position, displayIndex }, had.own, writes));
            pushAll(records, relationRecords(place, relations, had.own, writes));
        }
        const order = data[RELATION_ORDER];
        if (isRelationOrder(order) && order.length > 0) {
            const placeOf = (/** @type {string | number} */ uid) => placeOfKey.get(String(uid));
            const lists = relationListsAfter(s?.relationOrders ?? [], related);
            for (const { kind, target, entries } of order) {
                const list = lists.find(one => one.kind === kind && one.target === placeOf(target));
                if (list) pushAll(records, relationPlaces(list, entries.map(placeOf).filter(place => place !== undefined)));
            }
        }
        return records;
    }

    /**
     * Makes a new lorebook, whether or not others have its name. A placeholder of the name becomes it.
     * @param {string} name
     * @param {Record<string, unknown>} data
     * @param {Actor | null} [actor]
     * @param {(id: bigint, records: object[]) => Promise<unknown>} [commit] has to commit `records`, with what belongs with them
     * @returns {Promise<{ book: bigint, unreachableLoops: UnreachableLoop[] }>}
     */
    create(name, data, actor = null, commit = (_id, records) => this.store.commit(records)) {
        [name, data] = wellFormed([name, data]);
        return this.nameLane(name, async () => {
            const filled = await this.placeholder(name);
            const id = filled ?? this.lib.nextId++;
            /** @type {object[]} */
            const keyed = [];
            const records = await this.bookRecords(id, filled === null ? null : await this.stored(id), data, await this.stamper(actor, keyed));
            const made = filled === null ? newBookRecords(id, name) : [];
            await commit(id, [...keyed, ...made, ...records]);
            return { book: id, unreachableLoops: await this.unreachableLoops(id, records) };
        });
    }

    /**
     * Makes `book` what `data` (a world file) says; its name stays.
     * @param {bigint} book
     * @param {Record<string, unknown>} data
     * @param {Actor | null} [actor]
     * @returns {Promise<{ records: number, unreachableLoops: UnreachableLoop[] } | 'missing'>}
     */
    replace(book, data, actor = null) {
        return this.inWorld(book, async () => {
            /** @type {object[]} */
            const keyed = [];
            const records = await this.bookRecords(book, await this.stored(book), wellFormed(data), await this.stamper(actor, keyed));
            if (records.length > 0) await this.store.commit([...keyed, ...records]);
            return { records: records.length, unreachableLoops: await this.unreachableLoops(book, records) };
        });
    }

    /**
     * @param {bigint} book
     * @returns {Promise<import('./settings-documents.js').BookChooser[]>}
     */
    async choosers(book) {
        /** @type {import('./settings-documents.js').BookChooser[]} */
        const found = [];
        let after;
        for (;;) {
            const page = await this.store.worldQuery('choosers', { book, after, limit: 1000 });
            pushAll(found, page.choosers);
            if (!page.more) break;
            after = found[found.length - 1].owner;
        }
        return found;
    }

    /**
     * Puts the lorebook in the bin. What links to it keeps the link, which names nothing until it is back.
     * @param {bigint} book
     * @param {Actor | null} [actor]
     * @returns {Promise<{ choosers: import('./settings-documents.js').BookChooser[] } | 'missing'>}
     */
    delete(book, actor = null) {
        return this.inWorld(book, async () => {
            const choosers = await this.choosers(book);
            /** @type {object[]} */
            const records = [];
            records.push({ kind: 'binned', entity: book, ...whoAndWhen(await this.stamper(actor, records)) });
            await this.store.commit(records);
            return { choosers };
        });
    }

    /**
     * Brings a lorebook back from the bin.
     * @param {bigint} book
     * @returns {Promise<{ choosers: import('./settings-documents.js').BookChooser[] } | 'missing'>}
     */
    async undelete(book) {
        const { type, name } = await readableOf(this.store, book);
        if (type !== TYPE.book) return 'missing';
        const done = await this.nameLane(name ?? '', async () => {
            if (await this.store.chatQuery('binContents', { entity: book, limit: 1 }) === null) return 'missing';
            await this.store.commit([{ kind: 'binRestored', entity: book }, ...await this.placeholderRecords(name ?? '', book)]);
            return { choosers: await this.choosers(book) };
        });
        if (done !== 'missing') this.jobs.start(book);
        return done;
    }

    /**
     * Follows up on a lorebook that came back from the bin with what it was deleted with.
     * @param {bigint} book
     */
    async restored(book) {
        const name = await this.nameOf(book);
        if (name === null) return;
        await this.nameLane(name, async () => {
            const records = await this.placeholderRecords(name, book);
            if (records.length > 0) await this.store.commit(records);
        });
        this.jobs.start(book);
    }

    /**
     * @param {bigint} book
     * @param {string} name
     * @returns {Promise<'ok' | 'missing'>}
     */
    rename(book, name) {
        const to = bookKey(name);
        return this.nameLane(to, () => this.inWorld(book, async () => {
            if (await this.nameOf(book) !== to) {
                await this.store.commit([...await this.placeholderRecords(to, book), nameRecord(book, to)]);
            }
            return /** @type {const} */ ('ok');
        }));
    }

    /**
     * @param {bigint} book
     * @param {bigint} place
     * @param {{ shown?: boolean }} [o] `shown`: null for a damaged entry instead of throwing
     * @returns {Promise<Listed | null>}
     */
    async entryIn(book, place, { shown = false } = {}) {
        const found = (await this.listedAt(book, [place])).get(place) ?? null;
        return shown && (found?.entity.damaged || found?.own.damaged) ? null : found;
    }

    /**
     * Applies `edit` to an entry. With `baseVersion` (the entry's), `edit` runs on the entry at that version and is
     * merged with other sessions' changes since; unmergeable fields return a conflict.
     * @param {bigint} book
     * @param {bigint} place
     * @param {(current: Record<string, unknown>) => Record<string, unknown> | { rejected: string }} edit
     * @param {Actor | null} [actor]
     * @param {bigint | null} [baseVersion]
     * @param {EditScope} [scope]
     * @returns {Promise<'missing' | 'no entry' | { rejected: string } | { conflict: EntryConflict } | { undo: EntryUndo | null }>} `undo`: for `undoEdit`;
     *   null if the entry's own values didn't change
     */
    editEntryById(book, place, edit, actor = null, baseVersion = null, scope = 'everywhere') {
        return this.inWorld(book, async () => {
            const from = await this.entryIn(book, place);
            if (!from) return 'no entry';
            const current = entryAsWorld(from);
            const over = baseVersion === null ? { next: edit(current) } : await this.editOver(from, current, edit, actor, baseVersion);
            if ('conflict' in over) return over;
            const { next } = over;
            if (typeof next.rejected === 'string') return { rejected: next.rejected };
            /** @type {object[]} */
            const records = [];
            const { records: changed, copies } = await this.changeRecords(book, [{ from, next: { ...next, uid: current.uid } }], scope, await this.stamper(actor, records));
            if (changed.length === 0) return { undo: null };
            const was = from.entity.id;
            const shown = copies.get(place) ?? was;
            const [before] = await this.lastChanges([was]);
            await this.store.commit([...records, ...changed]);
            const [after] = await this.lastChanges([shown]);
            if (shown !== was) return { undo: { was: String(was), copy: String(shown), after: String(after) } };
            return { undo: before === after ? null : { before: String(before), after: String(after) } };
        });
    }

    /**
     * @param {bigint[]} entities
     * @returns {Promise<bigint[]>}
     */
    lastChanges(entities) {
        return this.store.worldQuery('lastChanges', { entities });
    }

    /**
     * Undoes an edit of an entry. What others changed in it since stays; a field changed since that the edit changed too is a
     * conflict. An edit made here is undone by showing the entry there was before, as long as the copy wasn't changed or put
     * elsewhere.
     * @param {bigint} book
     * @param {bigint} place
     * @param {EntryUndo} undo
     * @param {Actor | null} [actor]
     * @returns {Promise<'missing' | 'no entry' | { rejected: string } | { conflict: EntryConflict } | { undo: EntryUndo | null }>}
     */
    async undoEdit(book, place, undo, actor = null) {
        if ('copy' in undo) return this.undoCopy(book, place, undo, actor);
        /** @type {{ rejected: string } | null} */
        let gone = null;
        const asOf = async (/** @type {Listed} */ from, /** @type {string} */ version) => {
            const entity = entityAsOf(from.entity, await this.store.worldQuery('entryChangesSince', { entity: from.entity.id, since: BigInt(version) }));
            return entity && entryAsWorld({ ...from, entity });
        };
        return this.inWorld(book, async () => {
            const from = await this.entryIn(book, place);
            if (!from) return 'no entry';
            const [mine, base, [version]] = await Promise.all([asOf(from, undo.before), asOf(from, undo.after), this.lastChanges([from.entity.id])]);
            if (!mine || !base) gone = { rejected: CHANGED_SINCE };
            if (gone || !mine || !base) return gone ?? { rejected: CHANGED_SINCE };
            const current = entryAsWorld(from);
            const merged = mergeEntry(base, mine, current);
            if ('conflicts' in merged) return { conflict: { version, fields: merged.conflicts } };
            /** @type {object[]} */
            const records = [];
            const { records: changed } = await this.changeRecords(book, [{ from, next: merged.merged }], 'everywhere', await this.stamper(actor, records));
            if (changed.length === 0) return { undo: null };
            await this.store.commit([...records, ...changed]);
            const [after] = await this.lastChanges([from.entity.id]);
            return { undo: { before: String(version), after: String(after) } };
        });
    }

    /**
     * @param {bigint} book
     * @param {bigint} place
     * @param {{ was: string, copy: string, after: string }} undo
     * @param {Actor | null} actor
     * @returns {Promise<'missing' | 'no entry' | { rejected: string } | { undo: null }>}
     */
    undoCopy(book, place, undo, actor) {
        return this.inWorld(book, async () => {
            const from = await this.entryIn(book, place);
            if (!from) return 'no entry';
            const [was, copy] = [BigInt(undo.was), BigInt(undo.copy)];
            const [[version], [ofCopy, ofWas], [entity]] = await Promise.all([this.lastChanges([copy]), this.holders([copy, was]), this.lib.entities([was])]);
            const untouched = from.entity.id === copy && String(version) === undo.after && ofCopy.length === 1;
            if (!untouched || !entity || entity.binned || ofWas.some(holder => holder.book === book)) return { rejected: CHANGED_SINCE };
            /** @type {object[]} */
            const records = [];
            const writes = historyWrites(await this.stamper(actor, records));
            await this.store.commit([
                ...records,
                ...placeRecords(place, { entry: was, position: from.position, displayIndex: from.displayIndex }, from.own, writes),
                { kind: 'entityDelete', entity: copy },
            ]);
            return { undo: null };
        });
    }

    /**
     * @param {Listed} from
     * @param {Record<string, unknown>} current the current entry, world entry form
     * @param {(current: Record<string, unknown>) => Record<string, unknown> | { rejected: string }} edit
     * @param {Actor | null} actor
     * @param {bigint} baseVersion
     * @returns {Promise<{ next: Record<string, unknown> | { rejected: string } } | { conflict: EntryConflict }>}
     */
    async editOver(from, current, edit, actor, baseVersion) {
        const entity = from.entity.id;
        const [version] = await this.lastChanges([entity]);
        if (version === baseVersion) return { next: edit(current) };
        const [session] = actor?.session ? await this.store.chatQuery('ids', { space: SPACE.session, keys: [actor.session] }) : [null];
        /** @type {import('./world-info/entry-merge.js').SlotSince[]} */
        const since = await this.store.worldQuery('entryChangesSince', { entity, since: baseVersion, ...(session === null ? {} : { session }) });
        if (since.length === 0) return { next: edit(current) };
        const was = entityAsOf(from.entity, since);
        const base = was ? entryAsWorld({ ...from, entity: was }) : current;
        const mine = edit(base);
        if (typeof mine.rejected === 'string') return { next: mine };
        const merged = was ? mergeEntry(base, mine, current) : { conflicts: unmerged(mine, current) };
        if ('merged' in merged) return { next: merged.merged };
        return { conflict: { version, fields: merged.conflicts } };
    }

    /**
     * Records that give places of `book` other display indexes.
     * @param {bigint} book
     * @param {{ entry: bigint, displayIndex: number }[]} moved `entry`: the place, as the engine's queries call it
     * @param {import('./entity-values.js').Writes} writes
     */
    async displayIndexRecords(book, moved, writes) {
        const listed = await this.listedAt(book, moved.map(m => m.entry));
        return moved.flatMap(({ entry: place, displayIndex }) => {
            const x = listed.get(place);
            return !x || x.displayIndex === displayIndex ? [] : placeRecords(place, { entry: x.entity.id, position: x.position, displayIndex }, x.own, writes);
        });
    }

    /**
     * Moves `place` to right after `after` (first if null) in one commit, shifting entries that tie with `after` and
     * follow it.
     * @param {bigint} book
     * @param {bigint} place
     * @param {bigint | null} after
     * @param {Actor | null} [actor]
     * @returns {Promise<'ok' | 'missing' | 'no entry' | { rejected: string }>}
     */
    placeInWorldOrder(book, place, after, actor = null) {
        return this.inWorld(book, async () => {
            if (!(await this.entryIn(book, place))) return 'no entry';
            if (after === place) return 'ok';
            /** @type {{ rejected: string } | { displayIndex: number, moved: { entry: bigint, displayIndex: number }[] }} */
            const placed = await this.store.worldQuery('worldbuildingPositionAfter', { book, after, first: after === null });
            if ('rejected' in placed) return { rejected: placed.rejected };
            /** @type {object[]} */
            const records = [];
            const moved = [{ entry: place, displayIndex: placed.displayIndex }, ...placed.moved.filter(m => m.entry !== place)];
            const changed = await this.displayIndexRecords(book, moved, historyWrites(await this.stamper(actor, records)));
            if (changed.length > 0) await this.store.commit([...records, ...changed]);
            return 'ok';
        });
    }

    /**
     * Renumbers every entry's `order` by `sort`: the first gets `start`, each next `step` less (min 0), or more when
     * `ascending`. Reads all, then commits in chunks, inside the world's lane so no other write interleaves.
     * @param {bigint} book
     * @param {{ by: string, descending: boolean }} sort
     * @param {{ start: number, step: number, ascending: boolean }} numbering
     * @param {Actor | null} [actor]
     * @param {EditScope} [scope]
     * @returns {Promise<{ changed: number } | 'missing'>}
     */
    applySortAsOrder(book, sort, { start, step, ascending }, actor = null, scope = 'everywhere') {
        return this.inWorld(book, async () => {
            /** @type {bigint[]} */
            const sorted = [];
            for (;;) {
                /** @type {bigint[]} */
                const page = await this.store.worldQuery('worldbuildingSorted', { book, sort: sort.by, descending: sort.descending, firstRank: sorted.length, limit: RELATION_CHANGES_PER_STEP });
                sorted.push(...page);
                if (page.length < RELATION_CHANGES_PER_STEP) break;
            }
            let changed = 0;
            for (let at = 0; at < sorted.length; at += RELATION_CHANGES_PER_STEP) {
                const chunk = sorted.slice(at, at + RELATION_CHANGES_PER_STEP);
                const listed = await this.listedAt(book, chunk);
                const changes = chunk.flatMap((place, i) => {
                    const from = listed.get(place);
                    if (!from) return [];
                    const order = ascending ? start + (at + i) * step : Math.max(start - (at + i) * step, 0);
                    const entry = entryAsWorld(from);
                    return entry.order === order ? [] : [{ from, next: { ...entry, order } }];
                });
                if (changes.length === 0) continue;
                /** @type {object[]} */
                const records = [];
                const made = await this.changeRecords(book, changes, scope, await this.stamper(actor, records));
                await this.store.commit([...records, ...made.records]);
                changed += changes.length;
            }
            return { changed };
        });
    }

    /**
     * Creates an entry right after `after` (last if null), with optional `relation`, in one commit, shifting entries
     * that tie with `after` and follow it.
     * @param {bigint} book
     * @param {{ after: bigint | null, entry: Record<string, unknown>, relation: { kind: number, target: bigint } | null }} made
     * @param {number} loopCheckLimit
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: bigint, uid: string, unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing'>} `entry`:
     *   its place
     */
    createEntryIn(book, made, loopCheckLimit, actor = null) {
        return this.inWorld(book, () => this.createInLane(book, made, loopCheckLimit, actor));
    }

    /**
     * Duplicates an entry (fields, keys, relations) right after the original.
     * @param {bigint} book
     * @param {bigint} place
     * @param {number} loopCheckLimit
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: bigint, uid: string, unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing' | 'no entry'>}
     */
    duplicateIn(book, place, loopCheckLimit, actor = null) {
        return this.inWorld(book, async () => {
            const from = await this.entryIn(book, place);
            return from ? this.createInLane(book, { after: place, entry: entryAsWorld(from), relation: null }, loopCheckLimit, actor) : 'no entry';
        });
    }

    /**
     * Write step of `createEntryIn`; must run in the book's lane.
     * @param {bigint} book
     * @param {{ after: bigint | null, entry: Record<string, unknown>, relation: { kind: number, target: bigint } | null }} creation
     * @param {number} loopCheckLimit
     * @param {Actor | null} actor
     * @returns {Promise<{ entry: bigint, uid: string, unreachableLoops: UnreachableLoop[] } | { rejected: string }>}
     */
    async createInLane(book, { after, entry, relation }, loopCheckLimit, actor) {
        const numbers = await this.store.worldQuery('numbers', { book });
        if (numbers.freeKey >= MAX_UID) return { rejected: NO_FREE_NUMBER };
        /** @type {{ rejected: string } | { displayIndex: number, moved: { entry: bigint, displayIndex: number }[] }} */
        const placed = await this.store.worldQuery('worldbuildingPositionAfter', { book, after });
        if ('rejected' in placed) return { rejected: placed.rejected };
        let next = entry;
        if (relation) {
            /** @type {{ rejected: string } | { json: string }} */
            const made = await this.store.worldQuery('worldbuildingRelationsOfNewEntry', { book, kind: relation.kind, target: relation.target });
            if ('rejected' in made) return { rejected: made.rejected };
            next = /** @type {Record<string, unknown>} */ (withRelationsList(entry, JSON.parse(made.json)));
        }
        const key = String(numbers.freeKey);
        const place = this.lib.nextId++;
        const targets = await this.relationTargets(book, [next], [], new Map([[key, place]]));
        /** @type {object[]} */
        const records = [];
        const writes = historyWrites(await this.stamper(actor, records));
        const position = (numbers.lastPosition ?? 0) + POSITION_GAP;
        pushAll(records, this.newEntryRecords(book, { place, key, position, displayIndex: placed.displayIndex, next, targets }, writes));
        pushAll(records, await this.displayIndexRecords(book, placed.moved, writes));
        await this.store.commit(records);
        return { entry: place, uid: key, unreachableLoops: await this.unreachableLoops(book, records, [], loopCheckLimit) };
    }

    /**
     * Takes an entry out of `book`, or deletes it everywhere. Undone with `restoreIn` or `restoreSet`.
     * @param {bigint} book
     * @param {bigint} place
     * @param {'takeOut' | 'delete'} how
     * @param {Actor | null} [actor]
     * @param {bigint | null} [set] delete id the entry is stored under for undo
     * @returns {Promise<{ binned: boolean, unreachableLoops: UnreachableLoop[] } | 'missing' | 'no entry'>} `binned`: it went to the bin
     */
    removeEntry(book, place, how, actor = null, set = null) {
        return this.inWorld(book, async () => {
            const from = await this.entryIn(book, place);
            if (!from) return 'no entry';
            return { binned: how === 'delete' || (await this.holders([from.entity.id]))[0].every(holder => holder.book === book), ...(await this.removeInLane(book, [from], how, actor, set)) };
        });
    }

    /**
     * Must run in the book's lane. `also` is committed with it.
     * @param {bigint} book
     * @param {Listed[]} listed
     * @param {'takeOut' | 'delete'} how
     * @param {Actor | null} actor
     * @param {bigint | null} set
     * @param {object[]} [also]
     * @returns {Promise<{ unreachableLoops: UnreachableLoop[] }>}
     */
    async removeInLane(book, listed, how, actor, set, also = []) {
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(actor, records);
        const sources = await this.sourcesOf(book, listed);
        const removed = await this.removeRecords(book, listed, how, stamp, set);
        if (removed.length + also.length > 0) await this.store.commit([...records, ...removed, ...also]);
        if (removed.length > 0) this.jobs.start(book);
        return { unreachableLoops: await this.unreachableLoops(book, [], sources) };
    }

    /**
     * Places with a relation to one of `listed`.
     * @param {bigint} book
     * @param {Listed[]} listed
     * @returns {Promise<bigint[]>}
     */
    async sourcesOf(book, listed) {
        return listed.length === 0 ? [] : this.store.worldQuery('worldbuildingSourcesTargeting', { book, entities: listed.map(x => x.place), limit: RELATION_CHANGES_PER_STEP });
    }

    /**
     * Puts an entry in another lorebook too; with `takeOut`, moves it there. Its relations stay behind, since they are
     * between places of one lorebook.
     * @param {bigint} book
     * @param {bigint} place
     * @param {bigint} toBook
     * @param {{ takeOut: boolean, set?: bigint | null }} how `set`: delete id under which taking it out is stored
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: bigint, unreachableLoops: UnreachableLoop[] } | 'missing' | 'no entry' | { rejected: string }>} `entry`: its
     *   place in `toBook`
     */
    putIn(book, place, toBook, { takeOut, set = null }, actor = null) {
        return this.transferLane(book, toBook, async () => {
            const from = await this.entryIn(book, place);
            if (!from) return 'no entry';
            const numbers = await this.store.worldQuery('numbers', { book: toBook });
            if (numbers.freeKey >= MAX_UID) return { rejected: 'That world has no free entry number left.' };
            if ((await this.holders([from.entity.id]))[0].some(holder => holder.book === toBook)) return { rejected: 'This entry is in that world already.' };
            /** @type {object[]} */
            const records = [];
            const stamp = await this.stamper(actor, records);
            const sources = takeOut ? await this.sourcesOf(book, [from]) : [];
            const put = this.putInRecords(toBook, from.entity, String(numbers.freeKey), numbers, 0, historyWrites(stamp));
            pushAll(records, put.records);
            if (takeOut) pushAll(records, movedOutRecords(book, [from], stamp, set, new Map([[place, put.place]])));
            await this.store.commit(records);
            if (takeOut) this.jobs.start(book);
            return { entry: put.place, unreachableLoops: await this.unreachableLoops(book, [], sources) };
        });
    }

    /**
     * Undoes `putIn`: takes the entry out of `toBook` again, and for a move puts it back where it was.
     * @param {bigint} toBook
     * @param {bigint} place in `toBook`
     * @param {{ book: bigint, set: bigint } | null} from where it was moved from, and the delete id of that
     * @param {Actor} actor
     * @returns {Promise<{ unreachableLoops: UnreachableLoop[] } | 'missing' | 'no entry' | { rejected: string }>} `unreachableLoops`: in
     *   the lorebook a moved entry went back to, else in `toBook`
     */
    async undoPutIn(toBook, place, from, actor) {
        const done = from ? await this.restoreSet(from.book, from.set, actor) : await this.removeEntry(toBook, place, 'takeOut', actor);
        if (typeof done === 'string' || 'rejected' in done) return done;
        return 'restored' in done && done.restored === 0 ? 'no entry' : { unreachableLoops: done.unreachableLoops };
    }

    /**
     * What the entries of these places are called and have, wherever the places are; null for one that is gone, in the bin, or
     * can't be read because it or its book is damaged.
     * @param {bigint[]} entries ids of entries, not of places
     * @returns {Promise<({ entry: string, comment: unknown, key: unknown, content: unknown, books: { id: string, name: string, place: string }[] } | null)[]>}
     */
    async describeEntries(entries) {
        const [entities, holders] = await Promise.all([this.lib.entities(entries), this.holders(entries)]);
        return entities.map((e, i) => {
            if (!e || e.damaged || e.type !== TYPE.entry || holders[i].length === 0) return null;
            const { comment, key, content } = entryObject(e);
            return { entry: String(e.id), comment, key, content, books: holders[i].map(({ book, name, place }) => ({ id: String(book), name, place: String(place) })) };
        });
    }

    /**
     * Entries as upstream's extensions name them: by lorebook name and uid.
     * @param {{ world: string, uid: string | number }[]} entries
     * @returns {Promise<({ book: bigint, place: bigint, entry: bigint } | null)[]>}
     */
    async entryRefs(entries) {
        /** @type {Map<string, bigint | null>} */
        const books = new Map();
        for (const world of new Set(entries.map(entry => entry.world))) {
            books.set(world, (await this.find(world))?.id ?? null);
        }
        const keys = entries.map(({ world, uid }) => (books.get(world) == null ? null : `${books.get(world)}:${uid}`));
        const named = keys.filter(key => key !== null);
        const places = named.length ? await this.lib.ids(TYPE.place, named) : [];
        const placeOf = new Map(named.map((key, i) => [key, places[i]]));
        const ids = places.filter(place => place !== null);
        /** @type {({ place: bigint, book: bigint, entry: bigint } | null)[]} */
        const found = ids.length ? await this.store.worldQuery('places', { ids }) : [];
        const byPlace = new Map(found.flatMap(p => (p ? [[p.place, { book: p.book, place: p.place, entry: p.entry }]] : [])));
        return keys.map(key => byPlace.get(/** @type {bigint} */ (key === null ? null : placeOf.get(key))) ?? null);
    }

    /**
     * Brings back an entry that was taken out of `book` or deleted; a deleted one comes back in all its lorebooks.
     * @param {bigint} book
     * @param {bigint} place
     * @param {Actor | null} [actor]
     * @returns {Promise<{ unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing' | 'no entry'>}
     */
    restoreIn(book, place, actor = null) {
        return this.inWorld(book, async () => {
            const done = await this.restoreOne(book, place, actor);
            return done === 'ok' ? { unreachableLoops: await this.unreachableLoops(book, [], [place]) } : done;
        });
    }

    /**
     * Restores one deleted entry, keeping its uid if free. Must run in the book's lane.
     * @param {bigint} book
     * @param {bigint} place
     * @param {Actor | null} actor
     * @returns {Promise<'ok' | 'no entry' | { rejected: string }>}
     */
    async restoreOne(book, place, actor) {
        const find = async () => {
            const { entries: [d] } = await this.store.worldQuery('deleted', { book, after: place - 1n, limit: 1 });
            return d?.id === place ? /** @type {{ entry: bigint, key: string, binned: boolean }} */ (d) : null;
        };
        const found = await find();
        if (!found) return 'no entry';
        if (found.binned) await this.store.commit([{ kind: 'binRestored', entity: found.entry }]);
        // An entry that was taken out of here before it was deleted comes back only where it still was.
        const out = found.binned ? await find() : found;
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(actor, records);
        if (out) {
            if ((await this.holders([out.entry]))[0].some(holder => holder.book === book)) return { rejected: 'This entry is in the world again already.' };
            let uid = out.key;
            const [taken] = await this.lib.ids(TYPE.place, [`${book}:${uid}`]);
            if (taken !== null) {
                const { freeKey } = await this.store.worldQuery('numbers', { book });
                if (freeKey >= MAX_UID) return { rejected: NO_FREE_NUMBER };
                uid = String(freeKey);
            }
            records.push({ kind: 'histRestore', entity: place, type: TYPE.place, key: `${book}:${uid}`, added: 0, ...stamp() });
        }
        const kept = await this.store.worldQuery('worldbuildingRelationsRetained', { book, entity: place });
        if (kept !== null) pushAll(records, historyWrites(stamp).json(place, RELATIONS_FIELD, kept.json, undefined));
        if (out || kept !== null) await this.store.commit(records);
        this.jobs.start(book);
        return 'ok';
    }

    /**
     * New delete id: the next change id, which the delete's first deletion uses, so it is unique among deletes.
     * @returns {Promise<bigint>}
     */
    async newDeleteSet() {
        return (await this.lib.nextIds()).change;
    }

    /**
     * Restores the entries deleted, taken out or moved away under `set`, stopping that first if still running. Moved ones are
     * taken out of where they went. The first chunk runs in this request, the rest as a job.
     * @param {bigint} book
     * @param {bigint} set
     * @param {Actor} actor
     * @returns {Promise<{ restored: number, unreachableLoops: UnreachableLoop[] } | 'missing' | { rejected: string }>}
     */
    async restoreSet(book, set, actor) {
        return this.inWorld(book, async () => {
            const [bookEntity] = await this.lib.entities([book]);
            const jobs = bulkJobFields(bookEntity?.values ?? []);
            const deleting = jobs.filter(({ state }) => state.set === String(set));
            if (deleting.length > 0) {
                await this.store.commit(deleting.flatMap(({ job }) => [
                    { kind: 'valueDelete', entity: book, field: `${BULK_JOB_FIELD}${job}` },
                    { kind: 'valueDelete', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}` },
                ]));
            }
            const job = 1 + Math.max(0, ...jobs.map(field => field.job));
            /** @type {BulkJob} */
            const state = { action: { restoreSet: String(set) }, selected: { entries: [] }, except: [], actor };
            const step = await this.restoreChunk(book, job, state, false);
            if ('rejected' in step) return step;
            if (step.more) this.jobs.start(book);
            return { restored: step.restored, unreachableLoops: step.unreachableLoops };
        }, await this.movedInto(book, set));
    }

    /**
     * @param {bigint} book
     * @param {bigint} set
     * @returns {Promise<bigint[]>} the lorebooks that the next chunk of restoring `set` takes entries out of
     */
    async movedInto(book, set) {
        const gone = await this.nextDeletedIn(book, set);
        const ids = gone.flatMap(({ into }) => into ?? []);
        /** @type {({ book: bigint } | null)[]} */
        const places = ids.length ? await this.store.worldQuery('places', { ids }) : [];
        return [...new Set(places.flatMap(place => place?.book ?? []))];
    }

    /**
     * @param {bigint} book
     * @param {bigint} set
     * @returns {Promise<{ place: bigint, into: bigint | null }[]>} `into`: the place that moving it made in another lorebook
     */
    nextDeletedIn(book, set) {
        return this.store.worldQuery('deletedIn', { book, set, limit: RELATION_CHANGES_PER_STEP });
    }

    /**
     * One chunk of a restore job: one commit per entry, then the job fields, written if more is left, else deleted
     * (if `stored`). Must run in the lanes of the book and of those `movedInto` gives.
     * @param {bigint} book
     * @param {number} job
     * @param {BulkJob} state
     * @param {boolean} stored
     * @returns {Promise<{ restored: number, more: boolean, unreachableLoops: UnreachableLoop[] } | { rejected: string }>}
     */
    async restoreChunk(book, job, state, stored) {
        const set = BigInt(/** @type {{ restoreSet: string }} */ (state.action).restoreSet);
        const [gone, targets] = [await this.nextDeletedIn(book, set), await this.movedInto(book, set)];
        const back = [];
        const moved = [];
        /** @type {{ rejected: string } | null} */
        let rejected = null;
        for (const { place, into } of gone) {
            const done = await this.restoreOne(book, place, state.actor);
            if (done === 'ok') {
                back.push(place);
                if (into !== null) moved.push(into);
            } else if (done !== 'no entry') {
                rejected = done;
            }
        }
        for (const target of targets) {
            await this.removeInLane(target, [...(await this.listedAt(target, moved)).values()], 'takeOut', state.actor, null);
        }
        const more = gone.length === RELATION_CHANGES_PER_STEP && back.length > 0;
        const fields = [`${BULK_JOB_FIELD}${job}`, `${BULK_JOB_CURSOR_FIELD}${job}`];
        if (more) {
            await this.store.commit([
                ...(stored ? [] : [{ kind: 'textValue', entity: book, field: fields[0], text: JSON.stringify(state) }]),
                { kind: 'textValue', entity: book, field: fields[1], text: JSON.stringify({ cursor: null, done: back.length }) },
            ]);
        } else if (stored) {
            await this.store.commit(fields.map(field => ({ kind: 'valueDelete', entity: book, field })));
        }
        if (rejected && back.length === 0) return rejected;
        return { restored: back.length, more, unreachableLoops: await this.unreachableLoops(book, [], back) };
    }

    /**
     * @param {bigint} book
     * @param {object[]} records
     * @param {bigint[]} [alsoChanged]
     * @param {number} [limit]
     * @returns {Promise<UnreachableLoop[]>}
     */
    async unreachableLoops(book, records, alsoChanged = [], limit = LOOP_CHECK_VISITS_PER_WRITE) {
        const changed = new Set(alsoChanged);
        for (const record of /** @type {any[]} */ (records)) {
            if (record.field === RELATIONS_FIELD && typeof record.entity === 'bigint') changed.add(record.entity);
        }
        if (changed.size === 0) return [];
        return this.store.worldQuery('worldbuildingUnreachableAmong', { book, entries: [...changed], limit });
    }

    /**
     * @param {bigint} book
     * @param {{ values: Map<number | string, { text?: string, json?: string }>, lists: Map<number, string[]> }} next
     * @param {import('./entity-values.js').StoredEntity | null} stored
     */
    async withKindsKeptRelationsNeed(book, next, stored) {
        for (const value of stored?.values ?? []) {
            if (typeof value.field !== 'string' || !value.field.startsWith(RELATION_KIND_FIELD) || value.text === undefined || next.values.has(value.field)) continue;
            const kind = Number(value.field.slice(RELATION_KIND_FIELD.length));
            if (await this.store.worldQuery('worldbuildingRelationKindRetained', { book, kind })) next.values.set(value.field, { text: value.text });
        }
        return next;
    }

    /**
     * @param {bigint} book
     * @param {unknown[]} entries
     * @param {Listed[]} listed
     * @param {Map<string, bigint>} written places by key
     * @returns {Promise<RelationTargets>}
     */
    async relationTargets(book, entries, listed, written) {
        const placeOfKey = new Map(written);
        const keys = [...new Set(entries.flatMap(fileTargetKeysOf))].filter(key => !placeOfKey.has(key));
        const ids = keys.length > 0 ? await this.lib.ids(TYPE.place, keys.map(key => `${book}:${key}`)) : [];
        keys.forEach((key, index) => {
            const id = ids[index];
            if (id !== null && id !== undefined) placeOfKey.set(key, id);
        });
        const liveAfter = new Set([...written.values()].map(String));
        const named = [...new Set([...entries.flatMap(storeTargetsOf), ...listed.flatMap(x => storedTargetsOf(x.own)), ...[...placeOfKey.values()].map(String)])]
            .filter(entity => !liveAfter.has(entity) && /^\d+$/.test(entity));
        if (named.length > 0) {
            /** @type {bigint[]} */
            const live = await this.store.worldQuery('worldbuildingLiveEntriesOf', { book, entities: named.map(BigInt) });
            for (const entity of live) liveAfter.add(String(entity));
        }
        return { placeOfKey, liveAfter };
    }

    /**
     * @param {string} field
     * @param {{ entity: bigint, before: string | null, json: string }[]} rewrites
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @returns {Promise<object[]>}
     */
    async rewriteRecords(field, rewrites, stamp) {
        const writes = historyWrites(stamp);
        const stored = await this.lib.entities(rewrites.map(rewrite => rewrite.entity), { fields: [EXTENSIONS], lists: [] });
        return rewrites.flatMap((rewrite, i) => basedOn(stored[i], [
            ...(field === NAMES_FIELD && rewrite.before === null && !stored[i]?.values.some(value => value.field === EXTENSIONS) ? writes.json(rewrite.entity, EXTENSIONS, '', undefined) : []),
            ...writes.json(rewrite.entity, field, rewrite.json, rewrite.before ?? undefined),
        ]));
    }

    /**
     * Runs `write` in the book's lane. It is 'missing' if the book is gone, in the bin, or only a name that a card links.
     * @param {bigint} book
     * @param {() => Promise<T>} write
     * @param {bigint[]} [others] books whose lanes it needs too
     * @returns {Promise<T | 'missing'>}
     * @template T
     */
    inWorld(book, write, others = []) {
        return this.lane([book, ...others], async () => (await this.nameOf(book) === null ? 'missing' : write()));
    }

    /**
     * @param {bigint} book
     * @returns {Promise<RelationKind[]>}
     */
    async relationKinds(book) {
        const [bookEntity] = await this.lib.entities([book]);
        return relationKindsOfFields(bookEntity?.values ?? []);
    }

    /**
     * @param {bigint} book
     * @param {string} name
     * @returns {Promise<number | 'missing'>}
     */
    createRelationKind(book, name) {
        return this.inWorld(book, async () => {
            const id = 1 + (await this.relationKinds(book)).reduce((highest, kind) => Math.max(highest, kind.id), 0);
            await this.store.commit([{ kind: 'textValue', entity: book, field: relationKindField(id), text: name }]);
            return id;
        });
    }

    /**
     * @param {bigint} book
     * @param {number} kind
     * @param {string} name
     * @returns {Promise<'ok' | 'missing' | 'no kind'>}
     */
    renameRelationKind(book, kind, name) {
        return this.inWorld(book, async () => {
            if (!(await this.relationKinds(book)).some(existing => existing.id === kind)) return 'no kind';
            await this.store.commit([{ kind: 'textValue', entity: book, field: relationKindField(kind), text: name }]);
            return 'ok';
        });
    }

    /**
     * @param {bigint} book
     * @param {number} kind
     * @returns {Promise<'ok' | 'missing' | 'no kind' | 'in use' | 'being merged'>}
     */
    deleteRelationKind(book, kind) {
        return this.inWorld(book, async () => {
            const kinds = await this.relationKinds(book);
            const found = kinds.find(existing => existing.id === kind);
            if (!found) return 'no kind';
            if (found.mergingInto !== undefined || kinds.some(other => other.mergingInto === kind)) return 'being merged';
            if (await this.store.worldQuery('worldbuildingRelationKindInUse', { book, kind })) return 'in use';
            await this.store.commit([{ kind: 'valueDelete', entity: book, field: relationKindField(kind) }]);
            return 'ok';
        });
    }

    /**
     * @param {bigint} book
     * @param {number} kind
     * @param {number} into
     * @returns {Promise<'ok' | 'missing' | 'no kind' | 'same kind' | 'being merged'>}
     */
    mergeRelationKind(book, kind, into) {
        return this.inWorld(book, async () => {
            if (kind === into) return 'same kind';
            const kinds = await this.relationKinds(book);
            const merged = kinds.find(existing => existing.id === kind);
            const kept = kinds.find(existing => existing.id === into);
            if (!merged || !kept) return 'no kind';
            if (merged.mergingInto !== undefined || kept.mergingInto !== undefined || kinds.some(other => other.mergingInto === kind)) return 'being merged';
            await this.store.commit([{ kind: 'textValue', entity: book, field: relationKindMergeField(kind), text: String(into) }]);
            this.jobs.start(book);
            return 'ok';
        });
    }

    /**
     * @param {bigint} book
     * @returns {Promise<NameSuggestionStatus>}
     */
    nameSuggestion(book) {
        return this.store.worldQuery('worldbuildingNameSuggestion', { book });
    }

    /**
     * @param {bigint} book
     * @param {(read: NameSuggestionStatus) => string | null} rejection
     * @param {string} state
     * @returns {Promise<'ok' | 'missing' | { rejected: string }>}
     */
    changeNameSuggestion(book, rejection, state) {
        return this.inWorld(book, async () => {
            const rejected = rejection(await this.nameSuggestion(book));
            if (rejected !== null) return { rejected };
            await this.store.commit([{ kind: 'textValue', entity: book, field: NAME_SUGGESTION_FIELD, text: state }]);
            if (state === 'declined') return 'ok';
            if (!(await this.nameSuggestionChunk(book)).ended) this.jobs.start(book);
            return 'ok';
        });
    }

    /**
     * @param {bigint} book
     */
    markTitleKeysAsNames(book) {
        return this.changeNameSuggestion(book, nameSuggestion => (nameSuggestionVisible(nameSuggestion) ? null : NO_NAME_SUGGESTION), 'marking');
    }

    /**
     * @param {bigint} book
     */
    declineNameSuggestion(book) {
        return this.changeNameSuggestion(book, nameSuggestion => (nameSuggestion.state === null ? null : NO_NAME_SUGGESTION), 'declined');
    }

    /**
     * @param {bigint} book
     */
    undoMarkTitleKeysAsNames(book) {
        return this.changeNameSuggestion(book, nameSuggestion => (nameSuggestion.state === 'marking' || nameSuggestion.state === 'done' ? null : 'Nothing to undo.'), 'undoing');
    }

    /**
     * @param {bigint} book
     * @returns {Promise<JobStep | 'missing'>}
     */
    nameSuggestionStep(book) {
        return this.inWorld(book, async () => {
            const { ran } = await this.nameSuggestionChunk(book);
            return { book, changedSources: [], touched: ran ? 'names' : 'relations' };
        });
    }

    /**
     * Must run in the book's lane.
     * @param {bigint} book
     * @returns {Promise<{ ran: boolean, ended: boolean }>}
     */
    async nameSuggestionChunk(book) {
        /** @type {{ job: 'marking' | 'undoing' | null, entries: { entity: bigint, entry: bigint, before: string | null, names: string[], marked: string[] }[] }} */
        const chunk = await this.store.worldQuery('worldbuildingNameSuggestionChunk', { book, limit: RELATION_CHANGES_PER_STEP });
        if (chunk.job === null) return { ran: false, ended: true };
        const rewrites = chunk.entries.map(entry => ({ entity: entry.entry, before: entry.before, json: JSON.stringify(entry.names) }));
        const written = await this.rewriteRecords(NAMES_FIELD, rewrites.filter(rewrite => rewrite.json !== rewrite.before), await this.stamper(null, []));
        const marks = chunk.entries.map(entry => ({ kind: 'nameSuggestionMark', entry: entry.entity, names: JSON.stringify(entry.marked) }));
        const ended = chunk.entries.length < RELATION_CHANGES_PER_STEP;
        const end = !ended ? [] : [chunk.job === 'marking'
            ? { kind: 'textValue', entity: book, field: NAME_SUGGESTION_FIELD, text: 'done' }
            : { kind: 'valueDelete', entity: book, field: NAME_SUGGESTION_FIELD }];
        await this.store.commit([...written, ...marks, ...end]);
        return { ran: true, ended };
    }

    /**
     * Starts a bulk action on `selection`. The first chunk runs in this request, the rest as a job.
     * @param {bigint} book
     * @param {{ selected: BulkSelected, except: string[] }} selection
     * @param {BulkAction} action
     * @param {number} loopCheckLimit
     * @param {Actor | null} [actor]
     * @param {bigint | null} [deleteSet] delete id the deleted entries are stored under for undo
     * @returns {Promise<{ unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing' | 'no entry'>}
     */
    startBulk(book, { selected, except }, action, loopCheckLimit, actor = null, deleteSet = null) {
        const world = transferTargetOf(action);
        const set = deleteSet === null ? {} : { set: String(deleteSet) };
        if (world !== null) {
            return this.transferLane(book, world, async () => {
                const [bookEntity] = await this.lib.entities([book]);
                const job = 1 + Math.max(0, ...bulkJobFields(bookEntity?.values ?? []).map(field => field.job));
                const step = await this.transferChunk(book, world, job, { action, selected, except, actor, ...set }, { cursor: null, done: 0 }, false);
                if ('ended' in step) return { rejected: step.ended };
                if (step.more) this.jobs.start(book);
                return { unreachableLoops: step.unreachableLoops };
            });
        }
        return this.inWorld(book, async () => {
            const [bookEntity] = await this.lib.entities([book]);
            const job = 1 + Math.max(0, ...bulkJobFields(bookEntity?.values ?? []).map(field => field.job));
            const step = await this.bulkChunk(book, job, { action, selected, except, actor, ...set }, { cursor: null, done: 0 }, false);
            if ('ended' in step) return { rejected: step.ended };
            if (step.more) this.jobs.start(book);
            return { unreachableLoops: step.unreachableLoops ?? (await this.unreachableLoops(book, [], step.changedSources, loopCheckLimit)) };
        });
    }

    /**
     * @param {bigint} book
     * @param {number} job
     * @returns {Promise<JobStep | 'missing'>}
     */
    async bulkStep(book, job) {
        const [stored] = await this.lib.entities([book]);
        const pending = bulkJobFields(stored?.values ?? []).find(field => field.job === job);
        const world = pending ? transferTargetOf(pending.state.action) : null;
        if (world !== null) {
            return this.transferLane(book, world, async () => {
                const [bookEntity] = await this.lib.entities([book]);
                const found = bulkJobFields(bookEntity?.values ?? []).find(field => field.job === job);
                if (!found) return { book, changedSources: [], touched: /** @type {const} */ ('entries') };
                const step = await this.transferChunk(book, world, job, found.state, found.at, true);
                return 'ended' in step
                    ? { book, changedSources: [], touched: /** @type {const} */ ('entries') }
                    : { book, changedSources: [], unreachableLoops: step.unreachableLoops, touched: /** @type {const} */ ('entries') };
            });
        }
        return this.inWorld(book, async () => {
            const [bookEntity] = await this.lib.entities([book]);
            const found = bulkJobFields(bookEntity?.values ?? []).find(field => field.job === job);
            if (!found) return { book, changedSources: [], touched: 'entries' };
            if ('restoreSet' in found.state.action) {
                const restoring = await this.restoreChunk(book, job, found.state, true);
                return { book, changedSources: [], ...('rejected' in restoring ? {} : { unreachableLoops: restoring.unreachableLoops }), touched: 'entries' };
            }
            const step = await this.bulkChunk(book, job, found.state, found.at, true);
            return 'ended' in step
                ? { book, changedSources: [], touched: 'entries' }
                : { book, changedSources: step.changedSources, ...(step.unreachableLoops ? { unreachableLoops: step.unreachableLoops } : {}), touched: 'entries' };
        }, pending && 'restoreSet' in pending.state.action ? await this.movedInto(book, BigInt(pending.state.action.restoreSet)) : []);
    }

    /**
     * Running bulk jobs in `book`, oldest first.
     * @param {bigint} book
     * @returns {Promise<{ job: number, action: BulkAction, done: number }[]>}
     */
    async bulkJobs(book) {
        const [bookEntity] = await this.lib.entities([book]);
        if (!bookEntity || bookEntity.type !== TYPE.book) return [];
        return bulkJobFields(bookEntity.values).flatMap(({ job, state, at }) => ('restoreSet' in state.action ? [] : [{ job, action: state.action, done: at.done }]));
    }

    /**
     * Counts entries in `selection`, up to `cap`; a chips-only walk reads at most `walkSteps` keys.
     * @param {bigint} book
     * @param {{ selected: BulkSelected, except: string[] }} selection
     * @param {number} cap
     * @param {number} walkSteps
     * @returns {Promise<{ matching: number, capped: boolean }>}
     */
    selectionCount(book, { selected, except }, cap, walkSteps) {
        return this.store.worldQuery('worldbuildingSelectionCount', { book, ...selectedArgs(selected, except), cap, walkSteps });
    }

    /**
     * One chunk of a bulk job from `at`, committed with the job fields: written if more is left, else deleted (if
     * `stored`). Must run in the book's lane.
     * @param {bigint} book
     * @param {number} job
     * @param {BulkJob} state
     * @param {{ cursor: string | null, done: number }} at
     * @param {boolean} stored
     * @returns {Promise<{ ended: string } | { more: boolean, changedSources: bigint[], unreachableLoops?: UnreachableLoop[] }>}
     */
    async bulkChunk(book, job, state, at, stored) {
        const { action } = state;
        const relation = 'moveTo' in action ? action.moveTo : 'alsoPutIn' in action ? action.alsoPutIn : null;
        const how = 'delete' in action ? 'delete' : 'takeOut' in action ? 'takeOut' : null;
        const verb = how ? 'delete' : 'set' in action || 'fillTitles' in action ? 'set' : 'moveTo' in action ? 'moveTo' : 'alsoPutIn';
        /** @type {{ ended: string | null, entities: bigint[], rewrites: { entity: bigint, before: string | null, json: string }[], next: string | null }} */
        const chunk = await this.store.worldQuery('worldbuildingBulkChunk', {
            book,
            ...selectedArgs(state.selected, state.except),
            cursor: at.cursor,
            limit: RELATION_CHANGES_PER_STEP,
            walkSteps: WALK_STEPS_PER_REQUEST,
            action: verb,
            ...(relation ? { kind: Number(relation.kind), target: BigInt(relation.target) } : {}),
        });
        const removed = stored ? [
            { kind: 'valueDelete', entity: book, field: `${BULK_JOB_FIELD}${job}` },
            { kind: 'valueDelete', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}` },
        ] : [];
        if (chunk.ended !== null) {
            if (removed.length > 0) await this.store.commit(removed);
            return { ended: chunk.ended };
        }
        const more = chunk.next !== null;
        const also = !more ? removed : [
            ...(stored ? [] : [{ kind: 'textValue', entity: book, field: `${BULK_JOB_FIELD}${job}`, text: JSON.stringify(state) }]),
            { kind: 'textValue', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}`, text: JSON.stringify({ cursor: chunk.next, done: at.done + chunk.entities.length }) },
        ];
        if (how) {
            const listed = [...(await this.listedAt(book, chunk.entities)).values()];
            const done = await this.removeInLane(book, listed, how, state.actor, state.set === undefined ? null : BigInt(state.set), also);
            return { more, changedSources: [], unreachableLoops: done.unreachableLoops };
        }
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(state.actor, records);
        if ('set' in action || 'fillTitles' in action) {
            const changes = [...(await this.listedAt(book, chunk.entities)).values()].map(from => {
                const entry = entryAsWorld(from);
                return { from, next: { ...entry, ...('set' in action ? action.set : titleFromKeys(entry)) } };
            });
            pushAll(records, (await this.changeRecords(book, changes, action.scope ?? 'everywhere', stamp)).records);
            if (also.length > 0 || records.some(r => /** @type {any} */ (r).kind !== 'keyMap')) await this.store.commit([...records, ...also]);
            return { more, changedSources: [] };
        }
        pushAll(records, await this.rewriteRecords(RELATIONS_FIELD, chunk.rewrites, stamp));
        if (also.length > 0 || records.some(r => /** @type {any} */ (r).kind !== 'keyMap')) await this.store.commit([...records, ...also]);
        return { more, changedSources: chunk.rewrites.map(rewrite => rewrite.entity) };
    }

    /**
     * Runs `write` in both worlds' lanes. Both must exist: returns 'missing' for a bad source, `{ rejected }` for a bad
     * target.
     * @template T
     * @param {bigint} book
     * @param {bigint} toBook
     * @param {() => Promise<T>} write
     * @returns {Promise<T | 'missing' | { rejected: string }>}
     */
    async transferLane(book, toBook, write) {
        const [from, to] = await this.lib.entities([book, toBook]);
        if (!from || from.type !== TYPE.book) return 'missing';
        if (!to || to.type !== TYPE.book) return { rejected: TRANSFER_TARGET_MISSING };
        if (book === toBook) return { rejected: 'The entries are already in that world.' };
        return this.lane([book, toBook], async () => {
            if (await this.nameOf(book) === null) return 'missing';
            if (await this.nameOf(toBook) === null) return { rejected: TRANSFER_TARGET_MISSING };
            return write();
        });
    }

    /**
     * One chunk of a job that puts entries in another world or moves them there; must run in both worlds' lanes. Each entry is
     * appended to `toBook` without its relations, unless it is there already; a move takes it out of here in the same commit.
     * @param {bigint} book
     * @param {bigint} toBook
     * @param {number} job
     * @param {BulkJob} state
     * @param {{ cursor: string | null, done: number }} at
     * @param {boolean} stored
     * @returns {Promise<{ ended: string } | { more: boolean, unreachableLoops: UnreachableLoop[] }>}
     */
    async transferChunk(book, toBook, job, state, at, stored) {
        const moving = 'moveToWorld' in state.action;
        /** @type {{ ended: string | null, entities: bigint[], next: string | null }} */
        const chunk = await this.store.worldQuery('worldbuildingBulkChunk', {
            book,
            ...selectedArgs(state.selected, state.except),
            cursor: at.cursor,
            limit: RELATION_CHANGES_PER_STEP,
            walkSteps: WALK_STEPS_PER_REQUEST,
            action: moving ? 'delete' : 'set',
        });
        const removed = stored ? [
            { kind: 'valueDelete', entity: book, field: `${BULK_JOB_FIELD}${job}` },
            { kind: 'valueDelete', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}` },
        ] : [];
        if (chunk.ended !== null) {
            if (removed.length > 0) await this.store.commit(removed);
            return { ended: chunk.ended };
        }
        const listed = [...(await this.listedAt(book, chunk.entities)).values()];
        const holders = await this.holders(listed.map(x => x.entity.id));
        const missing = listed.filter((_, i) => !holders[i].some(holder => holder.book === toBook));
        const numbers = await this.store.worldQuery('numbers', { book: toBook });
        const keys = await this.freeKeys(toBook, missing.length);
        if (!keys) {
            if (removed.length > 0) await this.store.commit(removed);
            return { ended: 'That world has no free entry number left.' };
        }
        const more = chunk.next !== null;
        const also = !more ? removed : [
            ...(stored ? [] : [{ kind: 'textValue', entity: book, field: `${BULK_JOB_FIELD}${job}`, text: JSON.stringify(state) }]),
            { kind: 'textValue', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}`, text: JSON.stringify({ cursor: chunk.next, done: at.done + listed.length }) },
        ];
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(state.actor, records);
        const writes = historyWrites(stamp);
        const made = new Map(missing.map((x, i) => {
            const put = this.putInRecords(toBook, x.entity, keys[i], numbers, i, writes);
            pushAll(records, put.records);
            return [x.place, put.place];
        }));
        const sources = moving ? await this.sourcesOf(book, listed) : [];
        if (moving) pushAll(records, movedOutRecords(book, listed, stamp, state.set === undefined ? null : BigInt(state.set), made));
        await this.store.commit([...records, ...also]);
        if (moving && listed.length > 0) this.jobs.start(book);
        return { more, unreachableLoops: await this.unreachableLoops(book, [], sources) };
    }

    /**
     * @returns {Promise<JobStep | null>}
     */
    async worldbuildingJobStep() {
        /** @type {{ book: bigint, entry: bigint, changedSources: bigint[], more: boolean } | null} */
        const step = await this.store.worldbuildingRelationStep(RELATION_CHANGES_PER_STEP);
        if (step) return { book: step.book, changedSources: step.changedSources, touched: 'relations' };
        /** @type {{ merges: { book: bigint, kind: number, into: number }[], mergeRecordsDue: { book: bigint, kind: number }[], nameSuggestions: { book: bigint }[], bulkJobs: { book: bigint, job: number }[] }} */
        const pending = await this.store.worldQuery('worldbuildingPendingJobs', {});
        for (const merge of pending.merges) {
            const done = await this.jobs.attempt(merge.book, `merging relation kind ${merge.kind}`, () => this.inWorld(merge.book, async () => {
                /** @type {RelationRewrites} */
                const chunk = await this.store.worldQuery('worldbuildingKindMergeRewrites', { book: merge.book, kind: merge.kind, into: merge.into, limit: RELATION_CHANGES_PER_STEP });
                if (chunk.rewrites.length > 0) {
                    await this.store.commit([
                        ...(await this.rewriteRecords(RELATIONS_FIELD, chunk.rewrites, await this.stamper(null, []))),
                        ...chunk.places.map(({ entity, target }) => ({ kind: 'relationPlace', place: entity, relationKind: merge.into, target, first: false })),
                    ]);
                    return { book: merge.book, changedSources: chunk.rewrites.map(rewrite => rewrite.entity), touched: /** @type {const} */ ('relations') };
                }
                await this.store.commit([{ kind: 'valueDelete', entity: merge.book, field: relationKindField(merge.kind) }]);
                return { book: merge.book, changedSources: [], touched: /** @type {const} */ ('relations') };
            }));
            if (done !== 'missing') return done;
        }
        for (const due of pending.mergeRecordsDue) {
            const done = await this.jobs.attempt(due.book, `ending the merge of relation kind ${due.kind}`, () => this.inWorld(due.book, async () => {
                await this.store.commit([{ kind: 'valueDelete', entity: due.book, field: relationKindMergeField(due.kind) }]);
                return { book: due.book, changedSources: [], touched: /** @type {const} */ ('relations') };
            }));
            if (done !== 'missing') return done;
        }
        for (const suggestion of pending.nameSuggestions) {
            const done = await this.jobs.attempt(suggestion.book, 'marking names', () => this.nameSuggestionStep(suggestion.book));
            if (done !== 'missing') return done;
        }
        for (const bulk of pending.bulkJobs) {
            // Bulk jobs of one book work on what those before them left.
            const done = await this.jobs.attempt(bulk.book, 'changing entries in bulk', () => this.bulkStep(bulk.book, bulk.job));
            if (done !== 'missing') return done;
        }
        return null;
    }

    /**
     * @returns {Promise<boolean>}
     */
    async anyWorldbuildingJob() {
        /** @type {{ booksWithRelationSteps: bigint[], merges: unknown[], mergeRecordsDue: unknown[], nameSuggestions: unknown[], bulkJobs: unknown[] }} */
        const pending = await this.store.worldQuery('worldbuildingPendingJobs', {});
        return pending.booksWithRelationSteps.length + pending.merges.length + pending.mergeRecordsDue.length + pending.nameSuggestions.length + pending.bulkJobs.length > 0;
    }

    /**
     * @param {bigint} book
     * @param {{ change: 'add' | 'move' | 'remove' | 'setWeak', entry: bigint, kind: number, target: bigint, newTarget?: bigint, after?: bigint | null, before?: bigint | null, weak?: boolean }} edit
     * @param {number} loopCheckLimit
     * @param {Actor | null} [actor]
     * @returns {Promise<{ rejected: string } | { unreachableLoops: UnreachableLoop[] } | 'missing'>}
     */
    changeRelation(book, edit, loopCheckLimit, actor = null) {
        return this.changeRelations(book, [edit], loopCheckLimit, actor);
    }

    /**
     * Applies `edits` to one entry's relations in one commit, atomically: all or none.
     * @param {bigint} book
     * @param {{ change: 'add' | 'move' | 'remove' | 'setWeak', entry: bigint, kind: number, target: bigint, newTarget?: bigint, after?: bigint | null, before?: bigint | null, weak?: boolean }[]} edits all of the same entry
     * @param {number} loopCheckLimit
     * @param {Actor | null} [actor]
     * @returns {Promise<{ rejected: string } | { unreachableLoops: UnreachableLoop[] } | 'missing'>}
     */
    changeRelations(book, edits, loopCheckLimit, actor = null) {
        const edit = edits[0];
        if (!edit || edits.some(one => one.entry !== edit.entry)) throw new Error('changeRelations: edits must target one entry');
        return this.inWorld(book, async () => {
            /** @type {{ before: string | null, json: string } | null} */
            let edited = null;
            /** @type {Map<string, object>} */
            const placed = new Map();
            for (const one of edits) {
                /** @type {{ rejected: string } | { before: string | null, json: string, place: { target: bigint, after: bigint | null, first: boolean } | null }} */
                const next = await this.store.worldQuery('worldbuildingRelationEdit', { book, ...one, ...(edited ? { over: edited.json } : {}) });
                if ('rejected' in next) return { rejected: next.rejected };
                edited = next;
                if (one.change === 'remove' || one.change === 'move') placed.delete(`${one.kind}:${one.target}`);
                if (next.place) {
                    const { target, after, first } = next.place;
                    placed.set(`${one.kind}:${target}`, { kind: 'relationPlace', place: edit.entry, relationKind: one.kind, target, first, ...(after === null ? {} : { after }) });
                }
            }
            const changed = edited !== null && edited.json !== edited.before;
            if (edited && (changed || placed.size > 0)) {
                /** @type {object[]} */
                const records = [];
                const stamp = await this.stamper(actor, records);
                if (changed) {
                    const [place] = await this.lib.entities([edit.entry], OWN_VALUES);
                    pushAll(records, basedOn(place, historyWrites(stamp).json(edit.entry, RELATIONS_FIELD, edited.json, edited.before ?? undefined)));
                }
                const { user, session } = stamp();
                for (const record of placed.values()) records.push({ ...record, ...(user === undefined ? {} : { user }), ...(session === undefined ? {} : { session }) });
                await this.store.commit(records);
            }
            return { unreachableLoops: await this.unreachableLoops(book, [], [edit.entry], loopCheckLimit) };
        });
    }

    /**
     * A lorebook as a card's `character_book`.
     * @param {bigint} id
     * @returns {Promise<Record<string, unknown> | undefined>} undefined if it is gone
     */
    async cardBook(id) {
        const [found] = await this.store.worldQuery('resolved', { ids: [id] });
        return found?.defined ? { ...cardBookOf(assembleBook(await this.stored(found.id))), name: found.name } : undefined;
    }

    /**
     * Makes a new lorebook of a card's `character_book`.
     * @param {Record<string, unknown>} book
     * @param {string} name
     * @param {(id: bigint, records: object[]) => Promise<void>} commit as for `create`
     * @param {Actor | null} [actor]
     */
    addCardBook(book, name, commit, actor = null) {
        return this.create(name, convertCharacterBook({ ...book, name: undefined }), actor, commit);
    }
}

/**
 * @param {bigint} book
 * @param {string} name
 */
const nameRecord = (book, name) => ({ kind: 'textValue', entity: book, field: FIELD.name, text: bookKey(name) });

/**
 * @param {bigint} book
 * @param {string} name
 */
export const newBookRecords = (book, name) => [
    nameRecord(book, name),
    { kind: 'entityCreate', entity: book, type: TYPE.book, key: String(book), added: Date.now() },
];

/**
 * Records that take entries out of `book` that another lorebook has by the end of the commit.
 * @param {bigint} book
 * @param {Listed[]} listed
 * @param {() => import('./entity-values.js').Stamp} stamp
 * @param {bigint | null} set
 * @param {Map<bigint, bigint>} made by place, the one the move makes in the other lorebook, unless it had the entry
 */
const movedOutRecords = (book, listed, stamp, set, made) => listed.flatMap(({ place }) => [
    { kind: 'histEntityDelete', entity: place, ...stamp() },
    ...(set === null ? [] : [{ kind: 'deletedIn', entry: place, book, set, ...(made.has(place) ? { into: made.get(place) } : {}) }]),
]);

/**
 * @param {{ field: unknown, text?: string }[]} values
 * @returns {{ job: number, state: BulkJob, at: { cursor: string | null, done: number } }[]}
 */
function bulkJobFields(values) {
    /** @type {Map<number, string>} */
    const cursors = new Map();
    for (const value of values) {
        if (typeof value.field === 'string' && value.field.startsWith(BULK_JOB_CURSOR_FIELD) && value.text !== undefined) cursors.set(Number(value.field.slice(BULK_JOB_CURSOR_FIELD.length)), value.text);
    }
    /** @type {{ job: number, state: BulkJob, at: { cursor: string | null, done: number } }[]} */
    const jobs = [];
    for (const value of values) {
        if (typeof value.field !== 'string' || !value.field.startsWith(BULK_JOB_FIELD) || value.text === undefined) continue;
        const job = Number(value.field.slice(BULK_JOB_FIELD.length));
        const at = cursors.get(job);
        jobs.push({ job, state: JSON.parse(value.text), at: at === undefined ? { cursor: null, done: 0 } : JSON.parse(at) });
    }
    return jobs.sort((a, b) => a.job - b.job);
}

/**
 * @param {StoredBook} s
 * @returns {Record<string, unknown>}
 */
function assembleBook(s) {
    /** @type {Map<string, unknown>} */
    const found = new Map();
    let order;
    for (const v of s.entity?.values ?? []) {
        if (v.field === DEFINED) continue;
        if (v.field === ORDER) {
            order = v.text;
            continue;
        }
        if (typeof v.field !== 'string') continue;
        if ((v.field.startsWith(RELATION_KIND_FIELD) || v.field.startsWith(RELATION_KIND_MERGE_FIELD) || v.field === NAME_SUGGESTION_FIELD || v.field === WORLD_PICTURE_FIELD || v.field === USER_VIEWS_FIELD || isBulkJobField(v.field) || isFontField(v.field)) && v.text !== undefined) continue;
        if (v.field.startsWith(SHARED_NAME_STYLE_FIELD)) continue;
        found.set(v.field === NAME_STYLE_FIELD ? NAME_STYLE_KEY : ownKeyOfField(v.field), v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));
    }
    const kinds = relationKindsOfFields(s.entity?.values ?? []);
    if (kinds.length > 0) found.set(RELATION_KINDS, kinds);
    const shared = sharedNameStylesOfFields(s.entity?.values ?? []);
    if (shared.length > 0) found.set(SHARED_NAME_STYLES_KEY, shared);
    /** @type {Record<string, unknown>} */
    const entries = {};
    const keyOfPlace = new Map(s.entries.map(x => [String(x.place), x.key]));
    const relationOrder = relationOrderForFile(s.relationOrders, place => {
        const key = keyOfPlace.get(String(place));
        return key === undefined ? undefined : keyForFile(key);
    });
    if (relationOrder.length > 0) found.set(RELATION_ORDER, relationOrder);
    for (const x of s.entries) setOwn(entries, x.key, entryAsWorld(x, keyOfPlace));
    found.set('entries', entries);
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const k of ordered(bookCanonical([...found.keys()]), order)) setOwn(out, k, found.get(k));
    return out;
}

/**
 * @param {string[]} keys
 * @param {Map<string, number>} stored
 * @returns {Map<string, number>}
 */
export function placeEntries(keys, stored) {
    /** @type {Map<string, number>} */
    const out = new Map();
    let prev = -1;
    let ok = true;
    for (const k of keys) {
        const p = stored.get(k);
        if (p === undefined) continue;
        if (p <= prev) ok = false;
        prev = p;
    }
    if (ok) {
        let lo = -1;
        for (let i = 0; i < keys.length && ok; i++) {
            const p = stored.get(keys[i]);
            if (p !== undefined) {
                lo = p;
                continue;
            }
            let j = i;
            while (j < keys.length && !stored.has(keys[j])) j++;
            const hi = j < keys.length ? /** @type {number} */ (stored.get(keys[j])) : lo + POSITION_GAP * (j - i + 1);
            const step = Math.floor((hi - lo) / (j - i + 1));
            if (step < 1) {
                ok = false;
                break;
            }
            for (let m = i; m < j; m++) out.set(keys[m], lo + step * (m - i + 1));
            lo = lo + step * (j - i);
            i = j - 1;
        }
    }
    if (ok) return out;
    out.clear();
    const top = [...stored.values()].reduce((m, p) => Math.max(m, p), 0);
    keys.forEach((k, i) => out.set(k, top + POSITION_GAP * (i + 1)));
    return out;
}
