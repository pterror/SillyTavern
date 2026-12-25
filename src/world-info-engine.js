import { jsonHash } from '../public/scripts/hash-utils.js';
import { POSITION_GAP, basedOn, historyWrites, pushAll, valueRecords } from './entity-values.js';
import { NAME_STYLE_FIELD, TYPE } from './library-codes.js';
import { cardEntryAsWorld, cardEntryToStore, newCardEntry } from './world-info/card-book-entries.js';
import { bookKey } from './world-info-keys.js';
import { LOOP_CHECK_VISITS_PER_WRITE, RELATION_CHANGES_PER_STEP, WALK_STEPS_PER_REQUEST } from '@st/worldbuilding/protocol';
import { WorldbuildingJobs } from './world-info/worldbuilding-jobs.js';
import { SHARED_NAME_STYLE_ID, SHARED_NAME_STYLE_NAME_AT_MOST, storedNameStyle } from '@st/name-styles/name-style';
import { filterClauses } from './world-info/worldbuilding-search.js';
import { entityAsOf, mergeEntry, unmerged } from './world-info/entry-merge.js';
import { isRelationOrder, relationListsAfter, relationOrderForFile, relationPlaces } from './world-info/relation-order.js';
import { SPACE } from './actor-ids.js';
import { wellFormed } from './well-formed.js';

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
const NO_UID = 97;
const ORDER = 98;
const DEFINED = 41;
const UID = ENTRY_CODE_BASE;

const ENTRY_CODE = new Map(ENTRY_KEYS.map((k, i) => [k, ENTRY_CODE_BASE + i]));
const EXTENSIONS = /** @type {number} */ (ENTRY_CODE.get('extensions'));
const ENTRY_NAME = new Map(ENTRY_KEYS.map((k, i) => [ENTRY_CODE_BASE + i, k]));
const ENTRY_LIST = new Map([['key', 0], ['keysecondary', 1], ['triggers', 2], ['keys', 3], ['secondary_keys', 4]]);
const ENTRY_LIST_NAME = new Map([...ENTRY_LIST].map(([k, v]) => [v, k]));

export const MAX_UID = 1_000_000;
const DISPLAY_INDEX = /** @type {number} */ (ENTRY_CODE.get('displayIndex'));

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
 * @typedef {{ delete: true } | { set: Record<string, unknown> } | { moveTo: { kind: string, target: string } } | { alsoPutIn: { kind: string, target: string } } | { moveToWorld: string } | { copyToWorld: string } | { fillTitles: true }} BulkAction
 * @typedef {{ entries: string[] } | { world: true } | { query: string, chips: { kind: string, target: string, depth: 'directly' | 'anyDepth' }[] }} BulkSelected
 * `set`: the delete's id; its deletions are stored under it for `restoreSet`. Constant across steps.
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

export const SLOT = Object.freeze({ characterBook: 'c', originalData: 'o' });

/** @typedef {'world' | 'card'} BookForm */

/**
 * An edit that conflicts with changes since its base version: the current version, and each field changed on both
 * sides (world entry form).
 * @typedef {{ version: bigint, fields: import('./world-info/entry-merge.js').FieldConflict[] }} EntryConflict
 */

/**
 * Returns the owning character's id if `book` is a character's own book, else null.
 * @param {{ type: number, key: string }} book
 * @returns {bigint | null}
 */
export function characterOfBook(book) {
    if (book.type !== TYPE.ownedBook || !book.key.endsWith(`:${SLOT.characterBook}`)) return null;
    return BigInt(book.key.slice(0, -SLOT.characterBook.length - 1));
}

const isPlainObject = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * @param {unknown} v
 * @returns {v is { entries: object[] }}
 */
export function isEntryList(v) {
    return isPlainObject(v) && Array.isArray(/** @type {any} */ (v).entries) && /** @type {any} */ (v).entries.every(isPlainObject);
}

/**
 * @param {unknown} book
 * @returns {boolean}
 */
