import { STATEMENT_PREFIX, TYPE } from '../library-codes.js';
import { contextWithStoryPrompts, storyStringToPrompts, unconvertedWarnings } from './story-string.js';

const PAGE = 500;
const STORY_STRING = 'template.context/story_string';
const USER_FIELD = `o:${STORY_STRING}`;
const LEVEL_FIELD = `${STATEMENT_PREFIX}settings`;

/**
 * @typedef {object} ConvertedStoryString
 * @property {string} where the context template's key, `user`, or `character <avatar>` / `group <id>`
 * @property {string} field the field the conversion changed
 * @property {bigint} change the conversion's change of that field
 * @property {number} time when it was made (ms)
 * @property {bigint | null} revertTo the change whose value it replaced, which a revert would go back to; null when
 *   history holds none
 * @property {string[] | null} warnings what converting that value again leaves out; null when it can't be read
 */

/**
 * @typedef {{ id: bigint, kind: string, time: number, user: bigint | null, session: bigint | null }} Change
 */

/**
 * Finds the conversions of stored story strings that no one made: changes with no user or session that removed a
 * story string from a context template, from the user's statements, or from a character's or group's statements.
 * Reads only.
 * @param {any} store a store, which may be open read-only
 * @returns {Promise<ConvertedStoryString[]>}
 */
export async function findStoryStringConversions(store) {
    /** @type {ConvertedStoryString[]} */
    const found = [];

    for await (const entity of entitiesOf(store, TYPE.template)) {
        if (!entity.key.startsWith('context:')) continue;
        const done = await conversionOf(store, entity.id, 'story_string', 'delete');
        if (!done) continue;
        const old = done.revertTo === null ? undefined : await valueAt(store, entity.id, 'story_string', done.revertTo);
        /** @type {Record<string, unknown>} */
        const context = Object.fromEntries(entity.values.filter(v => typeof v.field === 'string').map(v => [v.field, v.text ?? JSON.parse(v.json)]));
        const warnings = typeof old === 'string'
            ? unconvertedWarnings(entity.key, contextWithStoryPrompts({ ...context, story_string: old }).unconverted)
            : null;
        found.push({ where: entity.key, field: 'story_string', ...done, warnings });
    }

    for await (const entity of entitiesOf(store, TYPE.user)) {
        const done = await conversionOf(store, entity.id, USER_FIELD, 'delete');
        if (!done) continue;
        const old = done.revertTo === null ? undefined : await valueAt(store, entity.id, USER_FIELD, done.revertTo);
        found.push({ where: 'user', field: USER_FIELD, ...done, warnings: storyStringWarnings('user', old) });
    }

    for (const [type, kind] of /** @type {const} */ ([[TYPE.character, 'character'], [TYPE.group, 'group']])) {
        for await (const entity of entitiesOf(store, type)) {
            if (!entity.values.some(v => v.field === LEVEL_FIELD)) continue;
            const done = await conversionOf(store, entity.id, LEVEL_FIELD, 'edit');
            if (!done || done.revertTo === null) continue;
            const before = await valueAt(store, entity.id, LEVEL_FIELD, done.revertTo);
            const now = entity.values.find(v => v.field === LEVEL_FIELD)?.json;
            const was = /** @type {any} */ (before)?.overrides ?? {};
            const is = now === undefined ? {} : JSON.parse(now)?.overrides ?? {};
            if (!Object.hasOwn(was, STORY_STRING) || Object.hasOwn(is, STORY_STRING)) continue;
            const where = `${kind} ${entity.key}`;
            found.push({ where, field: LEVEL_FIELD, ...done, warnings: storyStringWarnings(where, was[STORY_STRING]) });
        }
    }
    return found;
}

/**
 * @param {string} where
 * @param {unknown} value
 * @returns {string[] | null}
 */
function storyStringWarnings(where, value) {
    if (typeof value !== 'string') return null;
    return unconvertedWarnings(where, storyStringToPrompts(value).unconverted);
}

/**
 * The field's latest change, when it is of `kind` and has no user or session, with the change before it.
 * @param {any} store
 * @param {bigint} entity
 * @param {string} field
 * @param {string} kind
 * @returns {Promise<{ change: bigint, time: number, revertTo: bigint | null } | null>}
 */
async function conversionOf(store, entity, field, kind) {
    const { changes } = /** @type {{ changes: Change[] }} */ (await store.worldQuery('history', { entity, field, limit: 2 }));
    const [last, before] = changes;
    if (!last || last.kind !== kind || last.user !== null || last.session !== null) return null;
    return { change: last.id, time: last.time, revertTo: before && (before.kind === 'set' || before.kind === 'edit') ? before.id : null };
}

/**
 * @param {any} store
 * @param {bigint} entity
 * @param {string} field
 * @param {bigint} change
 * @returns {Promise<unknown>} the field's value as that change left it; undefined when it left none
 */
async function valueAt(store, entity, field, change) {
    const value = await store.worldQuery('historyValue', { entity, field, id: change });
    if (value === null) return undefined;
    return value.json ? JSON.parse(value.value) : value.value;
}

/**
 * @param {any} store
 * @param {number} type
 * @returns {AsyncGenerator<{ id: bigint, key: string, values: { field: number | string, text?: string, json?: string }[] }>}
 */
async function* entitiesOf(store, type) {
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await store.libraryOfType(type, after, PAGE);
        if (entities.length === 0) return;
        const stored = await store.libraryEntities(entities.map((/** @type {{ id: bigint }} */ e) => e.id));
        for (const [i, entity] of stored.entries()) if (entity) yield { ...entity, key: entities[i].key };
        if (!more) return;
        after = entities[entities.length - 1].key;
    }
}
