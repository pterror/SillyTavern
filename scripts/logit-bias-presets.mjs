// Migration helpers for convert-settings-statements.mjs and convert-logit-bias-and-last-opened.mjs.
// Before 337ba42b0, a logit bias list was a `TYPE.biasList` entity keyed by name with `TYPE.biasEntry` parts in list 0,
// chosen by `chat/bias_preset_selected`. Now each list is a preset stating only `chat/logit_bias`, switched on where
// it was chosen. Before a353618c0, the editor's last-opened book was book-choice slot 2 at the user; now it is the
// user setting `world_info/last_opened`.
import { TYPE } from '../src/library-codes.js';
import { changed, presetId, singleOf, singles, singlesOf, switchesOf } from '../src/settings-cascade.js';
import { BIAS_SUFFIX, biasPresetNamed, isBiasPreset, presetDraft, switchStatement } from '../src/settings-model/presets.js';
import { biasListToUpstream } from '../src/settings-model/sampler-presets.js';
import { readDraft } from '../src/settings-model/model-store.js';
import { chooseRecord, readChoices } from '../src/settings-model/book-choices.js';
import { keyOf } from '../src/settings-model/keys.js';
import { bookKey } from '../src/world-info-keys.js';
import { CHAT_LOGIT_BIAS } from '../public/scripts/settings.js';
import { WORLD_INFO_LAST_OPENED } from '../src/world-info/settings.js';

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */
/** @typedef {{ key: string, name: string, statements: Statement[] }} Preset */
/** @typedef {{ name: string, entries: Record<string, unknown>[], ids: bigint[], recovered: boolean }} BiasList */

/** Old selection setting; SELECTED_NAMES adds its page path and file key. */
export const SELECTED = 'chat/bias_preset_selected';
const SELECTED_NAMES = new Set([SELECTED, 'oai_settings.bias_preset_selected', 'preset.openai/bias_preset_selected']);
/** Upstream's selection when none is chosen. */
export const DEFAULT_LIST = 'Default (none)';
/** `CHOICE.lastOpened` before a353618c0. */
const LAST_OPENED_SLOT = 2;
const DEFINED = 'model:defined';
/** List item fields start here: `ITEM_FIELDS + item * 8 + list` (`itemField`). */
const ITEM_FIELDS = 1024;
const PAGE = 500;

/** @param {Statement} statement */
const nameOf = statement => {
    const set = /** @type {any} */ (statement.set);
    return set && typeof set === 'object' && set.key === 'name' && typeof set.equals === 'string' ? set.equals : undefined;
};

/** @param {Statement} statement */
export const isSelection = statement => SELECTED_NAMES.has(nameOf(statement) ?? '');

/**
 * Reconstructs a deleted entity from history: last set value per field, and placed items per list in position order.
 * @param {any} lib
 * @param {bigint} entity
 */
async function fromHistory(lib, entity) {
    /** @type {Record<string, unknown>} */
    const values = {};
    /** @type {Map<number, { item: bigint, position: number }[]>} */
    const lists = new Map();
    /** @type {any} */
    let after;
    for (;;) {
        const page = await lib.store.worldQuery('historyFields', { entity, ...(after === undefined ? {} : { after }), limit: PAGE });
        for (const field of page.fields) {
            if (field === null || field === DEFINED) continue;
            const [last] = (await lib.store.worldQuery('history', { entity, field, limit: 1 })).changes;
            if (!last) continue;
            if (typeof field === 'number' && field >= ITEM_FIELDS) {
                if (last.kind !== 'place') continue;
                const list = (field - ITEM_FIELDS) % 8;
                lists.set(list, [...(lists.get(list) ?? []), { item: BigInt((field - ITEM_FIELDS - list) / 8), position: Number(last.position) }]);
            } else if (typeof field === 'string' && last.kind === 'set') {
                const found = await lib.store.worldQuery('historyValue', { entity, field, id: last.id });
                values[field] = found.json ? JSON.parse(found.value) : found.value;
            }
        }
        if (!page.more || !page.fields.length) break;
        after = page.fields[page.fields.length - 1];
    }
    for (const items of lists.values()) items.sort((a, b) => a.position - b.position);
    return { values, lists };
}

/**
 * Returns stored bias lists. If there are none, recovers from history the lists a page save deleted after 337ba42b0:
 * such a save deleted all lists at once with no session, so the newest such batch is used. Returns nothing to
 * recover if a bias preset exists or a session (the converter) deleted a list, i.e. already converted.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 * @param {Map<string, Statement[]>} presets lists by key
 * @returns {Promise<BiasList[]>}
 */