export function isCardBookCopy(book) {
    const original = isPlainObject(book) ? /** @type {any} */ (book).originalData : undefined;
    return isPlainObject(original) && Array.isArray(original.entries);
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
const CARD_BOOK_BULK_ERROR = 'A character\'s own lorebook is changed one entry at a time.';
const CARD_ENTRY_STAYS_ERROR = 'Entries can\'t be moved into or out of a character\'s own lorebook.';
const TRANSFER_TARGET_MISSING = 'That world no longer exists.';

/**
 * Target world id of a `moveToWorld`/`copyToWorld` bulk action, else null.
 * @param {BulkAction} action
 * @returns {bigint | null}
 */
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

const transferTargetOf = action => ('moveToWorld' in action ? BigInt(action.moveToWorld) : 'copyToWorld' in action ? BigInt(action.copyToWorld) : null);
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
 * @param {unknown} entry
 * @param {Map<string, string>} keyOfEntity
 * @returns {unknown}
 */
function relationsForFile(entry, keyOfEntity) {
    const relations = relationsListOf(entry);
    if (!relations) return entry;
    return withRelationsList(entry, relations.flatMap(relation => {
        const target = targetEntryOf(relation);
        if (target === null) return [relation];
        const key = keyOfEntity.get(target);
        return key === undefined ? [] : [renamedField(/** @type {Record<string, unknown>} */ (relation), TARGET_ENTRY, 'target', keyForFile(key))];
    }));
}

/**
 * @param {unknown} entry
 * @param {RelationTargets} targets
 * @param {unknown[]} storedRelations
 * @returns {unknown}
 */
function relationsForStore(entry, targets, storedRelations) {
    const keptAsStored = storedRelations.filter(relation => {
        const target = targetEntryOf(relation);
        return target !== null && !targets.liveAfter.has(target);
    });
    const relations = relationsListOf(entry);
    if (!relations) {
        if (keptAsStored.length === 0 || !isPlainObject(entry)) return entry;
        const entryFields = /** @type {Record<string, any>} */ (entry);
        return { ...entryFields, extensions: { ...(isPlainObject(entryFields.extensions) ? entryFields.extensions : {}), relations: keptAsStored } };
    }
    /** @type {unknown[]} */
    const written = [];
    for (const relation of relations) {
        if (!isPlainObject(relation)) {
            written.push(relation);
            continue;
        }
        const fields = /** @type {Record<string, unknown>} */ (relation);
        const kind = fields.kind;
        if (targets.kinds && typeof kind === 'number' && isWholeId(kind) && !targets.kinds.has(kind)) continue;
        if ('target' in fields) {
            const key = fileTargetKey(fields.target);
            const entity = key === null ? undefined : targets.entityOfKey.get(key);
            if (entity !== undefined && targets.liveAfter.has(String(entity))) written.push(renamedField(fields, 'target', TARGET_ENTRY, String(entity)));
            continue;
        }
        const target = targetEntryOf(fields);
        if (target !== null && !targets.liveAfter.has(target)) continue;
        written.push(relation);
    }
    return withRelationsList(entry, [...written, ...keptAsStored]);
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
 * @typedef {{ entityOfKey: Map<string, bigint>, liveAfter: Set<string>, kinds?: Set<number> }} RelationTargets
 */

/**
 * @param {{ values: Map<number | string, { text?: string, json?: string }>, lists: Map<number, string[]> }} next
 * @param {import('./entity-values.js').StoredEntity | null} stored
 */
function withBookOwnFields(next, stored) {
    for (const value of stored?.values ?? []) {
        if ((value.field === NAME_SUGGESTION_FIELD || value.field === WORLD_PICTURE_FIELD || value.field === USER_VIEWS_FIELD || isBulkJobField(value.field) || isFontField(value.field)) && value.text !== undefined) {
            next.values.set(value.field, { text: value.text });
            continue;
        }
        if (typeof value.field !== 'string' || !value.field.startsWith(RELATION_KIND_MERGE_FIELD) || value.text === undefined) continue;
        const kind = Number(value.field.slice(RELATION_KIND_MERGE_FIELD.length));
        if (!next.values.has(relationKindField(kind)) && !next.values.has(value.field)) next.values.set(value.field, { text: value.text });
    }
    return next;
}

/**
 * `stored`: the book's lists before the write.
 * @typedef {{ kinds: Set<number>, order: import('./world-info/relation-order.js').RelationListInFile[], stored: import('./world-info/relation-order.js').RelationList[] }} RelationsOfFile
 */

/**
 * @param {Record<string, unknown>} book
 * @param {StoredBook | null} stored
 * @returns {RelationsOfFile}
 */
function relationsOfFile(book, stored) {
    const order = book[RELATION_ORDER];
    return {
        kinds: new Set((relationKindsOf(book[RELATION_KINDS]) ?? []).map(kind => kind.id)),
        order: isRelationOrder(order) ? order : [],
        stored: stored?.relationOrders ?? [],
    };
}

const keysOfEntities = (/** @type {Iterable<[string, { entity: import('./entity-values.js').StoredEntity }]>} */ entries) => new Map([...entries].map(([key, x]) => [String(x.entity.id), key]));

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

/**
 * @param {unknown} entry
 * @param {string} key
 * @param {boolean} owned
 * @param {{ targets: RelationTargets, stored: import('./entity-values.js').StoredEntity | null }} [relationsFrom]
 */
export function entryValues(entry, key, owned, relationsFrom) {
    if (relationsFrom) entry = relationsForStore(entry, relationsFrom.targets, storedRelationsOf(relationsFrom.stored));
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
    const keys = Object.keys(o).filter(k => o[k] !== undefined);
    for (const k of keys) {
        const v = o[k];
        if (k === 'uid') {
            if (owned || !(typeof v === 'number' && String(v) === key)) values.set(UID, { json: JSON.stringify(v) });
            continue;
        }
        const list = ENTRY_LIST.get(k);
        if (list !== undefined && Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string')) {
            lists.set(list, v);
            continue;
        }
        if (k === 'extensions' && isPlainObject(v)) {
            const ext = /** @type {Record<string, unknown>} */ (v);
            const extKeys = Object.keys(ext).filter(x => ext[x] !== undefined);
            values.set(EXTENSIONS, { json: '' });
            for (const x of extKeys) values.set(EXTENSION_CODE.get(x) ?? EXTENSION_MARK + x, put(x === NAME_STYLE_KEY ? nameStyleToStore(ext[x]) : ext[x]));
            const extOrder = orderValue(extKeys, extensionCanonical(extKeys));
            if (extOrder !== null) values.set(EXTENSION_ORDER, { text: extOrder });
            continue;
        }
        values.set(ENTRY_CODE.get(k) ?? ownKeyField(k), put(v));
    }
    if (!owned && !keys.includes('uid')) values.set(NO_UID, { json: '' });
    const order = orderValue(keys, entryCanonical(keys));
    if (order !== null) values.set(ORDER, { text: order });
    return { values, lists };
}

/**
 * @param {import('./entity-values.js').StoredEntity} e
 * @param {boolean} owned
 * @param {Map<string, string>} [keyOfEntity]
 */
export function entryObject(e, owned, keyOfEntity) {
    const object = storedEntryObject(e, owned);
    return keyOfEntity ? relationsForFile(object, keyOfEntity) : object;
}

/**
 * Reads `e` in world entry form; a character book's entry is converted from its card fields.
 * @param {import('./entity-values.js').StoredEntity} e
 * @param {BookForm} form
 * @returns {Record<string, any>}
 */
export function entryAsWorld(e, form) {
    if (form === 'world') return /** @type {Record<string, any>} */ (entryObject(e, false));
    const own = Number(e.key.slice(e.key.indexOf(':') + 1));
    return cardEntryAsWorld(/** @type {Record<string, any>} */ (entryObject(e, true)), own);
}

/**
 * Values to store for `e` when it changes from `current` (as read by `entryAsWorld`) to `next`.
 * @param {import('./entity-values.js').StoredEntity} e
 * @param {BookForm} form
 * @param {Record<string, any>} current
 * @param {Record<string, any>} next
 * @returns {Record<string, any> | { rejected: string }}
 */
function entryToStore(e, form, current, next) {
    if (form === 'world') return { ...next, uid: current.uid };
    return cardEntryToStore(/** @type {Record<string, any>} */ (entryObject(e, true)), current, next);
}

/**
 * @param {Record<string, any>} written
 * @param {BookForm} form
 * @returns {number | undefined}
 */
function displayIndexOf(written, form) {
    const index = form === 'card' ? (isPlainObject(written.extensions) ? written.extensions.display_index : undefined) : written.displayIndex;
    return index != null ? Number(index) : undefined;
}

/**
 * @param {import('./entity-values.js').StoredEntity} e
 * @param {boolean} owned
 */
function storedEntryObject(e, owned) {
    const key = e.key.slice(e.key.indexOf(':') + 1);
    /** @type {Map<string, unknown>} */
    const found = new Map();
    let order;
    let extOrder;
    let noUid = false;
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
        if (v.field === NO_UID) {
            noUid = true;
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
    if (!owned && !noUid && !found.has('uid')) found.set('uid', Number(key));
    const keys = ordered(entryCanonical([...found.keys()]), order);
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const k of keys) setOwn(out, k, found.get(k));
    return out;
}

/**
 * @param {Record<string, unknown>} book
 * @param {boolean} defined
 */
function bookValues(book, defined) {
    /** @type {Map<number | string, { text?: string, json?: string }>} */
    const values = new Map();
    const keys = Object.keys(book).filter(k => book[k] !== undefined);
    for (const k of keys) {
        if (k === 'entries') continue;
        if (k === 'originalData' && defined && isEntryList(book[k])) continue;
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
    if (defined) values.set(DEFINED, { json: '' });
    return { values, lists: new Map() };
}

/**
 * @typedef {object} StoredBook
 * @property {bigint} id
 * @property {import('./entity-values.js').StoredEntity | null} entity
 * @property {Map<string, { entity: import('./entity-values.js').StoredEntity, position: number }>} entries
 * @property {StoredBook | null} original
 * @property {import('./world-info/relation-order.js').RelationList[]} relationOrders of two relations or more
 */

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
     * @param {string[]} keys
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    lane(keys, write) {
        const sorted = [...new Set(keys)].sort();
        const run = (/** @type {number} */ i) => (i === sorted.length ? write() : this.lib.serialized(TYPE.book, sorted[i], () => run(i + 1)));
        return /** @type {Promise<T>} */ (run(0));
    }

    /**
     * @param {string} name
     * @returns {Promise<{ id: bigint, defined: boolean, key: string } | null>}
     */
    async find(name) {
        const key = bookKey(name);
        if (!key) return null;
        const [id] = await this.lib.ids(TYPE.book, [key]);
        if (id === null) return null;
        const [r] = await this.store.worldQuery('resolved', { ids: [id] });
        return { id, defined: r?.id === id && r.defined, key };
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
     * @param {string} name
     */
    async exists(name) {
        return (await this.find(name))?.defined ?? false;
    }

    /**
     * @param {bigint} book
     * @returns {Promise<{ entity: import('./entity-values.js').StoredEntity, position: number }[]>}
     */
    async storedEntries(book) {
        /** @type {{ id: bigint, position: number }[]} */
        const entriesInOrder = [];
        let after;
        for (;;) {
            const page = await this.store.worldQuery('entries', { book, after, limit: 1000 });
            pushAll(entriesInOrder, page.entries);
            if (!page.more) break;
            after = entriesInOrder[entriesInOrder.length - 1].position;
        }
        const entities = await this.lib.entities(entriesInOrder.map(p => p.id));
        return entriesInOrder.flatMap((p, i) => (entities[i] ? [{ entity: /** @type {import('./entity-values.js').StoredEntity} */ (entities[i]), position: p.position }] : []));
    }

    /**
     * @param {bigint} id
     * @param {boolean} world
     * @returns {Promise<StoredBook>}
     */
    async stored(id, world) {
        const [entity] = await this.lib.entities([id]);
        const entries = new Map((await this.storedEntries(id)).map(x => [x.entity.key.slice(x.entity.key.indexOf(':') + 1), x]));
        let original = null;
        if (world) {
            const [o] = await this.lib.ids(TYPE.ownedBook, [`${id}:${SLOT.originalData}`]);
            if (o !== null) original = await this.stored(o, false);
        }
        return { id, entity, entries, original, relationOrders: await this.relationOrders(id) };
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
     * @param {StoredBook} s
     * @param {boolean} world
     * @returns {Record<string, unknown>}
     */
    assemble(s, world) {
        return assembleBook(s, world);
    }

    /**
     * A character's own book in world file form, with relation targets named by key.
     * @param {bigint} book
     * @returns {Promise<{ entries: Record<string, unknown> }>}
     */
    async cardBookAsWorld(book) {
        const stored = await this.storedEntries(book);
        const keyOf = (/** @type {import('./entity-values.js').StoredEntity} */ e) => e.key.slice(e.key.indexOf(':') + 1);
        const keyOfEntity = new Map(stored.map(({ entity }) => [String(entity.id), keyOf(entity)]));
        return {
            entries: Object.fromEntries(stored.map(({ entity }) => [keyOf(entity), relationsForFile(entryAsWorld(entity, 'card'), keyOfEntity)])),
        };
    }

    /**
     * @param {string} name
     */
    async read(name) {
        const found = await this.find(name);
        if (!found?.defined) return null;
        return this.assemble(await this.stored(found.id, true), true);
    }

    /**
     * @returns {Promise<{ file_id: string, name: string, extensions: object }[]>}
     */
    async list() {
        /** @type {{ id: bigint, key: string }[]} */
        const books = [];
        let after;
        for (;;) {
            const page = await this.store.worldQuery('books', { after, limit: 1000 });
            pushAll(books, page.books);
            if (!page.more) break;
            after = books[books.length - 1].key;
        }
        const entities = await this.lib.entities(books.map(b => b.id));
        const rows = books.map((b, i) => {
            const entity = entities[i]?.damaged ? null : entities[i];
            const values = new Map((entity?.values ?? []).filter(v => typeof v.field === 'string').map(v => [v.field, v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json))]));
            const extensions = values.get('extensions');
            return {
                file_id: b.key,
                name: /** @type {string} */ (values.get('name') || b.key),
                extensions: typeof extensions === 'object' && extensions !== null ? extensions : {},
            };
        });
        return rows.sort((a, b) => compareBookKeys(a.file_id, b.file_id));
    }

    /**
     * @param {bigint} id
     * @param {StoredBook | null} s
     * @param {Record<string, unknown>} book
     * @param {{ world?: boolean, ownedKey?: string }} where
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @returns {Promise<object[]>}
     */
    async bookRecords(id, s, book, { world = false, ownedKey } = {}, stamp) {
        const records = valueRecords(id, s?.entity ?? null, await this.withKindsKeptRelationsNeed(id, withBookOwnFields(bookValues(book, world), s?.entity ?? null), s?.entity ?? null));
        if (!s?.entity && !world) records.push({ kind: 'entityCreate', entity: id, type: TYPE.ownedBook, key: ownedKey, added: Date.now() });
        const raw = book.entries;
        const stored = s?.entries ?? new Map();
        if (world) {
            const incoming = typeof raw === 'object' && raw !== null ? /** @type {Record<string, unknown>} */ (raw) : {};
            pushAll(records, await this.entryRecords(id, stored, Object.keys(incoming).filter(k => incoming[k] !== undefined).map(k => [k, incoming[k]]), false, stamp, relationsOfFile(book, s)));
        } else {
            pushAll(records, await this.listEntryRecords(id, stored, /** @type {unknown[]} */ (raw), stamp, relationsOfFile(book, s)));
        }
        if (world) {
            const original = book.originalData;
            const [o] = s?.original ? [s.original.id] : [null];
            if (isEntryList(original)) {
                const oid = o ?? this.lib.nextId++;
                pushAll(records, (await this.bookRecords(oid, s?.original ?? null, /** @type {Record<string, unknown>} */ (original), { ownedKey: `${id}:${SLOT.originalData}` }, stamp)));
            } else if (s?.original) {
                pushAll(records, this.deleteRecords(s.original, stamp));
            }
        }
        return records;
    }

    /**
     * @param {bigint} book
     * @param {Map<string, { entity: import('./entity-values.js').StoredEntity, position: number }>} stored
     * @param {[string, unknown][]} incoming
     * @param {boolean} owned
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @param {RelationsOfFile} relations
     */
    async entryRecords(book, stored, incoming, owned, stamp, { kinds, order, stored: storedLists }) {
        const records = [];
        const keys = new Set(incoming.map(([k]) => k));
        /** @type {Map<string, bigint>} */
        const entityOfKey = new Map(incoming.map(([k]) => [k, stored.get(k)?.entity.id ?? this.lib.nextId++]));
        const targets = { entityOfKey, liveAfter: new Set([...entityOfKey.values()].map(String)), kinds };
        for (const [k, x] of stored) {
            if (!keys.has(k)) records.push({ kind: 'histEntityDelete', entity: x.entity.id, ...stamp() });
        }
        const positions = placeEntries(incoming.map(([k]) => k), new Map([...stored].map(([k, x]) => [k, x.position])));
        /** @type {{ id: bigint, before: unknown, after: unknown }[]} */
        const related = [];
        for (const [k, entry] of incoming) {
            const had = stored.get(k);
            const id = /** @type {bigint} */ (entityOfKey.get(k));
            const before = storedRelationsOf(had?.entity);
            related.push({ id, before, after: relationsListOf(relationsForStore(entry, targets, before)) });
            pushAll(records, valueRecords(id, had?.entity ?? null, entryValues(entry, k, owned, { targets, stored: had?.entity ?? null }), historyWrites(stamp)));
            if (!had) records.push({ kind: 'entityCreate', entity: id, type: TYPE.entry, key: `${book}:${k}`, added: 0 });
            const position = positions.get(k);
            if (position !== undefined) records.push({ kind: 'itemPlace', entity: book, list: 0, item: id, position });
            const index = isPlainObject(entry) && /** @type {any} */ (entry).displayIndex != null ? Number(/** @type {any} */ (entry).displayIndex) : undefined;
            if (!Object.is(index, had?.entity.entryIndex)) records.push({ kind: 'entryIndex', entry: id, book, ...(index === undefined ? {} : { index }) });
        }
        const idOf = (/** @type {string | number} */ uid) => entityOfKey.get(String(uid));
        const lists = order.length === 0 ? [] : relationListsAfter(storedLists, related);
        for (const { kind, target, entries } of order) {
            const list = lists.find(one => one.kind === kind && one.target === idOf(target));
            if (list) pushAll(records, relationPlaces(list, entries.map(idOf).filter(id => id !== undefined)));
        }
        return records;
    }

    /**
     * @param {bigint} book
     * @param {Map<string, { entity: import('./entity-values.js').StoredEntity, position: number }>} stored
     * @param {unknown[]} incoming
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @param {RelationsOfFile} relations
     */
    listEntryRecords(book, stored, incoming, stamp, relations) {
        const before = [...stored.entries()].sort((a, b) => a[1].position - b[1].position);
        const keyOfEntity = keysOfEntities(stored);
        const same = (/** @type {number} */ i, /** @type {number} */ j) => jsonHash(entryObject(before[i][1].entity, true, keyOfEntity)) === jsonHash(incoming[j]);
        let head = 0;
        while (head < before.length && head < incoming.length && same(head, head)) head++;
        let tail = 0;
        while (tail < before.length - head && tail < incoming.length - head && same(before.length - 1 - tail, incoming.length - 1 - tail)) tail++;
        let next = 1 + [...stored.keys()].map(Number).filter(Number.isInteger).reduce((m, n) => Math.max(m, n), -1);
        /** @type {[string, unknown][]} */
        const keyed = incoming.map((entry, j) => {
            if (j < head) return [before[j][0], entry];
            if (j >= incoming.length - tail) return [before[before.length - (incoming.length - j)][0], entry];
            if (j < before.length - tail) return [before[j][0], entry];
            return [String(next++), entry];
        });
        return this.entryRecords(book, stored, keyed, true, stamp, relations);
    }

    /**
     * @param {StoredBook} s
     * @param {() => import('./entity-values.js').Stamp} stamp
     * @returns {object[]}
     */
    deleteRecords(s, stamp) {
        const records = [];
        for (const x of s.entries.values()) records.push({ kind: 'histEntityDelete', entity: x.entity.id, ...stamp() });
        if (s.original) pushAll(records, this.deleteRecords(s.original, stamp));
        if (s.entity?.type === TYPE.book) {
            for (const v of s.entity.values) records.push({ kind: 'valueDelete', entity: s.id, field: v.field });
        } else if (s.entity) {
            records.push({ kind: 'entityDelete', entity: s.id });
        }
        return records;
    }

    /**
     * @param {string} name
     * @param {Record<string, unknown>} data
     * @param {Actor | null} [actor]
     * @returns {Promise<{ book: bigint, records: number, unreachableLoops: UnreachableLoop[] } | 'card copy'>}
     */
    write(name, data, actor = null) {
        return /** @type {Promise<{ book: bigint, records: number, unreachableLoops: UnreachableLoop[] } | 'card copy'>} */ (this.writeBook(name, data, actor, false));
    }

    /**
     * Returns 'taken' if a book with `name` exists (checked inside the write lane).
     * @param {string} name
     * @param {Record<string, unknown>} data
     * @param {Actor | null} [actor]
     */
    create(name, data, actor = null) {
        return this.writeBook(name, data, actor, true);
    }

    /**
     * @param {string} name
     * @param {Record<string, unknown>} data
     * @param {Actor | null} actor
     * @param {boolean} onlyNew
     * @returns {Promise<{ book: bigint, records: number, unreachableLoops: UnreachableLoop[] } | 'card copy' | 'taken'>}
     */
    writeBook(name, data, actor, onlyNew) {
        [name, data] = wellFormed([name, data]);
        if (isCardBookCopy(data)) return Promise.resolve('card copy');
        const key = bookKey(name);
        return this.lane([key], async () => {
            if (onlyNew && (await this.exists(name))) return 'taken';
            const [found] = await this.lib.ids(TYPE.book, [key]);
            const id = found ?? this.lib.nextId++;
            const s = found === null ? null : await this.stored(found, true);
            /** @type {object[]} */
            const keyed = [];
            const records = await this.bookRecords(id, s, data, { world: true }, await this.stamper(actor, keyed));
            if (found === null) records.unshift({ kind: 'entityCreate', entity: id, type: TYPE.book, key, added: Date.now() });
            if (records.length > 0) await this.store.commit([...keyed, ...records]);
            return { book: id, records: records.length, unreachableLoops: await this.unreachableLoops(id, records) };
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
     * @param {string} name
     * @returns {Promise<{ characters: bigint[], trees: bigint[], choosers: import('./settings-documents.js').BookChooser[] } | null>}
     */
    delete(name) {
        const key = bookKey(name);
        return this.lane([key], async () => {
            const found = await this.find(name);
            if (!found?.defined) return null;
            /** @type {bigint[]} */
            const resolving = await this.store.worldQuery('resolving', { book: found.id });
            const { records, changed } = await this.lib.unlinkRecords([...new Set(await this.linkers(found.id))], new Set(resolving));
            /** @type {Set<bigint>} */
            const trees = new Set();
            for (const book of resolving) {
                let after;
                for (;;) {
                    const page = await this.store.worldQuery('chatLinks', { book, after, limit: 1000 });
                    for (const c of page.changes) {
                        records.push({ kind: 'stateUnset', id: c.id, ...(c.message === null ? { tree: c.tree } : { message: c.message }) });
                        trees.add(c.tree);
                    }
                    if (!page.more) break;
                    after = page.changes[page.changes.length - 1].id;
                }
            }
            const choosers = await this.choosers(found.id);
            for (const c of choosers) records.push({ kind: 'bookUnchoose', owner: c.owner, slot: c.slot, book: found.id });
            const s = await this.stored(found.id, true);
            pushAll(records, await this.eraseRecords(s));
            await this.store.commit(records);
            return { characters: changed, trees: [...trees], choosers };
        });
    }

    /**
     * @param {StoredBook} s
     * @returns {Promise<object[]>}
     */
    async eraseRecords(s) {
        const records = [...s.entries.values()].map(x => ({ kind: 'entityDelete', entity: x.entity.id }));
        let after;
        for (;;) {
            const page = await this.store.worldQuery('deleted', { book: s.id, ...(after === undefined ? {} : { after }), limit: 1000 });
            for (const d of page.entries) records.push({ kind: 'entityDelete', entity: d.id });
            if (!page.more) break;
            after = page.entries[page.entries.length - 1].id;
        }
        if (s.original) pushAll(records, await this.eraseRecords(s.original));
        records.push({ kind: 'entityDelete', entity: s.id });
        return records;
    }

    /**
     * References to a world are by id, so a rename only changes its name. Characters' identity hashes include the
     * name on their card, so they are rewritten too.
     * @param {string} name
     * @param {string} newName
     * @returns {Promise<'ok' | 'missing' | 'taken'>}
     */
    rename(name, newName) {
        const [from, to] = [bookKey(name), bookKey(newName)];
        return this.lane([from, to], async () => {
            const found = await this.find(name);
            if (!found?.defined) return 'missing';
            if (from === to) return 'ok';
            const there = await this.find(newName);
            if (there?.defined) return 'taken';
            await this.store.commit(await this.renameRecords(found.id, there, from, to));
            return 'ok';
        });
    }

    /**
     * `there`: a placeholder under the new name (from a card linking a missing world); the renamed world takes over
     * its links.
     * @param {bigint} id
     * @param {{ id: bigint } | null} there
     * @param {string} from
     * @param {string} to
     * @returns {Promise<object[]>}
     */
    async renameRecords(id, there, from, to) {
        const [entity] = await this.lib.entities([id]);
        const update = { kind: 'entityUpdate', entity: id, type: TYPE.book, key: to, added: entity?.added ?? 0 };
        const records = there
            ? [{ kind: 'bookForward', from: there.id, into: id }, { kind: 'entityDelete', entity: there.id }, update]
            : [update];
        const linkers = [...(await this.linkers(id)), ...(there ? await this.linkers(there.id) : [])];
        pushAll(records, await this.lib.identityRecords(linkers, to, [from, to]));
        return records;
    }

    /**
     * @param {{ id: bigint, entity: import('./entity-values.js').StoredEntity | null }[]} books
     * @returns {Promise<boolean[]>}
     */
    async cardCopies(books) {
        const owned = await this.lib.ids(TYPE.ownedBook, books.map(b => `${b.id}:${SLOT.originalData}`));
        return books.map((b, i) => {
            if (owned[i] !== null) return true;
            const v = b.entity?.values.find(x => x.field === 'originalData');
            if (!v) return false;
            return isCardBookCopy({ originalData: v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)) });
        });
    }

    /**
     * @param {bigint} book
     * @returns {Promise<bigint[]>}
     */
    async linkers(book) {
        const out = [];
        for (const b of await this.store.worldQuery('resolving', { book })) {
            let after;
            for (;;) {
                const page = await this.store.worldQuery('linkers', { book: b, after, limit: 1000 });
                pushAll(out, page.ids);
                if (!page.more) break;
                after = page.ids[page.ids.length - 1];
            }
        }
        return out;
    }

    /**
     * @param {string} name
     * @param {{ uid: string | number, base_hash?: number | null, data?: object | null }[]} entryChanges
     * @param {{ key: string, base_hash?: number | null, value?: unknown }[]} fieldChanges
     * @param {Actor | null} [actor]
     * @param {bigint | null} [deleteSet] the delete's own id, which the entries it deletes are kept under
     * @returns {Promise<null | 'card copy' | { ok: true, entries: Record<string, object>, deleted: string[], fields: Record<string, unknown>, conflicts: object[], unreachableLoops: UnreachableLoop[] }>}
     */
    apply(name, entryChanges, fieldChanges, actor = null, deleteSet = null) {
        const key = bookKey(name);
        return this.lane([key], async () => {
            const found = await this.find(name);
            if (!found?.defined) return null;
            return this.applyInLane(found.id, entryChanges, fieldChanges, actor, [], deleteSet);
        });
    }

    /**
     * Must run in the book's lane. `also` is committed with the changes even if they are no-ops.
     * @param {bigint} book
     * @param {{ uid: string | number, base_hash?: number | null, data?: object | null }[]} entryChanges
     * @param {{ key: string, base_hash?: number | null, value?: unknown }[]} fieldChanges
     * @param {Actor | null} actor
     * @param {object[]} [also]
     * @returns {Promise<'card copy' | { ok: true, entries: Record<string, object>, deleted: string[], fields: Record<string, unknown>, conflicts: object[], unreachableLoops: UnreachableLoop[] }>}
     */
    async applyInLane(book, entryChanges, fieldChanges, actor, also = [], deleteSet = null) {
        const [bookEntity] = await this.lib.entities([book]);
        const copying = fieldChanges.some(c => c.key === 'originalData' && isCardBookCopy({ originalData: c.value }));
        if (copying && !(await this.cardCopies([{ id: book, entity: bookEntity }]))[0]) return 'card copy';
        const keys = entryChanges.map(c => String(c.uid));
        const ids = await this.lib.ids(TYPE.entry, keys.map(k => `${book}:${k}`));
        const entities = await this.lib.entities(ids);
        /** @type {Map<string, { entity: import('./entity-values.js').StoredEntity, position: number }>} */
        const touched = new Map();
        /** @type {Map<string, unknown>} */
        const writes = new Map();
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(actor, records);
        /** @type {Record<string, object>} */
        const stored = {};
        /** @type {string[]} */
        const deleted = [];
        /** @type {Record<string, unknown>} */
        const storedFields = {};
        /** @type {object[]} */
        const conflicts = [];
        /** @type {Map<string, object>} */
        const current = new Map();
        const keyOfEntity = await this.keysOfTargets(book, entities.flatMap(e => (e ? [e] : [])));
        entities.forEach((e, i) => {
            if (e && !current.has(keys[i])) current.set(keys[i], entryObject(e, false, keyOfEntity));
        });
        const deletedUids = [];
        const gone = new Set();
        for (const [i, change] of entryChanges.entries()) {
            const k = keys[i];
            const cur = current.get(k);
            const next = isPlainObject(change.data) ? { ...change.data, uid: /** @type {any} */ (cur)?.uid ?? change.uid } : null;
            const currentHash = cur === undefined ? null : jsonHash(cur);
            if (currentHash === (next ? jsonHash(next) : null)) continue;
            if (currentHash !== (change.base_hash ?? null)) {
                conflicts.push({ uid: k, current: cur ?? null });
                continue;
            }
            const e = /** @type {import('./entity-values.js').StoredEntity | null} */ (entities[i]);
            if (e && !gone.has(k)) touched.set(k, { entity: e, position: 0 });
            const nextJson = next && JSON.parse(JSON.stringify(next));
            if (nextJson) {
                current.set(k, nextJson);
                stored[k] = nextJson;
                writes.set(k, nextJson);
            } else {
                current.delete(k);
                if (touched.has(k)) {
                    const id = /** @type {any} */ (touched.get(k)).entity.id;
                    records.push({ kind: 'histEntityDelete', entity: id, ...stamp() });
                    if (deleteSet !== null) records.push({ kind: 'deletedIn', entry: id, book, set: deleteSet });
                }
                touched.delete(k);
                gone.add(k);
                writes.delete(k);
                deleted.push(k);
                deletedUids.push(change.uid);
            }
        }
        const deletedEntities = [...gone].flatMap(key => {
            const index = keys.indexOf(key);
            const e = index === -1 ? null : entities[index];
            return e ? [e.id] : [];
        });
        const sourcesOfDeleted = deletedEntities.length === 0 ? [] : await this.store.worldQuery('worldbuildingSourcesTargeting', { book, entities: deletedEntities, limit: RELATION_CHANGES_PER_STEP });
        if (writes.size > 0) {
            const numbers = await this.store.worldQuery('numbers', { book });
            let last = numbers.lastPosition ?? 0;
            /** @type {Map<string, bigint>} */
            const entityOfWrite = new Map([...writes.keys()].map(k => [k, touched.get(k)?.entity.id ?? this.lib.nextId++]));
            const targets = await this.relationTargets(book, [...writes.values()], [...touched.values()].map(x => x.entity), entityOfWrite, new Set(deletedEntities.map(String)));
            for (const [k, entry] of writes) {
                const had = touched.get(k);
                const id = /** @type {bigint} */ (entityOfWrite.get(k));
                pushAll(records, valueRecords(id, had?.entity ?? null, entryValues(entry, k, false, { targets, stored: had?.entity ?? null }), historyWrites(stamp)));
                if (!had) {
                    last += POSITION_GAP;
                    records.push({ kind: 'entityCreate', entity: id, type: TYPE.entry, key: `${book}:${k}`, added: 0 });
                    records.push({ kind: 'itemPlace', entity: book, list: 0, item: id, position: last });
                }
                const index = /** @type {any} */ (entry).displayIndex != null ? Number(/** @type {any} */ (entry).displayIndex) : undefined;
                if (!Object.is(index, had?.entity.entryIndex)) records.push({ kind: 'entryIndex', entry: id, book, ...(index === undefined ? {} : { index }) });
            }
        }
        const changes = () => also.length > 0 || records.some(r => /** @type {any} */ (r).kind !== 'keyMap');
        const started = () => {
            if (deletedEntities.length > 0) this.jobs.start(book);
        };
        if (fieldChanges.length === 0 && deletedUids.length === 0) {
            if (changes()) await this.store.commit([...records, ...also]);
            started();
            return { ok: /** @type {const} */ (true), entries: stored, deleted, fields: storedFields, conflicts, unreachableLoops: await this.unreachableLoops(book, records, sourcesOfDeleted) };
        }
        const s = { id: book, entity: bookEntity, entries: new Map(), original: null, relationOrders: [] };
        const [o] = await this.lib.ids(TYPE.ownedBook, [`${book}:${SLOT.originalData}`]);
        if (o !== null) s.original = await this.stored(o, false);
        const fields = this.assemble(/** @type {StoredBook} */ (s), true);
        const nextBook = { ...fields };
        let fieldsChanged = false;
        for (const change of fieldChanges) {
            const cur = fields[change.key];
            const next = change.value ?? undefined;
            const currentHash = cur === undefined ? null : jsonHash(cur);
            if (currentHash === (next === undefined ? null : jsonHash(next))) continue;
            if (currentHash !== (change.base_hash ?? null)) {
                conflicts.push({ key: change.key, current: cur ?? null });
                continue;
            }
            if (next === undefined) delete nextBook[change.key]; else setOwn(nextBook, change.key, next);
            storedFields[change.key] = next ?? null;
            fieldsChanged = true;
        }
        const original = /** @type {any} */ (nextBook.originalData);
        if (deletedUids.length > 0 && original && Array.isArray(original.entries)) {
            // eslint-disable-next-line eqeqeq
            const kept = original.entries.filter((/** @type {any} */ item) => !deletedUids.some(uid => item?.uid == uid));
            if (kept.length !== original.entries.length) {
                nextBook.originalData = { ...original, entries: kept };
                fieldsChanged = true;
            }
        }
        if (fieldsChanged) {
            pushAll(records, valueRecords(book, bookEntity, await this.withKindsKeptRelationsNeed(book, withBookOwnFields(bookValues(nextBook, true), bookEntity), bookEntity)));
            const ob = nextBook.originalData;
            if (isEntryList(ob)) {
                pushAll(records, (await this.bookRecords(s.original?.id ?? this.lib.nextId++, s.original, /** @type {Record<string, unknown>} */ (ob), { ownedKey: `${book}:${SLOT.originalData}` }, stamp)));
            } else if (s.original) {
                pushAll(records, this.deleteRecords(s.original, stamp));
            }
        }
        if (changes()) await this.store.commit([...records, ...also]);
        started();
        return { ok: /** @type {const} */ (true), entries: stored, deleted, fields: storedFields, conflicts, unreachableLoops: await this.unreachableLoops(book, records, sourcesOfDeleted) };
    }

    /**
     * @param {string} name
     * @param {number} [uid]
     * @returns {Promise<{ entry: { uid: number } } | 'missing' | 'full'>}
     */
    createEntry(name, uid) {
        const key = bookKey(name);
        return this.lane([key], async () => {
            const found = await this.find(name);
            if (!found?.defined) return 'missing';
            const numbers = await this.store.worldQuery('numbers', { book: found.id });
            const requestedUid = uid === undefined ? null : (await this.lib.ids(TYPE.entry, [`${found.id}:${uid}`]))[0] === null ? uid : null;
            const at = requestedUid ?? numbers.freeKey;
            if (at >= MAX_UID) return 'full';
            const id = this.lib.nextId++;
            await this.store.commit([
                { kind: 'entityCreate', entity: id, type: TYPE.entry, key: `${found.id}:${at}`, added: 0 },
                { kind: 'itemPlace', entity: found.id, list: 0, item: id, position: (numbers.lastPosition ?? 0) + POSITION_GAP },
            ]);
            return { entry: { uid: at } };
        });
    }

    /**
     * @param {string} name
     * @param {string | number} uid
     * @param {object} data
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: object, unreachableLoops: UnreachableLoop[] } | 'missing' | 'no entry'>}
     */
    editEntry(name, uid, data, actor = null) {
        const key = bookKey(name);
        return this.lane([key], async () => {
            const found = await this.find(name);
            if (!found?.defined) return 'missing';
            const k = String(uid);
            const [id] = await this.lib.ids(TYPE.entry, [`${found.id}:${k}`]);
            const [e] = id === null ? [null] : await this.lib.entities([id]);
            if (!e) return 'no entry';
            const { entry, records } = await this.writeEntry(found.id, e, data, actor);
            return { entry, unreachableLoops: await this.unreachableLoops(found.id, records) };
        });
    }

    /**
     * @param {bigint} book
     * @param {import('./entity-values.js').StoredEntity} e
     * @param {object} fields
     * @param {Actor | null} actor
     * @returns {Promise<{ entry: object, records: object[] }>}
     */
    async writeEntry(book, e, fields, actor) {
        const k = e.key.slice(e.key.indexOf(':') + 1);
        const entry = { ...fields, uid: /** @type {any} */ (entryObject(e, false)).uid };
        const targets = await this.relationTargets(book, [entry], [e], new Map([[k, e.id]]), new Set());
        /** @type {object[]} */
        const keyed = [];
        const records = valueRecords(e.id, e, entryValues(entry, k, false, { targets, stored: e }), historyWrites(await this.stamper(actor, keyed)));
        const index = /** @type {any} */ (entry).displayIndex != null ? Number(/** @type {any} */ (entry).displayIndex) : undefined;
        if (!Object.is(index, e.entryIndex)) records.push({ kind: 'entryIndex', entry: e.id, book, ...(index === undefined ? {} : { index }) });
        if (records.length > 0) await this.store.commit([...keyed, ...records]);
        return { entry, records };
    }

    /**
     * @param {bigint} book
     * @param {bigint} entry
     * @param {{ shown?: boolean }} [o] `shown`: null for a damaged entry instead of throwing
     * @returns {Promise<import('./entity-values.js').StoredEntity | null>}
     */
    async entryIn(book, entry, { shown = false } = {}) {
        const [e] = await this.lib.entities([entry]);
        if (shown && e?.damaged) return null;
        return e && e.type === TYPE.entry && e.key.startsWith(`${book}:`) ? e : null;
    }

    /**
     * Applies `edit` to an entry by entity ids. With `baseVersion`, `edit` runs on the entry at that version and is
     * merged with other sessions' changes since; unmergeable fields return a conflict.
     * @param {bigint} book
     * @param {bigint} entry
     * @param {(current: Record<string, unknown>) => Record<string, unknown> | { rejected: string }} edit
     * @param {Actor | null} [actor]
     * @param {bigint | null} [baseVersion]
     * @returns {Promise<'ok' | 'missing' | 'no entry' | { rejected: string } | { conflict: EntryConflict }>}
     */
    editEntryById(book, entry, edit, actor = null, baseVersion = null) {
        return this.inWorld(book, async (form, commit) => {
            const e = await this.entryIn(book, entry);
            if (!e) return 'no entry';
            const current = entryAsWorld(e, form);
            const over = baseVersion === null ? { next: edit(current) } : await this.editOver(e, form, current, edit, actor, baseVersion);
            if ('conflict' in over) return over;
            const { next } = over;
            if (typeof next.rejected === 'string') return { rejected: next.rejected };
            if (form === 'world') {
                await this.writeEntry(book, e, next, actor);
                return 'ok';
            }
            const written = entryToStore(e, form, current, next);
            if (typeof written.rejected === 'string') return { rejected: written.rejected };
            const k = e.key.slice(e.key.indexOf(':') + 1);
            const targets = await this.relationTargets(book, [written], [e], new Map([[k, e.id]]), new Set());
            /** @type {object[]} */
            const keyed = [];
            const records = valueRecords(e.id, e, entryValues(written, k, true, { targets, stored: e }), historyWrites(await this.stamper(actor, keyed)));
            const index = displayIndexOf(written, form);
            if (!Object.is(index, e.entryIndex)) records.push({ kind: 'entryIndex', entry: e.id, book, ...(index === undefined ? {} : { index }) });
            if (records.length > 0) await commit([...keyed, ...records]);
            return 'ok';
        });
    }

    /**
     * @param {import('./entity-values.js').StoredEntity} e
     * @param {BookForm} form
     * @param {Record<string, unknown>} current the current entry, world entry form
     * @param {(current: Record<string, unknown>) => Record<string, unknown> | { rejected: string }} edit
     * @param {Actor | null} actor
     * @param {bigint} baseVersion
     * @returns {Promise<{ next: Record<string, unknown> | { rejected: string } } | { conflict: EntryConflict }>}
     */
    async editOver(e, form, current, edit, actor, baseVersion) {
        const [version] = await this.store.worldQuery('lastChanges', { entities: [e.id] });
        if (version === baseVersion) return { next: edit(current) };
        const [session] = actor?.session ? await this.store.chatQuery('ids', { space: SPACE.session, keys: [actor.session] }) : [null];
        /** @type {import('./world-info/entry-merge.js').SlotSince[]} */
        const since = await this.store.worldQuery('entryChangesSince', { entity: e.id, since: baseVersion, ...(session === null ? {} : { session }) });
        if (since.length === 0) return { next: edit(current) };
        const was = entityAsOf(e, since);
        const base = was ? entryAsWorld(was, form) : current;
        const mine = edit(base);
        if (typeof mine.rejected === 'string') return { next: mine };
        const merged = was ? mergeEntry(base, mine, current) : { conflicts: unmerged(mine, current) };
        if ('merged' in merged) return { next: merged.merged };
        return { conflict: { version, fields: merged.conflicts } };
    }

    /**
     * Moves `entry` to right after `after` (first if null) in one commit, shifting entries that tie with `after` and
     * follow it.
     * @param {bigint} book
     * @param {bigint} entry
     * @param {bigint | null} after
     * @returns {Promise<'ok' | 'missing' | 'no entry' | { rejected: string }>}
     */
    placeInWorldOrder(book, entry, after) {
        return this.inWorld(book, async (form, commit) => {
            if (form !== 'world') return { rejected: 'Not available for a character\'s lorebook.' };
            const e = await this.entryIn(book, entry);
            if (!e) return 'no entry';
            if (after === entry) return 'ok';
            /** @type {{ rejected: string } | { displayIndex: number, moved: { entry: bigint, displayIndex: number }[] }} */
            const placed = await this.store.worldQuery('worldbuildingPositionAfter', { book, after, first: after === null });
            if ('rejected' in placed) return { rejected: placed.rejected };
            const records = [
                { kind: 'entryIndex', entry: e.id, book, index: placed.displayIndex },
                ...placed.moved.filter(m => m.entry !== e.id).map(m => ({ kind: 'entryIndex', entry: m.entry, book, index: m.displayIndex })),
            ];
            await commit(records);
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
     * @returns {Promise<{ changed: number } | 'missing' | { rejected: string }>}
     */
    applySortAsOrder(book, sort, { start, step, ascending }, actor = null) {
        return this.inWorld(book, async (form, commit) => {
            if (form !== 'world') return { rejected: CARD_BOOK_BULK_ERROR };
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
                const entities = (await this.lib.entities(chunk)).filter(e => e !== null && e.type === TYPE.entry && e.key.startsWith(`${book}:`));
                const rank = new Map(chunk.map((id, i) => [String(id), at + i]));
                /** @type {object[]} */
                const records = [];
                const stamp = await this.stamper(actor, records);
                const written = entities.flatMap(e => {
                    const index = /** @type {number} */ (rank.get(String(e.id)));
                    const order = ascending ? start + index * step : Math.max(start - index * step, 0);
                    const stored = /** @type {Record<string, unknown>} */ (entryObject(e, false));
                    return stored.order === order ? [] : [{ e, next: { ...stored, order } }];
                });
                if (written.length === 0) continue;
                const targets = await this.relationTargets(book, written.map(w => w.next), written.map(w => w.e), new Map(written.map(w => [w.e.key.slice(w.e.key.indexOf(':') + 1), w.e.id])), new Set());
                for (const { e, next } of written) {
                    pushAll(records, valueRecords(e.id, e, entryValues(next, e.key.slice(e.key.indexOf(':') + 1), false, { targets, stored: e }), historyWrites(stamp)));
                }
                await commit(records);
                changed += written.length;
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
     * @returns {Promise<{ entry: bigint, uid: string, unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing'>}
     */
    createEntryIn(book, { after, entry, relation }, loopCheckLimit, actor = null) {
        return this.inWorld(book, (form, commit) => this.createInLane(book, form, commit, { after, entry, relation }, loopCheckLimit, actor));
    }

    /**
     * Duplicates `entry` (fields, keys, relations) right after the original.
     * @param {bigint} book
     * @param {bigint} entry
     * @param {number} loopCheckLimit
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: bigint, uid: string, unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing' | 'no entry'>}
     */
    duplicateIn(book, entry, loopCheckLimit, actor = null) {
        return this.inWorld(book, async (form, commit) => {
            const e = await this.entryIn(book, entry);
            if (!e) return 'no entry';
            const copied = { ...entryAsWorld(e, form) };
            delete copied.uid;
            delete copied.displayIndex;
            return this.createInLane(book, form, commit, { after: entry, entry: copied, relation: null }, loopCheckLimit, actor);
        });
    }

    /**
     * Write step of `createEntryIn`; must run in the book's lane.
     * @param {bigint} book
     * @param {BookForm} form
     * @param {(records: object[]) => Promise<unknown>} commit
     * @param {{ after: bigint | null, entry: Record<string, unknown>, relation: { kind: number, target: bigint } | null }} creation
     * @param {number} loopCheckLimit
     * @param {Actor | null} actor
     * @returns {Promise<{ entry: bigint, uid: string, unreachableLoops: UnreachableLoop[] } | { rejected: string }>}
     */
    async createInLane(book, form, commit, { after, entry, relation }, loopCheckLimit, actor) {
        const numbers = await this.store.worldQuery('numbers', { book });
        if (numbers.freeKey >= MAX_UID) return { rejected: 'This world has no free entry number left.' };
        /** @type {{ rejected: string } | { displayIndex: number, moved: { entry: bigint, displayIndex: number }[] }} */
        const placed = await this.store.worldQuery('worldbuildingPositionAfter', { book, after });
        if ('rejected' in placed) return { rejected: placed.rejected };
        /** @type {unknown[]} */
        let relations = [];
        if (relation) {
            /** @type {{ rejected: string } | { json: string }} */
            const made = await this.store.worldQuery('worldbuildingRelationsOfNewEntry', { book, kind: relation.kind, target: relation.target });
            if ('rejected' in made) return { rejected: made.rejected };
            relations = JSON.parse(made.json);
        }
        const k = String(numbers.freeKey);
        const id = this.lib.nextId++;
        const extensions = isPlainObject(entry.extensions) ? /** @type {Record<string, unknown>} */ (entry.extensions) : {};
        const newEntry = {
            ...entry,
            uid: numbers.freeKey,
            displayIndex: placed.displayIndex,
            ...(relations.length > 0 ? { extensions: { ...extensions, relations } } : {}),
        };
        const written = form === 'card' ? newCardEntry(numbers.freeKey, newEntry) : newEntry;
        if (typeof written.rejected === 'string') return { rejected: written.rejected };
        const created = await this.relationTargets(book, [written], [], new Map([[k, id]]), new Set());
        if (relation) created.liveAfter.add(String(relation.target));
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(actor, records);
        records.push(
            ...valueRecords(id, null, entryValues(written, k, form === 'card', { targets: created, stored: null }), historyWrites(stamp)),
            { kind: 'entityCreate', entity: id, type: TYPE.entry, key: `${book}:${k}`, added: 0 },
            { kind: 'itemPlace', entity: book, list: 0, item: id, position: (numbers.lastPosition ?? 0) + POSITION_GAP },
            { kind: 'entryIndex', entry: id, book, index: placed.displayIndex },
        );
        const moving = await this.lib.entities(placed.moved.map(m => m.entry));
        const stored = moving.flatMap(e => (e ? [e] : []));
        const nexts = placed.moved.map((m, i) => {
            const e = moving[i];
            if (!e) return {};
            const current = entryAsWorld(e, form);
            return /** @type {Record<string, unknown>} */ (entryToStore(e, form, current, { ...current, displayIndex: m.displayIndex }));
        });
        const targets = await this.relationTargets(book, nexts, stored, new Map(stored.map(e => [e.key.slice(e.key.indexOf(':') + 1), e.id])), new Set());
        placed.moved.forEach((m, i) => {
            const e = moving[i];
            if (!e) return;
            const movedKey = e.key.slice(e.key.indexOf(':') + 1);
            pushAll(records, valueRecords(e.id, e, entryValues(nexts[i], movedKey, form === 'card', { targets, stored: e }), historyWrites(stamp)));
            records.push({ kind: 'entryIndex', entry: e.id, book, index: m.displayIndex });
        });
        await commit(records);
        return { entry: id, uid: k, unreachableLoops: await this.unreachableLoops(book, records, [], loopCheckLimit) };
    }

    /**
     * Deletes an entry by entity ids, at its current version (the delete path of `apply`).
     * @param {bigint} book
     * @param {bigint} entry
     * @param {Actor | null} [actor]
     * @param {bigint | null} [deleteSet] delete id the entry is stored under for undo
     * @returns {Promise<{ unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing' | 'no entry'>}
     */
    async deleteEntryById(book, entry, actor = null, deleteSet = null) {
        const [bookEntity] = await this.lib.entities([book]);
        if (bookEntity && characterOfBook(bookEntity) !== null) {
            return this.inWorld(book, async (form, commit) => {
                const e = await this.entryIn(book, entry);
                if (!e) return 'no entry';
                /** @type {object[]} */
                const records = [];
                const stamp = await this.stamper(actor, records);
                records.push({ kind: 'histEntityDelete', entity: e.id, ...stamp() });
                if (deleteSet !== null) records.push({ kind: 'deletedIn', entry: e.id, book, set: deleteSet });
                const sources = await this.store.worldQuery('worldbuildingSourcesTargeting', { book, entities: [e.id], limit: RELATION_CHANGES_PER_STEP });
                await commit(records);
                this.jobs.start(book);
                return { unreachableLoops: await this.unreachableLoops(book, records, sources) };
            });
        }
        if (!bookEntity || bookEntity.type !== TYPE.book) return 'missing';
        for (let tries = 0; tries < 3; tries++) {
            const e = await this.entryIn(book, entry);
            if (!e) return 'no entry';
            const current = entryObject(e, false, await this.keysOfTargets(book, [e]));
            const uid = e.key.slice(e.key.indexOf(':') + 1);
            const result = await this.apply(bookEntity.key, [{ uid, base_hash: jsonHash(current), data: null }], [], actor, deleteSet);
            if (result === null || result === 'card copy') return 'missing';
            if (result.deleted.length > 0) return { unreachableLoops: result.unreachableLoops };
        }
        return { rejected: 'The entry changed while it was being deleted; delete it again.' };
    }

    /**
     * @param {{ source: string, target: string, uid: string | number, deleteOriginal: boolean }} args
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: object, id: bigint, unreachableLoops: UnreachableLoop[] } | 'no source' | 'no target' | 'no entry' | 'full'>}
     */
    transplant({ source, target, uid, deleteOriginal }, actor = null) {
        return this.lane([bookKey(source), bookKey(target)], async () => {
            const [from, to] = [await this.find(source), await this.find(target)];
            if (!from?.defined) return 'no source';
            if (!to?.defined) return 'no target';
            const [id] = await this.lib.ids(TYPE.entry, [`${from.id}:${String(uid)}`]);
            const [e] = id === null ? [null] : await this.lib.entities([id]);
            if (!e) return 'no entry';
            const numbers = await this.store.worldQuery('numbers', { book: to.id });
            if (numbers.freeKey >= MAX_UID) return 'full';
            const moved = /** @type {Record<string, unknown>} */ (entryObject(e, false));
            if (isPlainObject(moved.extensions)) {
                const movedExtensions = /** @type {Record<string, unknown>} */ (moved.extensions);
                const extensions = { ...movedExtensions };
                delete extensions.relations;
                moved.extensions = extensions;
            }
            moved.uid = numbers.freeKey;
            moved.displayIndex = Math.max(-1, numbers.maxIndex ?? -1) + 1;
            const entry = JSON.parse(JSON.stringify(moved));
            const nid = this.lib.nextId++;
            const k = String(numbers.freeKey);
            /** @type {object[]} */
            const records = [];
            const stamp = await this.stamper(actor, records);
            records.push(
                ...valueRecords(nid, null, entryValues(entry, k, false), historyWrites(stamp)),
                { kind: 'entityCreate', entity: nid, type: TYPE.entry, key: `${to.id}:${k}`, added: 0 },
                { kind: 'itemPlace', entity: to.id, list: 0, item: nid, position: (numbers.lastPosition ?? 0) + POSITION_GAP },
                ...(entry.displayIndex === null ? [] : [{ kind: 'entryIndex', entry: nid, book: to.id, index: entry.displayIndex }]),
            );
            const sources = deleteOriginal ? await this.store.worldQuery('worldbuildingSourcesTargeting', { book: from.id, entities: [e.id], limit: RELATION_CHANGES_PER_STEP }) : [];
            if (deleteOriginal) records.push({ kind: 'histEntityDelete', entity: e.id, ...stamp() });
            await this.store.commit(records);
            if (deleteOriginal) this.jobs.start(from.id);
            return { entry, id: nid, unreachableLoops: await this.unreachableLoops(from.id, records, sources) };
        });
    }

    /**
     * @param {string} name
     * @param {string | number} uid
     * @returns {Promise<{ book: bigint, id: bigint } | 'missing' | 'no entry'>}
     */
    async entryOf(name, uid) {
        const found = await this.find(name);
        if (!found?.defined) return 'missing';
        const [id] = await this.lib.ids(TYPE.entry, [`${found.id}:${String(uid)}`]);
        return id === null ? 'no entry' : { book: found.id, id };
    }

    /**
     * Reads an entry of world `name` in world file form, with relation targets named by key.
     * @param {string} name
     * @param {string | number} uid
     * @returns {Promise<{ book: bigint, id: bigint, entry: Record<string, unknown> } | 'missing' | 'no entry'>}
     */
    async entryOfFile(name, uid) {
        const at = await this.entryOf(name, uid);
        if (typeof at === 'string') return at;
        const e = await this.entryIn(at.book, at.id);
        if (!e) return 'no entry';
        const object = /** @type {Record<string, unknown>} */ (entryObject(e, false));
        const targets = (relationsListOf(object) ?? []).map(targetEntryOf).filter(target => target !== null);
        /** @type {Map<string, string>} */
        const keyOfEntity = new Map();
        const stored = targets.length ? await this.lib.entities(targets.map(target => BigInt(target))) : [];
        for (const t of stored) {
            if (t && t.type === TYPE.entry && t.key.startsWith(`${at.book}:`)) keyOfEntity.set(String(t.id), t.key.slice(t.key.indexOf(':') + 1));
        }
        return { ...at, entry: /** @type {Record<string, unknown>} */ (relationsForFile(object, keyOfEntity)) };
    }

    /**
     * @param {{ world: string, uid: string | number }[]} entries
     * @returns {Promise<({ book: bigint, entry: bigint } | null)[]>}
     */
    async entryRefs(entries) {
        /** @type {Map<string, bigint | null>} */
        const books = new Map();
        for (const { world } of entries) {
            if (books.has(world)) continue;
            const found = await this.find(world);
            books.set(world, found?.defined ? found.id : null);
        }
        const keys = entries.map(({ world, uid }) => {
            const book = books.get(world);
            return book === null || book === undefined ? null : `${book}:${String(uid)}`;
        });
        const entryKeys = keys.filter(k => k !== null);
        const ids = entryKeys.length ? await this.lib.ids(TYPE.entry, entryKeys) : [];
        let next = 0;
        return keys.map((key, i) => {
            if (key === null) return null;
            const id = ids[next++];
            return id === null ? null : { book: /** @type {bigint} */ (books.get(entries[i].world)), entry: id };
        });
    }

    /**
     * Null for an entry that is gone, or that can't be read because it or its book is damaged.
     * @param {bigint[]} ids
     * @returns {Promise<({ book: string, bookName: string, uid: string, comment: unknown, key: unknown } | null)[]>}
     */
    async describeEntries(ids) {
        const entities = (await this.lib.entities(ids)).map(e => (e?.damaged ? null : e));
        const bookOf = (/** @type {import('./entity-values.js').StoredEntity} */ e) => BigInt(e.key.slice(0, e.key.indexOf(':')));
        const bookIds = [...new Set(entities.flatMap(e => (e ? [bookOf(e)] : [])))];
        const books = new Map((await this.lib.entities(bookIds)).map((b, i) => [bookIds[i], b]));
        return entities.map(e => {
            const book = e ? books.get(bookOf(e)) : null;
            if (!e || !book || book.damaged) return null;
            const name = book.values.find(v => v.field === 'name')?.text;
            const entry = /** @type {Record<string, unknown>} */ (entryObject(e, false));
            return {
                book: book.key,
                world: String(bookOf(e)),
                bookName: typeof name === 'string' && name ? name : book.key,
                uid: e.key.slice(e.key.indexOf(':') + 1),
                comment: entry.comment,
                key: entry.key,
                content: entry.content,
            };
        });
    }

    /**
     * @param {bigint} entity
     * @param {number | string | null} field
     * @param {{ before?: bigint, limit?: number }} [page]
     */
    history(entity, field, { before, limit = 50 } = {}) {
        return this.store.worldQuery('history', { entity, field, ...(before === undefined ? {} : { before }), limit });
    }

    /**
     * @param {bigint} entity
     * @param {number | string} field
     * @param {bigint} change
     * @returns {Promise<{ json: boolean, value: string } | null>}
     */
    historyValue(entity, field, change) {
        return this.store.worldQuery('historyValue', { entity, field, id: change });
    }

    /**
     * @param {bigint} entity
     * @param {{ after?: number | string | null, limit?: number }} [page]
     */
    historyFields(entity, { after, limit = 100 } = {}) {
        return this.store.worldQuery('historyFields', { entity, ...(after === undefined ? {} : { after }), limit });
    }

    /**
     * @param {string} name
     * @param {{ after?: bigint, limit?: number }} [page]
     * @returns {Promise<'missing' | { entries: { id: bigint, uid: string, position: number | null, index: number | null }[], more: boolean }>}
     */
    async deleted(name, { after, limit = 100 } = {}) {
        const found = await this.find(name);
        if (!found?.defined) return 'missing';
        const page = await this.store.worldQuery('deleted', { book: found.id, ...(after === undefined ? {} : { after }), limit });
        return {
            entries: page.entries.map((/** @type {any} */ d) => ({ id: d.id, uid: d.key, position: d.position, index: d.index })),
            more: page.more,
        };
    }

    /**
     * @param {string} name
     * @param {string | number} uid
     * @param {number | string} field
     * @param {bigint} change
     * @param {Actor | null} [actor]
     * @returns {Promise<{ entry: object } | 'missing' | 'no entry' | 'relations change by their own actions'>}
     */
    revert(name, uid, field, change, actor = null) {
        return this.lane([bookKey(name)], async () => {
            if (field === RELATIONS_FIELD) return 'relations change by their own actions';
            const at = await this.entryOf(name, uid);
            if (typeof at === 'string') return at;
            /** @type {object[]} */
            const records = [];
            const stamp = await this.stamper(actor, records);
            records.push({ kind: 'histRevert', entity: at.id, field, target: change, ...stamp() });
            if (field === DISPLAY_INDEX) {
                const [now] = await this.lib.entities([at.id]);
                const was = await this.historyValue(at.id, field, change);
                const v = was === null ? undefined : was.json ? JSON.parse(was.value) : was.value;
                const index = v != null ? Number(v) : undefined;
                if (!Object.is(index, now?.entryIndex)) records.push({ kind: 'entryIndex', entry: at.id, book: at.book, ...(index === undefined ? {} : { index }) });
            }
            await this.store.commit(records);
            const [e] = await this.lib.entities([at.id]);
            return { entry: entryObject(/** @type {import('./entity-values.js').StoredEntity} */ (e), false) };
        });
    }

    /**
     * @param {string} name
     * @param {bigint} id
     * @param {Actor | null} [actor]
     * @returns {Promise<{ uid: string, entry: object, unreachableLoops: UnreachableLoop[] } | 'missing' | 'no entry' | 'full'>}
     */
    async restore(name, id, actor = null) {
        const found = await this.find(name);
        return found?.defined ? this.restoreIn(found.id, id, actor) : 'missing';
    }

    /**
     * @param {bigint} book
     * @param {bigint} id
     * @param {Actor | null} [actor]
     * @returns {Promise<{ uid: string, entry: object, unreachableLoops: UnreachableLoop[] } | 'missing' | 'no entry' | 'full'>}
     */
    restoreIn(book, id, actor = null) {
        return this.inWorld(book, async (form, commit) => {
            const done = await this.restoreOne(book, id, commit, actor);
            if (typeof done === 'string') return done;
            const [e] = await this.lib.entities([id]);
            return { uid: done.uid, entry: entryAsWorld(/** @type {import('./entity-values.js').StoredEntity} */ (e), form), unreachableLoops: await this.unreachableLoops(book, done.records, [id]) };
        });
    }

    /**
     * Restores one deleted entry, keeping its uid if free. Must run in the book's lane.
     * @param {bigint} book
     * @param {bigint} id
     * @param {(records: object[]) => Promise<void>} commit
     * @param {Actor | null} actor
     * @returns {Promise<{ uid: string, records: object[] } | 'no entry' | 'full'>}
     */
    async restoreOne(book, id, commit, actor) {
        const page = await this.store.worldQuery('deleted', { book, after: id - 1n, limit: 1 });
        const d = page.entries[0];
        if (!d || d.id !== id) return 'no entry';
        let uid = /** @type {string} */ (d.key);
        const numbers = await this.store.worldQuery('numbers', { book });
        const [taken] = await this.lib.ids(TYPE.entry, [`${book}:${uid}`]);
        if (taken !== null) {
            if (numbers.freeKey >= MAX_UID) return 'full';
            uid = String(numbers.freeKey);
        }
        /** @type {number | null} */
        let position = d.position;
        if (position !== null) {
            const there = await this.store.worldQuery('entries', { book, ...(position > 0 ? { after: position - 1 } : {}), limit: 1 });
            if (there.entries[0]?.position === position) position = null;
        }
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(actor, records);
        const kept = await this.store.worldQuery('worldbuildingRelationsRetained', { book, entity: id });
        records.push(
            { kind: 'histRestore', entity: id, type: TYPE.entry, key: `${book}:${uid}`, added: 0, ...stamp() },
            ...(kept === null ? [] : historyWrites(stamp).json(id, RELATIONS_FIELD, kept.json, undefined)),
            { kind: 'itemPlace', entity: book, list: 0, item: id, position: position ?? (numbers.lastPosition ?? 0) + POSITION_GAP },
            ...(d.index === null ? [] : [{ kind: 'entryIndex', entry: id, book, index: d.index }]),
        );
        await commit(records);
        this.jobs.start(book);
        return { uid, records };
    }

    /**
     * New delete id: the next change id, which the delete's first deletion uses, so it is unique among deletes.
     * @returns {Promise<bigint>}
     */
    async newDeleteSet() {
        return (await this.lib.nextIds()).change;
    }

    /**
     * Restores the entries deleted under `set`, stopping that delete first if still running. The first chunk runs in
     * this request, the rest as a job.
     * @param {bigint} book
     * @param {bigint} set
     * @param {Actor} actor
     * @returns {Promise<{ restored: number, unreachableLoops: UnreachableLoop[] } | 'missing' | { rejected: string }>}
     */
    restoreSet(book, set, actor) {
        return this.inWorld(book, async (form, commit) => {
            const [bookEntity] = await this.lib.entities([book]);
            const jobs = bulkJobFields(bookEntity?.values ?? []);
            const deleting = jobs.filter(({ state }) => state.set === String(set));
            if (deleting.length > 0) {
                await commit(deleting.flatMap(({ job }) => [
                    { kind: 'valueDelete', entity: book, field: `${BULK_JOB_FIELD}${job}` },
                    { kind: 'valueDelete', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}` },
                ]));
            }
            const job = 1 + Math.max(0, ...jobs.map(field => field.job));
            /** @type {BulkJob} */
            const state = { action: { restoreSet: String(set) }, selected: { entries: [] }, except: [], actor };
            const step = await this.restoreChunk(book, job, state, commit, false);
            if ('rejected' in step) return step;
            if (step.more) this.jobs.start(book);
            return { restored: step.restored, unreachableLoops: step.unreachableLoops };
        });
    }

    /**
     * One chunk of a restore job: one commit per entry, then the job fields, written if more is left, else deleted
     * (if `stored`). Must run in the book's lane.
     * @param {bigint} book
     * @param {number} job
     * @param {BulkJob} state
     * @param {(records: object[]) => Promise<void>} commit
     * @param {boolean} stored
     * @returns {Promise<{ restored: number, more: boolean, unreachableLoops: UnreachableLoop[] } | { rejected: string }>}
     */
    async restoreChunk(book, job, state, commit, stored) {
        const set = BigInt(/** @type {{ restoreSet: string }} */ (state.action).restoreSet);
        /** @type {bigint[]} */
        const ids = await this.store.worldQuery('deletedIn', { book, set, limit: RELATION_CHANGES_PER_STEP });
        /** @type {object[]} */
        const records = [];
        const back = [];
        /** @type {{ rejected: string } | null} */
        let rejected = null;
        for (const id of ids) {
            const done = await this.restoreOne(book, id, commit, state.actor);
            if (done === 'full') {
                rejected = { rejected: 'This world has no free entry number left.' };
                break;
            }
            if (typeof done === 'string') continue;
            pushAll(records, done.records);
            back.push(id);
        }
        const more = rejected === null && ids.length === RELATION_CHANGES_PER_STEP && back.length > 0;
        const fields = [`${BULK_JOB_FIELD}${job}`, `${BULK_JOB_CURSOR_FIELD}${job}`];
        if (more) {
            await commit([
                ...(stored ? [] : [{ kind: 'textValue', entity: book, field: fields[0], text: JSON.stringify(state) }]),
                { kind: 'textValue', entity: book, field: fields[1], text: JSON.stringify({ cursor: null, done: back.length }) },
            ]);
        } else if (stored) {
            await commit(fields.map(field => ({ kind: 'valueDelete', entity: book, field })));
        }
        if (rejected) return rejected;
        return { restored: back.length, more, unreachableLoops: await this.unreachableLoops(book, records, back) };
    }

    /**
     * @param {string} name
     * @param {bigint} id
     * @param {{ field?: number | string | null, change?: bigint, marker?: boolean }} what
     * @param {Actor | null} [actor]
     * @returns {Promise<'ok' | 'missing' | 'no entry'>}
     */
    forget(name, id, { field = null, change, marker = true }, actor = null) {
        return this.lane([bookKey(name)], async () => {
            const found = await this.find(name);
            if (!found?.defined) return 'missing';
            const [e] = await this.lib.entities([id]);
            const live = e !== null && e.type === TYPE.entry && e.key.startsWith(`${found.id}:`);
            if (!live) {
                const page = await this.store.worldQuery('deleted', { book: found.id, after: id - 1n, limit: 1 });
                if (page.entries[0]?.id !== id) return 'no entry';
            }
            /** @type {object[]} */
            const records = [];
            const { id: own, ...who } = (await this.stamper(actor, records))();
            records.push({
                kind: 'histPurge',
                entity: id,
                ...(change === undefined ? {} : { target: change, ...(field === null ? {} : { field }) }),
                marker,
                ...(marker ? { id: own } : {}),
                ...who,
            });
            await this.store.commit(records);
            return 'ok';
        });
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
     * @param {import('./entity-values.js').StoredEntity[]} storedEntries
     * @param {Map<string, bigint>} written
     * @param {Set<string>} deletedHere
     * @returns {Promise<RelationTargets>}
     */
    async relationTargets(book, entries, storedEntries, written, deletedHere) {
        const entityOfKey = new Map(written);
        const keys = [...new Set(entries.flatMap(fileTargetKeysOf))].filter(key => !entityOfKey.has(key));
        const ids = keys.length > 0 ? await this.lib.ids(TYPE.entry, keys.map(key => `${book}:${key}`)) : [];
        keys.forEach((key, index) => {
            const id = ids[index];
            if (id !== null && id !== undefined) entityOfKey.set(key, id);
        });
        const liveAfter = new Set([...written.values()].map(String));
        const named = [...new Set([...entries.flatMap(storeTargetsOf), ...storedEntries.flatMap(storedTargetsOf), ...[...entityOfKey.values()].map(String)])]
            .filter(entity => !liveAfter.has(entity) && !deletedHere.has(entity) && /^\d+$/.test(entity));
        if (named.length > 0) {
            /** @type {bigint[]} */
            const live = await this.store.worldQuery('worldbuildingLiveEntriesOf', { book, entities: named.map(BigInt) });
            for (const entity of live) liveAfter.add(String(entity));
        }
        return { entityOfKey, liveAfter };
    }

    /**
     * @param {bigint} book
     * @param {import('./entity-values.js').StoredEntity[]} entities
     * @returns {Promise<Map<string, string>>}
     */
    async keysOfTargets(book, entities) {
        const targets = [...new Set(entities.flatMap(storedTargetsOf))].filter(entity => /^\d+$/.test(entity));
        /** @type {Map<string, string>} */
        const keyOfEntity = new Map();
        if (targets.length === 0) return keyOfEntity;
        for (const stored of await this.lib.entities(targets.map(BigInt))) {
            if (stored && stored.type === TYPE.entry && stored.key.startsWith(`${book}:`)) keyOfEntity.set(String(stored.id), stored.key.slice(stored.key.indexOf(':') + 1));
        }
        return keyOfEntity;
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
            ...(rewrite.before === null && !stored[i]?.values.some(value => value.field === EXTENSIONS) ? writes.json(rewrite.entity, EXTENSIONS, '', undefined) : []),
            ...writes.json(rewrite.entity, field, rewrite.json, rewrite.before ?? undefined),
        ]));
    }

    /**
     * Runs `write` in the book's lane (the character's lane for a character's own book). `write` must commit via the
     * given `commit`, not the store's: for a character's own book it adds the card's updated identity hash and data
     * size to each commit.
     * @param {bigint} book
     * @param {(form: BookForm, commit: (records: object[]) => Promise<unknown>) => Promise<T>} write
     * @returns {Promise<T | 'missing'>}
     * @template T
     */
    async inWorld(book, write) {
        const [bookEntity] = await this.lib.entities([book]);
        const owner = bookEntity ? characterOfBook(bookEntity) : null;
        if (owner !== null) {
            const [character] = await this.lib.entities([owner]);
            if (!character || character.type !== TYPE.character) return 'missing';
            return this.lib.serialized(TYPE.character, character.key, async () => {
                const [still] = await this.lib.entities([book]);
                if (!still || still.key !== bookEntity?.key || still.type !== TYPE.ownedBook) return 'missing';
                return write('card', records => this.lib.commitWithCardFigures(owner, records));
            });
        }
        if (!bookEntity || bookEntity.type !== TYPE.book) return 'missing';
        return this.lane([bookEntity.key], async () => {
            const found = await this.find(bookEntity.key);
            return found?.defined && found.id === book ? write('world', records => this.store.commit(records)) : 'missing';
        });
    }

    /**
     * Returns the form of `book` and its owning character, if any.
     * @param {bigint} book
     * @returns {Promise<{ form: BookForm, character: bigint | null } | null>}
     */
    async bookForm(book) {
        const [bookEntity] = await this.lib.entities([book]);
        if (!bookEntity) return null;
        const character = characterOfBook(bookEntity);
        if (character !== null) return { form: 'card', character };
        return bookEntity.type === TYPE.book ? { form: 'world', character: null } : null;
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
        return this.inWorld(book, async (form, commit) => {
            const id = 1 + (await this.relationKinds(book)).reduce((highest, kind) => Math.max(highest, kind.id), 0);
            await commit([{ kind: 'textValue', entity: book, field: relationKindField(id), text: name }]);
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
        return this.inWorld(book, async (form, commit) => {
            if (!(await this.relationKinds(book)).some(existing => existing.id === kind)) return 'no kind';
            await commit([{ kind: 'textValue', entity: book, field: relationKindField(kind), text: name }]);
            return 'ok';
        });
    }

    /**
     * @param {bigint} book
     * @param {number} kind
     * @returns {Promise<'ok' | 'missing' | 'no kind' | 'in use' | 'being merged'>}
     */
    deleteRelationKind(book, kind) {
        return this.inWorld(book, async (form, commit) => {
            const kinds = await this.relationKinds(book);
            const found = kinds.find(existing => existing.id === kind);
            if (!found) return 'no kind';
            if (found.mergingInto !== undefined || kinds.some(other => other.mergingInto === kind)) return 'being merged';
            if (await this.store.worldQuery('worldbuildingRelationKindInUse', { book, kind })) return 'in use';
            await commit([{ kind: 'valueDelete', entity: book, field: relationKindField(kind) }]);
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
        return this.inWorld(book, async (form, commit) => {
            if (kind === into) return 'same kind';
            const kinds = await this.relationKinds(book);
            const merged = kinds.find(existing => existing.id === kind);
            const kept = kinds.find(existing => existing.id === into);
            if (!merged || !kept) return 'no kind';
            if (merged.mergingInto !== undefined || kept.mergingInto !== undefined || kinds.some(other => other.mergingInto === kind)) return 'being merged';
            await commit([{ kind: 'textValue', entity: book, field: relationKindMergeField(kind), text: String(into) }]);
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
        return this.inWorld(book, async (form, commit) => {
            const rejected = rejection(await this.nameSuggestion(book));
            if (rejected !== null) return { rejected };
            await commit([{ kind: 'textValue', entity: book, field: NAME_SUGGESTION_FIELD, text: state }]);
            if (state === 'declined') return 'ok';
            if (!(await this.nameSuggestionChunk(book, commit)).ended) this.jobs.start(book);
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
        return this.inWorld(book, async (form, commit) => {
            const { ran } = await this.nameSuggestionChunk(book, commit);
            return { book, changedSources: [], touched: ran ? 'names' : 'relations' };
        });
    }

    /**
     * Must run in the book's lane.
     * @param {bigint} book
     * @param {(records: object[]) => Promise<unknown>} commit the lane's commit
     * @returns {Promise<{ ran: boolean, ended: boolean }>}
     */
    async nameSuggestionChunk(book, commit) {
        /** @type {{ job: 'marking' | 'undoing' | null, entries: { entity: bigint, before: string | null, names: string[], marked: string[] }[] }} */
        const chunk = await this.store.worldQuery('worldbuildingNameSuggestionChunk', { book, limit: RELATION_CHANGES_PER_STEP });
        if (chunk.job === null) return { ran: false, ended: true };
        const rewrites = chunk.entries.map(entry => ({ entity: entry.entity, before: entry.before, json: JSON.stringify(entry.names) }));
        const written = await this.rewriteRecords(NAMES_FIELD, rewrites.filter(rewrite => rewrite.json !== rewrite.before), await this.stamper(null, []));
        const marks = chunk.entries.map(entry => ({ kind: 'nameSuggestionMark', entry: entry.entity, names: JSON.stringify(entry.marked) }));
        const ended = chunk.entries.length < RELATION_CHANGES_PER_STEP;
        const end = !ended ? [] : [chunk.job === 'marking'
            ? { kind: 'textValue', entity: book, field: NAME_SUGGESTION_FIELD, text: 'done' }
            : { kind: 'valueDelete', entity: book, field: NAME_SUGGESTION_FIELD }];
        await commit([...written, ...marks, ...end]);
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
     * @returns {Promise<{ unreachableLoops: UnreachableLoop[] } | { rejected: string } | 'missing'>}
     */
    startBulk(book, { selected, except }, action, loopCheckLimit, actor = null, deleteSet = null) {
        const world = transferTargetOf(action);
        if (world !== null) {
            return this.transferLane(book, world, async () => {
                const [bookEntity] = await this.lib.entities([book]);
                const job = 1 + Math.max(0, ...bulkJobFields(bookEntity?.values ?? []).map(field => field.job));
                const step = await this.transferChunk(book, world, job, { action, selected, except, actor }, { cursor: null, done: 0 }, false);
                if ('ended' in step) return { rejected: step.ended };
                if (step.more) this.jobs.start(book);
                return { unreachableLoops: step.unreachableLoops };
            });
        }
        return this.inWorld(book, async (form, commit) => {
            if (form === 'card') return { rejected: CARD_BOOK_BULK_ERROR };
            const [bookEntity] = await this.lib.entities([book]);
            const job = 1 + Math.max(0, ...bulkJobFields(bookEntity?.values ?? []).map(field => field.job));
            const set = deleteSet === null ? {} : { set: String(deleteSet) };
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
        return this.inWorld(book, async (form, commit) => {
            const [bookEntity] = await this.lib.entities([book]);
            const found = bulkJobFields(bookEntity?.values ?? []).find(field => field.job === job);
            if (!found) return { book, changedSources: [], touched: 'entries' };
            if ('restoreSet' in found.state.action) {
                const restoring = await this.restoreChunk(book, job, found.state, commit, true);
                return { book, changedSources: [], unreachableLoops: restoring.unreachableLoops, touched: 'entries' };
            }
            const step = await this.bulkChunk(book, job, found.state, found.at, true);
            return 'ended' in step
                ? { book, changedSources: [], touched: 'entries' }
                : { book, changedSources: step.changedSources, ...(step.unreachableLoops ? { unreachableLoops: step.unreachableLoops } : {}), touched: 'entries' };
        });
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
        const verb = 'delete' in action ? 'delete' : 'set' in action || 'fillTitles' in action ? 'set' : 'moveTo' in action ? 'moveTo' : 'alsoPutIn';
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
        const entities = (await this.lib.entities(chunk.entities)).filter(e => e !== null && e.type === TYPE.entry && e.key.startsWith(`${book}:`));
        if ('delete' in action) {
            const keyOfEntity = await this.keysOfTargets(book, entities);
            const changes = entities.map(e => ({ uid: e.key.slice(e.key.indexOf(':') + 1), base_hash: jsonHash(entryObject(e, false, keyOfEntity)), data: null }));
            const done = await this.applyInLane(book, changes, [], state.actor, also, state.set === undefined ? null : BigInt(state.set));
            return { more, changedSources: [], unreachableLoops: typeof done === 'object' ? done.unreachableLoops : [] };
        }
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(state.actor, records);
        if ('set' in action || 'fillTitles' in action) {
            const nexts = entities.map(e => {
                const stored = /** @type {Record<string, unknown>} */ (entryObject(e, false));
                return 'set' in action ? { ...stored, ...action.set } : { ...stored, ...titleFromKeys(stored) };
            });
            const targets = await this.relationTargets(book, nexts, entities, new Map(entities.map(e => [e.key.slice(e.key.indexOf(':') + 1), e.id])), new Set());
            entities.forEach((e, i) => {
                pushAll(records, valueRecords(e.id, e, entryValues(nexts[i], e.key.slice(e.key.indexOf(':') + 1), false, { targets, stored: e }), historyWrites(stamp)));
            });
            if (also.length > 0 || records.some(r => /** @type {any} */ (r).kind !== 'keyMap')) await this.store.commit([...records, ...also]);
            return { more, changedSources: [] };
        }
        pushAll(records, await this.rewriteRecords(RELATIONS_FIELD, chunk.rewrites, stamp));
        if (also.length > 0 || records.some(r => /** @type {any} */ (r).kind !== 'keyMap')) await this.store.commit([...records, ...also]);
        return { more, changedSources: chunk.rewrites.map(rewrite => rewrite.entity) };
    }

    /**
     * Runs `write` in both worlds' lanes. Both must exist and be worlds (not character books): returns 'missing' for a
     * bad source, `{ rejected }` for a bad target.
     * @template T
     * @param {bigint} book
     * @param {bigint} toBook
     * @param {() => Promise<T>} write
     * @returns {Promise<T | 'missing' | { rejected: string }>}
     */
    async transferLane(book, toBook, write) {
        const [from, to] = await this.lib.entities([book, toBook]);
        if (from && characterOfBook(from) !== null) return { rejected: CARD_BOOK_BULK_ERROR };
        if (!from || from.type !== TYPE.book) return 'missing';
        if (to && characterOfBook(to) !== null) return { rejected: CARD_ENTRY_STAYS_ERROR };
        if (!to || to.type !== TYPE.book) return { rejected: TRANSFER_TARGET_MISSING };
        if (book === toBook) return { rejected: 'The entries are already in that world.' };
        return this.lane([from.key, to.key], async () => {
            const [stillFrom, stillTo] = [await this.find(from.key), await this.find(to.key)];
            if (!stillFrom?.defined || stillFrom.id !== book) return 'missing';
            if (!stillTo?.defined || stillTo.id !== toBook) return { rejected: TRANSFER_TARGET_MISSING };
            return write();
        });
    }

    /**
     * One chunk of a copy/move job; must run in both worlds' lanes. Each entry is appended to `toBook` without its
     * relations; a move deletes the original in the same commit.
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
        const entities = (await this.lib.entities(chunk.entities)).filter(e => e !== null && e.type === TYPE.entry && e.key.startsWith(`${book}:`));
        const numbers = await this.store.worldQuery('numbers', { book: toBook });
        if (numbers.freeKey + entities.length > MAX_UID) {
            if (removed.length > 0) await this.store.commit(removed);
            return { ended: 'That world has no free entry number left.' };
        }
        const more = chunk.next !== null;
        const also = !more ? removed : [
            ...(stored ? [] : [{ kind: 'textValue', entity: book, field: `${BULK_JOB_FIELD}${job}`, text: JSON.stringify(state) }]),
            { kind: 'textValue', entity: book, field: `${BULK_JOB_CURSOR_FIELD}${job}`, text: JSON.stringify({ cursor: chunk.next, done: at.done + entities.length }) },
        ];
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(state.actor, records);
        entities.forEach((e, i) => pushAll(records, this.copyRecords(e, toBook, numbers, i, stamp)));
        const sources = moving && entities.length > 0
            ? await this.store.worldQuery('worldbuildingSourcesTargeting', { book, entities: entities.map(e => e.id), limit: RELATION_CHANGES_PER_STEP })
            : [];
        if (moving) for (const e of entities) records.push({ kind: 'histEntityDelete', entity: e.id, ...stamp() });
        await this.store.commit([...records, ...also]);
        if (moving && entities.length > 0) this.jobs.start(book);
        return { more, unreachableLoops: moving ? await this.unreachableLoops(book, records, sources) : [] };
    }

    /**
     * Records creating a copy of `e` in `toBook` without its relations, as the `index`th new entry after `numbers`:
     * next free key, last in order.
     * @param {import('./entity-values.js').StoredEntity} e
     * @param {bigint} toBook
     * @param {{ freeKey: number, maxIndex: number | null, lastPosition: number | null }} numbers
     * @param {number} index
     * @param {() => object} stamp
     * @returns {object[]}
     */
    copyRecords(e, toBook, numbers, index, stamp) {
        const copied = /** @type {Record<string, unknown>} */ (entryObject(e, false));
        if (isPlainObject(copied.extensions)) {
            const extensions = { ...(/** @type {Record<string, unknown>} */ (copied.extensions)) };
            delete extensions.relations;
            copied.extensions = extensions;
        }
        const key = numbers.freeKey + index;
        copied.uid = key;
        copied.displayIndex = Math.max(-1, numbers.maxIndex ?? -1) + 1 + index;
        const entry = JSON.parse(JSON.stringify(copied));
        const id = this.lib.nextId++;
        return [
            ...valueRecords(id, null, entryValues(entry, String(key), false), historyWrites(stamp)),
            { kind: 'entityCreate', entity: id, type: TYPE.entry, key: `${toBook}:${key}`, added: 0 },
            { kind: 'itemPlace', entity: toBook, list: 0, item: id, position: (numbers.lastPosition ?? 0) + POSITION_GAP * (index + 1) },
            { kind: 'entryIndex', entry: id, book: toBook, index: entry.displayIndex },
        ];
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
            const done = await this.jobs.attempt(merge.book, `merging relation kind ${merge.kind}`, () => this.inWorld(merge.book, async (form, commit) => {
                /** @type {RelationRewrites} */
                const chunk = await this.store.worldQuery('worldbuildingKindMergeRewrites', { book: merge.book, kind: merge.kind, into: merge.into, limit: RELATION_CHANGES_PER_STEP });
                if (chunk.rewrites.length > 0) {
                    await commit([
                        ...(await this.rewriteRecords(RELATIONS_FIELD, chunk.rewrites, await this.stamper(null, []))),
                        ...chunk.places.map(({ entity, target }) => ({ kind: 'relationPlace', place: entity, relationKind: merge.into, target, first: false })),
                    ]);
                    return { book: merge.book, changedSources: chunk.rewrites.map(rewrite => rewrite.entity), touched: /** @type {const} */ ('relations') };
                }
                await commit([{ kind: 'valueDelete', entity: merge.book, field: relationKindField(merge.kind) }]);
                return { book: merge.book, changedSources: [], touched: /** @type {const} */ ('relations') };
            }));
            if (done !== 'missing') return done;
        }
        for (const due of pending.mergeRecordsDue) {
            const done = await this.jobs.attempt(due.book, `ending the merge of relation kind ${due.kind}`, () => this.inWorld(due.book, async (form, commit) => {
                await commit([{ kind: 'valueDelete', entity: due.book, field: relationKindMergeField(due.kind) }]);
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
        return this.inWorld(book, async (form, commit) => {
            /** @type {{ before: string | null, json: string, place: { target: bigint, after: bigint | null, first: boolean } | null } | null} */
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
                    const writes = historyWrites(stamp);
                    const [entryEntity] = await this.lib.entities([edit.entry]);
                    if (!entryEntity?.values.some(value => value.field === EXTENSIONS)) pushAll(records, basedOn(entryEntity, writes.json(edit.entry, EXTENSIONS, '', undefined)));
                    pushAll(records, basedOn(entryEntity, writes.json(edit.entry, RELATIONS_FIELD, edited.json, edited.before ?? undefined)));
                }
                const { user, session } = stamp();
                for (const record of placed.values()) records.push({ ...record, ...(user === undefined ? {} : { user }), ...(session === undefined ? {} : { session }) });
                await commit(records);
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
        const s = await this.stored(id, false);
        return s.entity ? this.assemble(s, false) : undefined;
    }

    /**
     * Makes a new lorebook of a card's `character_book`.
     * @param {Record<string, unknown>} book
     * @param {string} name the first free one like it is used
     * @param {(id: bigint, records: object[]) => Promise<void>} commit has to commit `records`, with what belongs with them
     * @param {Actor | null} [actor]
     * @returns {Promise<{ book: bigint, name: string, unreachableLoops: UnreachableLoop[] }>}
     */
    async addCardBook(book, name, commit, actor = null) {
        const data = { ...book, entries: (await import('./world-info/candidate-resolution.js')).convertCharacterBook(/** @type {any} */ (book)).entries };
        for (let n = 1; ; n++) {
            const free = n === 1 ? name : `${name} ${n}`;
            const key = bookKey(free);
            const made = await this.lane([key], async () => {
                const [found] = await this.lib.ids(TYPE.book, [key]);
                if (found !== null && (await this.exists(free))) return null;
                const id = found ?? this.lib.nextId++;
                /** @type {object[]} */
                const keyed = [];
                const records = await this.bookRecords(id, found === null ? null : await this.stored(found, true), { ...data, name: free }, { world: true }, await this.stamper(actor, keyed));
                if (found === null) records.unshift({ kind: 'entityCreate', entity: id, type: TYPE.book, key, added: Date.now() });
                await commit(id, [...keyed, ...records]);
                return { book: id, name: free, unreachableLoops: await this.unreachableLoops(id, records) };
            });
            if (made) return made;
        }
    }

    /**
     * @param {bigint} owner
     * @param {string} slot
     */
    async owned(owner, slot) {
        const [id] = await this.lib.ids(TYPE.ownedBook, [`${owner}:${slot}`]);
        if (id === null) return undefined;
        return this.assemble(await this.stored(id, false), false);
    }

    /**
     * The owner's entity and its `slot` book as they will be after `records` commit.
     * @param {bigint} owner
     * @param {string} slot
     * @param {object[]} records
     * @returns {Promise<{ character: import('./entity-values.js').StoredEntity | null, book: Record<string, unknown> | undefined }>}
     */
    async ownedAfter(owner, slot, records) {
        /** @type {{ character: any, book: any, entries: { entity: any, position: number }[], relationOrders: import('./world-info/relation-order.js').RelationList[] }} */
        const preview = await this.store.cardPreview(records, owner, slot);
        if (!preview.book) return { character: preview.character, book: undefined };
        const entries = new Map(preview.entries.map(x => [x.entity.key.slice(x.entity.key.indexOf(':') + 1), x]));
        return { character: preview.character, book: this.assemble({ id: preview.book.id, entity: preview.book, entries, original: null, relationOrders: preview.relationOrders }, false) };
    }

    /**
     * @param {bigint} owner
     * @param {string} slot
     * @param {Record<string, unknown> | undefined} book
     * @param {Actor | null} [actor]
     */
    async ownedRecords(owner, slot, book, actor = null) {
        const [id] = await this.lib.ids(TYPE.ownedBook, [`${owner}:${slot}`]);
        const s = id === null ? null : await this.stored(id, false);
        /** @type {object[]} */
        const records = [];
        const stamp = await this.stamper(actor, records);
        if (book === undefined) return s ? [...records, ...this.deleteRecords(s, stamp)] : [];
        return [...records, ...(await this.bookRecords(id ?? this.lib.nextId++, s, book, { ownedKey: `${owner}:${slot}` }, stamp))];
    }
}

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
 * @param {boolean} world
 * @returns {Record<string, unknown>}
 */
function assembleBook(s, world) {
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
    const uids = keysOfEntities(s.entries);
    const relationOrder = relationOrderForFile(s.relationOrders, id => {
        const uid = uids.get(String(id));
        return uid === undefined ? undefined : keyForFile(uid);
    });
    if (relationOrder.length > 0) found.set(RELATION_ORDER, relationOrder);
    if (s.original) found.set('originalData', assembleBook(s.original, false));
    const list = [...s.entries.values()].sort((a, b) => a.position - b.position);
    if (world) {
        /** @type {Record<string, unknown>} */
        const entries = {};
        for (const x of list) setOwn(entries, x.entity.key.slice(x.entity.key.indexOf(':') + 1), entryObject(x.entity, false, uids));
        found.set('entries', entries);
    } else {
        found.set('entries', list.map(x => entryObject(x.entity, true, uids)));
    }
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const k of ordered(bookCanonical([...found.keys()]), order)) setOwn(out, k, found.get(k));
    return out;
}

/**
 * @param {any} bookWithEntries
 * @returns {StoredBook}
 */
function storedBookFrom(bookWithEntries) {
    return {
        id: bookWithEntries.id,
        entity: bookWithEntries.entity,
        entries: new Map(bookWithEntries.entries.map((/** @type {any} */ x) => [x.entity.key.slice(x.entity.key.indexOf(':') + 1), x])),
        original: bookWithEntries.original ? storedBookFrom(bookWithEntries.original) : null,
        relationOrders: bookWithEntries.relationOrders,
    };
}

/**
 * @param {any} store
 * @param {string} name
 * @returns {boolean}
 */
export function bookExistsHere(store, name) {
    const key = bookKey(name);
    return key ? store.worldBookExistsSync(key) : false;
}

/**
 * @param {any} store
 * @param {string} name
 * @returns {Record<string, unknown> | null}
 */
export function readBookHere(store, name) {
    const key = bookKey(name);
    if (!key) return null;
    const bookWithEntries = store.worldBookSync(key);
    return bookWithEntries ? assembleBook(storedBookFrom(bookWithEntries), true) : null;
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
