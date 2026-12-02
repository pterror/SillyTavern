import { STATEMENT_PREFIX, TYPE } from '../library-codes.js';
import { contextWithStoryPrompts, storyStringToPrompts, unconvertedWarnings } from './story-string.js';

const PAGE = 500;
export const STORY_STRING = 'template.context/story_string';
export const USER_FIELD = `o:${STORY_STRING}`;
export const LEVEL_FIELD = `${STATEMENT_PREFIX}settings`;

/**
 * @typedef {object} ConvertedStoryString
 * @property {string} where the context template's key, `user`, or `character <avatar>` / `group <id>`
 * @property {'template' | 'user' | 'character' | 'group'} kind what holds the field
 * @property {string} key that entity's key
 * @property {bigint} entity that entity's id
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
        found.push({ where: entity.key, kind: 'template', key: entity.key, entity: entity.id, field: 'story_string', ...done, warnings });
    }

    for await (const entity of entitiesOf(store, TYPE.user)) {
        const done = await conversionOf(store, entity.id, USER_FIELD, 'delete');
        if (!done) continue;
        const old = done.revertTo === null ? undefined : await valueAt(store, entity.id, USER_FIELD, done.revertTo);
        found.push({ where: 'user', kind: 'user', key: entity.key, entity: entity.id, field: USER_FIELD, ...done, warnings: storyStringWarnings('user', old) });
    }

    for (const [type, kind] of /** @type {const} */ ([[TYPE.character, 'character'], [TYPE.group, 'group']])) {
        for await (const entity of entitiesOf(store, type)) {
            const now = entity.values.find(v => v.field === LEVEL_FIELD)?.json;
            if (now === undefined || Object.hasOwn(JSON.parse(now)?.overrides ?? {}, STORY_STRING)) continue;
            const done = await levelConversionOf(store, entity.id);
            if (!done) continue;
            const was = /** @type {any} */ (await valueAt(store, entity.id, LEVEL_FIELD, done.revertTo)).overrides;
            const where = `${kind} ${entity.key}`;
            found.push({ where, kind, key: entity.key, entity: entity.id, field: LEVEL_FIELD, ...done, warnings: storyStringWarnings(where, was[STORY_STRING]) });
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
 * A level's latest change with no user or session that removed the story string it stated, with the change before it.
 * @param {any} store
 * @param {bigint} entity
 * @returns {Promise<{ change: bigint, time: number, revertTo: bigint } | null>}
 */
async function levelConversionOf(store, entity) {
    const states = (/** @type {unknown} */ value) => Object.hasOwn(/** @type {any} */ (value)?.overrides ?? {}, STORY_STRING);
    /** @type {{ change: Change, kept: boolean, states: boolean } | null} */
    let later = null;
    for await (const change of changesOf(store, entity, LEVEL_FIELD)) {
        const kept = change.kind === 'set' || change.kind === 'edit';
        const stated = kept && states(await valueAt(store, entity, LEVEL_FIELD, change.id));
        if (stated && later && later.kept && !later.states && later.change.user === null && later.change.session === null) {
            return { change: later.change.id, time: later.change.time, revertTo: change.id };
        }
        later = { change, kept, states: stated };
    }
    return null;
}

/**
 * @param {any} store
 * @param {bigint} entity
 * @param {string | number} field
 * @returns {AsyncGenerator<Change>} the field's changes, latest first
 */
export async function* changesOf(store, entity, field) {
    /** @type {bigint | undefined} */
    let before;
    for (;;) {
        const { changes, more } = /** @type {{ changes: Change[], more: boolean }} */ (await store.worldQuery('history', { entity, field, before, limit: PAGE }));
        yield* changes;
        if (!more || changes.length === 0) return;
        before = changes[changes.length - 1].id;
    }
}

/**
 * @param {any} store
 * @param {bigint} entity
 * @param {string | number} field
 * @param {bigint} change
 * @returns {Promise<unknown>} the field's value as that change left it; undefined when it left none
 */
export async function valueAt(store, entity, field, change) {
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