export async function biasLists(lib, entitiesOf, presets) {
    /** @type {BiasList[]} */
    const out = [];
    for await (const entity of entitiesOf(lib, TYPE.biasList)) {
        if (!entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) continue;
        const draft = await readDraft(lib, TYPE.biasList, entity.key);
        if (!draft) continue;
        const parts = (entity.items ?? []).map((/** @type {{ item: number | bigint }} */ i) => BigInt(i.item));
        out.push({ name: entity.key, entries: biasListToUpstream(draft), ids: [...parts, entity.id], recovered: false });
    }
    if (out.length || [...presets.values()].some(statements => isBiasPreset({ statements }))) return out;

    /** @type {Map<bigint, { kind: number, key: string }>} */
    const deleted = new Map();
    let after = 0n;
    for (;;) {
        const page = await lib.store.chatQuery('entityChanges', { after, limit: PAGE });
        for (const change of page.entries) {
            if (change.deletedEntity && [TYPE.biasList, TYPE.biasEntry].includes(change.deletedEntity.kind)) deleted.set(BigInt(change.id), change.deletedEntity);
        }
        if (!page.more || !page.entries.length) break;
        after = page.entries[page.entries.length - 1].pos;
    }
    const deletions = [];
    for (const [id, { kind, key }] of deleted) {
        if (kind !== TYPE.biasList) continue;
        const [change] = (await lib.store.worldQuery('history', { entity: id, limit: 1 })).changes;
        if (change?.kind !== 'deleted') continue;
        if (change.session !== null) return out;
        deletions.push({ id, key, time: Number(change.time) });
    }
    if (!deletions.length) return out;
    const newest = Math.max(...deletions.map(d => d.time));
    for (const { id, key } of deletions.filter(d => d.time === newest)) {
        const entries = [];
        for (const { item } of (await fromHistory(lib, id)).lists.get(0) ?? []) {
            const { values } = await fromHistory(lib, item);
            const partKey = deleted.get(item)?.key;
            // `keyedPart` keys are `<list>:<id>`; restore `id` from the key unless it was `<list>:#…` (no id).
            entries.push(Object.hasOwn(values, 'id') || partKey === undefined || partKey.startsWith(`${key}:#`) ? values : { id: partKey.slice(key.length + 1), ...values });
        }
        out.push({ name: key, entries, ids: [], recovered: true });
    }
    return out;
}

/**
 * Makes a preset per list stating `chat/logit_bias`, as the upstream import does. Keys come from `biasKeys` (needed
 * earlier for switches); names are deduplicated last with `BIAS_SUFFIX`. Lists whose key already exists are skipped.
 * @param {BiasList[]} lists
 * @param {Map<string, string>} keys preset key by list name
 * @param {{ presets: Map<string, Statement[]>, names: Map<string, string>, taken: Set<string> }} into
 *   existing presets (lists by key, keys by name, taken names); mutated
 * @returns {any[]} drafts
 */
export function biasPresetsOf(lists, keys, into) {
    const drafts = [];
    for (const { name, entries } of lists) {
        const key = /** @type {string} */ (keys.get(name));
        if (into.presets.has(key)) continue;
        let unique = name;
        for (let n = 1; into.taken.has(unique); n++) unique = n === 1 ? `${name}${BIAS_SUFFIX}` : `${name}${BIAS_SUFFIX} ${n}`;
        const statements = singles({ [CHAT_LOGIT_BIAS.name]: entries });
        drafts.push(presetDraft(key, unique, statements));
        into.taken.add(unique);
        into.names.set(unique, key);
        into.presets.set(key, statements);
    }
    return drafts;
}

/**
 * @param {BiasList[]} lists
 * @param {string} handle
 */
export const biasKeys = (lists, handle) => new Map(lists.map(({ name }) => [name, keyOf(handle, `preset:logit_bias:${name}`)]));

/**
 * Resolves a list name to a bias preset key: the one made from the list, else an existing preset by name (or with
 * `BIAS_SUFFIX`).
 * @param {Map<string, string>} made
 * @param {Map<string, Statement[]>} presets
 * @param {Map<string, string>} names
 * @returns {(name: string) => string | undefined}
 */
export function biasKeyOf(made, presets, names) {
    return name => made.get(name) ?? biasPresetNamed([...names].map(([named, key]) => ({ key, name: named, statements: presets.get(key) ?? [] })), name);
}

/**
 * Replaces each bias list selection in place with its preset switch. Unknown names are dropped and passed to
 * `unknown`; duplicate switches are dropped. Returns `list` itself when unchanged.
 * @param {Statement[]} list
 * @param {(name: string) => string | undefined} keyOfName
 * @param {(name: unknown) => void} unknown
 * @returns {Statement[]}
 */
