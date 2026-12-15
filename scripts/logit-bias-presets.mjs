// The logit bias lists and the lorebook editor's last-opened world as a store kept them before 337ba42b0 and
// a353618c0, for convert-settings-statements.mjs and convert-logit-bias-and-last-opened.mjs. A list was a
// `TYPE.biasList` entity keyed by its name, its entries `TYPE.biasEntry` parts in list 0, and a level chose one by the
// setting `chat/bias_preset_selected`; each list is now a preset stating `chat/logit_bias` alone, switched on where it
// was chosen. The world last opened was the user's lorebook-choice record in slot 2; it is now the user's setting
// `world_info/last_opened`.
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

/** The setting a level chose a list by, under each name statements gave it. */
export const SELECTED = 'chat/bias_preset_selected';
const SELECTED_NAMES = new Set([SELECTED, 'oai_settings.bias_preset_selected', 'preset.openai/bias_preset_selected']);
/** Upstream's choice where nothing chose a list. */
export const DEFAULT_LIST = 'Default (none)';
/** The lorebook-choice slot that held the world last opened (`CHOICE.lastOpened` before a353618c0). */
const LAST_OPENED_SLOT = 2;
const DEFINED = 'model:defined';
/** Fields from here on are list items: `ITEM_FIELDS + item * 8 + list` (`itemField`). */
const ITEM_FIELDS = 1024;
const PAGE = 500;

/** @param {Statement} statement */
const nameOf = statement => {
    const set = /** @type {any} */ (statement.set);
    return set && typeof set === 'object' && set.key === 'name' && typeof set.equals === 'string' ? set.equals : undefined;
};

/** Whether a statement is about the choice of a list. @param {Statement} statement */
export const isSelection = statement => SELECTED_NAMES.has(nameOf(statement) ?? '');

/**
 * A deleted entity as history last had it: its fields but those deleted, and the items placed in each of its lists,
 * in order.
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
 * The store's logit bias lists: those it holds; where it holds none, those a save of the page's settings deleted
 * between 337ba42b0 and the app keeping them, read from history. Such a save deleted every list at once, by no
 * session: the newest such deletion is read. None is read where the lists were converted already: where a logit bias
 * preset is, or a session (the converter's) deleted a list.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 * @param {Map<string, Statement[]>} presets the store's presets' lists, by key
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
            // A part's id was its key after the list's (`keyedPart`), but where it had none.
            entries.push(Object.hasOwn(values, 'id') || partKey === undefined || partKey.startsWith(`${key}:#`) ? values : { id: partKey.slice(key.length + 1), ...values });
        }
        out.push({ name: key, entries, ids: [], recovered: true });
    }
    return out;
}

/**
 * Each list as a preset stating its entries as `chat/logit_bias`, as an import of upstream's lists makes it: keyed by
 * `preset:logit_bias:<name>`, named as the list or told apart by `BIAS_SUFFIX` from a preset with that name. A list
 * whose preset there is already (by its key) is that one. The keys are known first (`biasKeys`), for the lists
 * switching the presets on; the names last, told apart from every other preset made.
 * @param {BiasList[]} lists
 * @param {Map<string, string>} keys each list's preset's key, by its name
 * @param {{ presets: Map<string, Statement[]>, names: Map<string, string>, taken: Set<string> }} into
 *   the presets there are: their lists by key and keys by name, and the names taken; all three added to
 * @returns {any[]} the drafts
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
 * Each list's preset's key, by the list's name.
 * @param {BiasList[]} lists
 * @param {string} handle
 */
export const biasKeys = (lists, handle) => new Map(lists.map(({ name }) => [name, keyOf(handle, `preset:logit_bias:${name}`)]));

/**
 * The key of the logit bias preset a list's name names: the one made of the list, else the one with the name (or told
 * apart by `BIAS_SUFFIX`).
 * @param {Map<string, string>} made
 * @param {Map<string, Statement[]>} presets
 * @param {Map<string, string>} names
 * @returns {(name: string) => string | undefined}
 */
export function biasKeyOf(made, presets, names) {
    return name => made.get(name) ?? biasPresetNamed([...names].map(([named, key]) => ({ key, name: named, statements: presets.get(key) ?? [] })), name);
}

/**
 * A list with each choice of a list replaced, where it is, by the switch of that list's preset: left out where it
 * names none (`unknown`), and where the list switches that preset on before it. Returns the same array where nothing
 * changed.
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
 * Whether a list gives a logit bias: it states one, or switches on a preset that gives one.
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
 * The user's choice of a list that a save of the page's settings deleted since 337ba42b0, with the statement it came
 * after: from the newest of the user's lists in history stating one, where the user's list now neither states a
 * logit bias nor switches a logit bias preset on itself (a preset it switches on switching one on gives way to it).
 * @param {any} lib
 * @param {bigint} user
 * @param {string} field the user's list's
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
 * A list with a statement put back after the one it came after (first, where that one is gone).
 * @param {Statement[]} list
 * @param {{ statement: Statement, after: Statement | undefined }} back
 */
export function putBack(list, { statement, after }) {
    const at = after === undefined ? -1 : list.findIndex(s => JSON.stringify(s) === JSON.stringify(after));
    return [...list.slice(0, at + 1), statement, ...list.slice(at + 1)];
}

/**
 * The user's list with `world_info/last_opened` stated as the first world of the former record, else the world a
 * former-format store kept as `power_user.wi_last_editor_book` (`formerName`), unless the list states one; and the
 * record that clears the former one. None where neither names a world.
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
