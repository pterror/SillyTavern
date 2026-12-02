import { isDeepStrictEqual } from 'node:util';

import { TYPE } from '../library-codes.js';
import { only } from './entity-draft.js';
import { readDraft, writeDrafts } from './model-store.js';
import { overridesWithStoryPrompts } from './story-string.js';
import { LEVEL_FIELD, STORY_STRING, changesOf, findStoryStringConversions, valueAt } from './story-string-audit.js';
import { templateFromUpstream } from './templates.js';
import { readUserModel, writeUserModel } from './user-store.js';

/**
 * @typedef {object} RestoredStoryString
 * @property {string} name the context template's name
 * @property {bigint} change the change its story string is taken from
 * @property {string[]} warnings what converting it leaves out
 */

/**
 * Takes context templates' story strings back from history, as the given change of each one's `story_string` left it,
 * and converts each into the template's list in place of the list it holds. Refuses, writing nothing, unless every
 * change is a change of that template's `story_string` that left a story string.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {{ name: string, change: bigint }[]} targets
 * @param {{ write: boolean }} options
 * @returns {Promise<RestoredStoryString[]>}
 */
export async function restoreStoryStrings(lib, targets, { write }) {
    /** @type {RestoredStoryString[]} */
    const restored = [];
    /** @type {import('./entity-draft.js').EntityDraft[]} */
    const drafts = [];
    for (const { name, change } of targets) {
        const key = `context:${name}`;
        const [id] = await lib.ids(TYPE.template, [key]);
        const template = id === null ? null : await readDraft(lib, TYPE.template, key);
        if (id === null || !template) throw new Error(`there is no context template ${JSON.stringify(name)}`);
        /** @type {{ json: boolean, value: string } | null} */
        let value;
        try {
            value = await lib.store.worldQuery('historyValue', { entity: id, field: 'story_string', id: change });
        } catch {
            throw new Error(`change ${change} isn't a change of the story string of ${JSON.stringify(name)}`);
        }
        if (!value || value.json) throw new Error(`change ${change} left no story string in ${JSON.stringify(name)}`);
        /** @type {string[]} */
        const warnings = [];
        drafts.push(templateFromUpstream('context', name, { ...template.values, story_string: value.value }, warnings));
        restored.push({ name, change, warnings });
    }
    if (write) await writeDrafts(lib, drafts);
    return restored;
}

const LISTS = Object.freeze(['prompts', 'prompt_order']);
const STATED_LISTS = Object.freeze(LISTS.map(field => `template.context/${field}`));

/** @typedef {{ prompts?: unknown, prompt_order?: unknown }} StoryList */

/**
 * @param {Record<string, unknown>} values
 * @param {readonly string[]} fields the fields holding `prompts` and `prompt_order`
 * @returns {StoryList}
 */
function listIn(values, fields) {
    return Object.fromEntries(LISTS.flatMap((list, i) => (Object.hasOwn(values, fields[i]) ? [[list, values[fields[i]]]] : [])));
}

/**
 * @typedef {object} RestoredConversion
 * @property {import('./story-string-audit.js').ConvertedStoryString} conversion
 * @property {'convert' | 'current' | 'edited' | 'lost'} state `convert`: its list is converted again from the story
 *   string the conversion removed (written with `write`); `current`: its list already is what that gives; `edited`: a
 *   user or session changed it after the conversion, and it is left as it is; `lost`: history holds no story string
 *   from before the conversion, and it is left as it is
 * @property {StoryList} now the list it holds
 * @property {StoryList | null} next the list converting again gives; null when `lost`
 * @property {{ field: string | number, change: bigint }[]} edits the changes a user or session made after the conversion
 *   (of any of a template's fields; of the stated list at the user's or a level)
 * @property {string[]} warnings what converting again leaves out
 */

/**
 * Takes every story string the store's conversions found by `findStoryStringConversions` removed back from history and
 * converts it again, in place of the list the conversion left; leaves as they are those a user or session changed
 * since. Running it again changes nothing.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle the user whose store it is
 * @param {{ write: boolean }} options
 * @returns {Promise<RestoredConversion[]>}
 */