export function withBiasSwitches(list, keyOfName, unknown) {
    if (!list.some(isSelection)) return list;
    /** @type {Statement[]} */
    const out = [];
    for (const statement of list) {
        if (!isSelection(statement)) {
            out.push(statement);
            continue;
        }
        const key = singleOf(statement) === undefined || typeof statement.value !== 'string' ? undefined : keyOfName(statement.value);
        if (key === undefined) {
            unknown(statement.value);
            continue;
        }
        const on = switchStatement(key);
        if (!out.some(s => s.set === true && s.aspect === on.aspect)) out.push(on);
    }
    return out;
}

/**
 * True if the list states `chat/logit_bias` or switches on a preset that does (recursively).
 * @param {Statement[]} list
 * @param {Map<string, Statement[]>} presets
 * @param {Set<string>} [seen]
 * @returns {boolean}
 */
export function givesBias(list, presets, seen = new Set()) {
    if (Object.hasOwn(singlesOf({ statements: list }), CHAT_LOGIT_BIAS.name)) return true;
    return Object.entries(switchesOf({ statements: list })).some(([id, on]) => {
        const key = id.slice(presetId('').length);
        if (!on || !id.startsWith(presetId('')) || seen.has(key)) return false;
        seen.add(key);
        return givesBias(presets.get(key) ?? [], presets, seen);
    });
}

/**
 * Recovers a bias list selection a page save deleted after 337ba42b0, from the newest historical user list with one,
 * plus the statement before it. Undefined if `now` states a bias, a selection, or directly switches on a bias preset
 * (an indirect switch through another preset does not count).
 * @param {any} lib
 * @param {bigint} user
 * @param {string} field user list field
 * @param {Statement[]} now
 * @param {Map<string, Statement[]>} presets
 * @returns {Promise<{ statement: Statement, after: Statement | undefined } | undefined>}
 */
export async function deletedSelection(lib, user, field, now, presets) {
    const own = Object.entries(switchesOf({ statements: now })).some(([id, on]) => on && id.startsWith(presetId('')) && isBiasPreset({ statements: presets.get(id.slice(presetId('').length)) ?? [] }));
    if (own || now.some(isSelection) || Object.hasOwn(singlesOf({ statements: now }), CHAT_LOGIT_BIAS.name)) return undefined;
    /** @type {bigint | undefined} */
    let before;
    for (;;) {
        const page = await lib.store.worldQuery('history', { entity: user, field, ...(before === undefined ? {} : { before }), limit: PAGE });
        for (const change of page.changes) {
            if (change.kind === 'delete') continue;
            const found = await lib.store.worldQuery('historyValue', { entity: user, field, id: change.id });
            const list = found?.json ? JSON.parse(found.value) : found?.value;
            const at = Array.isArray(list) ? list.findIndex(isSelection) : -1;
            if (at !== -1) return { statement: list[at], after: list.slice(0, at).reverse().find((/** @type {Statement} */ s) => now.some(n => JSON.stringify(n) === JSON.stringify(s))) };
        }
        if (!page.more || !page.changes.length) return undefined;
        before = page.changes[page.changes.length - 1].id;
    }
}

/**
 * Inserts `statement` after `after`, or first if `after` is missing.
 * @param {Statement[]} list
 * @param {{ statement: Statement, after: Statement | undefined }} back
 */
export function putBack(list, { statement, after }) {
    const at = after === undefined ? -1 : list.findIndex(s => JSON.stringify(s) === JSON.stringify(after));
    return [...list.slice(0, at + 1), statement, ...list.slice(at + 1)];
}

/**
 * Sets `world_info/last_opened` (unless already stated) from slot LAST_OPENED_SLOT, else from
 * `power_user.wi_last_editor_book` (`formerName`). `clear` is the record emptying the slot. Undefined if neither has
 * a book.
 * @param {any} lib
 * @param {bigint} user
 * @param {Statement[]} list
 * @param {unknown} [formerName]
 * @returns {Promise<{ list: Statement[], clear: object | null, key: string } | undefined>}
 */
export async function lastOpened(lib, user, list, formerName) {
    const [recorded] = (await readChoices(lib, [user])).get(user)?.get(LAST_OPENED_SLOT) ?? [];
    const key = recorded ?? (typeof formerName === 'string' && formerName !== '' ? bookKey(formerName) : undefined);
    if (key === undefined) return undefined;
    const stated = Object.hasOwn(singlesOf({ statements: list }), WORLD_INFO_LAST_OPENED.name);
    return { list: stated ? list : changed(list, { set: { [WORLD_INFO_LAST_OPENED.name]: key } }), clear: recorded === undefined ? null : chooseRecord(user, LAST_OPENED_SLOT, []), key };
}

/** @param {bigint[]} ids @param {() => object} stamp */
export const deletions = (ids, stamp) => ids.map(entity => ({ kind: 'histEntityDelete', entity, ...stamp() }));