export async function restoreConversions(lib, handle, { write }) {
    /** @type {RestoredConversion[]} */
    const results = [];
    /** @type {import('./entity-draft.js').EntityDraft[]} */
    const templates = [];
    /** @type {any} */
    let model = null;
    /** @type {any} */
    let nextModel = null;
    for (const conversion of await findStoryStringConversions(lib.store)) {
        const { kind, key, entity, field, change, revertTo } = conversion;
        const recovered = revertTo === null ? undefined : await valueAt(lib.store, entity, field, revertTo);
        const story = kind === 'character' || kind === 'group' ? /** @type {any} */ (recovered)?.overrides?.[STORY_STRING] : recovered;
        /** @type {string[]} */
        const warnings = [];
        if (kind === 'template') {
            const template = /** @type {import('./entity-draft.js').EntityDraft} */ (await readDraft(lib, TYPE.template, key));
            const now = listIn(template.values, LISTS);
            if (typeof story !== 'string') {
                results.push({ conversion, state: 'lost', now, next: null, edits: [], warnings });
                continue;
            }
            const converted = templateFromUpstream('context', key.slice('context:'.length), { ...template.values, story_string: story }, warnings);
            const [stored] = await lib.store.libraryEntities([entity]);
            const fields = /** @type {{ field: string | number }[]} */ (stored.values).map(v => v.field);
            const edits = await editsAfter(lib.store, entity, fields, change);
            const next = listIn(converted.values, LISTS);
            const state = stateOf(now, next, edits);
            if (state === 'convert') templates.push(converted);
            results.push({ conversion, state, now, next, edits, warnings });
            continue;
        }
        model ??= await readUserModel(lib, handle);
        if (!model) throw new Error(`${handle} has no settings in this store`);
        const level = `${kind}:${key}`;
        const overrides = kind === 'user' ? model.user.overrides : model.statements.levels?.[level]?.overrides ?? {};
        const now = listIn(overrides, STATED_LISTS);
        if (typeof story !== 'string') {
            results.push({ conversion, state: 'lost', now, next: null, edits: [], warnings });
            continue;
        }
        const stated = only(/** @type {Record<string, unknown>} */ (overridesWithStoryPrompts({ [STORY_STRING]: story }, conversion.where, warnings)), STATED_LISTS);
        const edits = kind === 'user'
            ? await editsAfter(lib.store, entity, STATED_LISTS.map(name => `o:${name}`), change)
            : await editsAfter(lib.store, entity, [LEVEL_FIELD], change, value => listIn(/** @type {any} */ (value)?.overrides ?? {}, STATED_LISTS));
        const next = listIn(stated, STATED_LISTS);
        const state = stateOf(now, next, edits);
        if (state === 'convert') {
            nextModel ??= structuredClone(model);
            if (kind === 'user') Object.assign(nextModel.user.overrides, stated);
            else nextModel.statements.levels[level] = { ...nextModel.statements.levels[level], overrides: { ...overrides, ...stated } };
        }
        results.push({ conversion, state, now, next, edits, warnings });
    }
    if (write && templates.length) await writeDrafts(lib, templates);
    if (write && nextModel) await writeUserModel(lib, handle, nextModel, { previous: model });
    return results;
}

/**
 * @param {StoryList} now
 * @param {StoryList} next
 * @param {unknown[]} edits
 * @returns {'convert' | 'current' | 'edited'}
 */
function stateOf(now, next, edits) {
    if (isDeepStrictEqual(now, next)) return 'current';
    return edits.length ? 'edited' : 'convert';
}

/**
 * The changes of the fields, after `since`, that a user or session made; with `part`, only those that changed it.
 * @param {any} store
 * @param {bigint} entity
 * @param {(string | number)[]} fields
 * @param {bigint} since
 * @param {(value: unknown) => unknown} [part]
 * @returns {Promise<{ field: string | number, change: bigint }[]>}
 */
async function editsAfter(store, entity, fields, since, part) {
    /** @type {{ field: string | number, change: bigint }[]} */
    const edits = [];
    for (const field of fields) {
        /** @type {{ id: bigint, user: bigint | null, session: bigint | null }[]} */
        const later = [];
        /** @type {bigint | null} */
        let earlier = null;
        for await (const change of changesOf(store, entity, field)) {
            if (change.id <= since) {
                earlier = change.id;
                break;
            }
            later.push(change);
        }
        for (const [i, change] of later.entries()) {
            if (change.user === null && change.session === null) continue;
            if (part) {
                const before = i + 1 < later.length ? later[i + 1].id : earlier;
                const was = before === null ? undefined : await valueAt(store, entity, field, before);
                if (isDeepStrictEqual(part(await valueAt(store, entity, field, change.id)), part(was))) continue;
            }
            edits.push({ field, change: change.id });
        }
    }
    return edits.sort((a, b) => (a.change < b.change ? -1 : 1));
}
