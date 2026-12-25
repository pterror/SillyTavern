/**
 * What a reply was requested with: many replies in a row have the same, so each is stored once, under its hash, and
 * itemizations name it.
 */
import crypto from 'node:crypto';

import { TYPE } from './library-codes.js';

const VALUE = 'settings';
const PAGE = 500;

/** @typedef {{ store: any, newId: () => bigint }} Library */

/**
 * @param {Record<string, unknown>} entry
 * @returns {{ rest: Record<string, unknown>, key: string, json: string }} `rest` names the settings taken out of it, and
 *   leaves out upstream's position in the chat
 */
function apart(entry) {
    const { sampler_config, tokenizer, ...rest } = entry;
    delete rest.mesId;
    const json = JSON.stringify({ sampler_config, tokenizer });
    const key = crypto.createHash('sha256').update(json).digest('hex');
    return { rest: { ...rest, settings: key }, key, json };
}

/**
 * @param {Library} library
 * @param {Record<string, unknown>[]} entries
 * @returns {Promise<{ stored: Record<string, unknown>[], records: object[] }>} `records` store the settings that aren't yet
 */
export async function withSettingsApart({ store, newId }, entries) {
    const each = entries.map(apart);
    const wanted = new Map(each.map(({ key, json }) => [key, json]));
    const keys = [...wanted.keys()];
    const ids = keys.length ? await store.libraryIds(keys.map(key => [TYPE.promptSettings, key])) : [];
    const records = keys.flatMap((key, i) => {
        if (ids[i] !== null) return [];
        const entity = newId();
        return [
            { kind: 'entityCreate', entity, type: TYPE.promptSettings, key, added: Date.now() },
            { kind: 'jsonValue', entity, field: VALUE, json: wanted.get(key) },
        ];
    });
    return { stored: each.map(({ rest }) => rest), records };
}

/**
 * @param {any} store
 * @param {Record<string, any>} stored
 * @returns {Promise<Record<string, unknown>>}
 */
export async function withSettings(store, { settings, ...rest }) {
    const [id] = await store.libraryIds([[TYPE.promptSettings, settings]]);
    const [entity] = id === null ? [] : await store.libraryEntities([id]);
    const json = entity?.values.find((/** @type {{ field: unknown }} */ v) => v.field === VALUE)?.json;
    return { ...rest, ...(json === undefined ? {} : JSON.parse(json)) };
}

/** @param {any} store in which no itemization is left */
export async function deleteSettings(store) {
    for (;;) {
        const { entities, more } = await store.libraryOfType(TYPE.promptSettings, null, PAGE);
        if (entities.length) await store.commit(entities.map((/** @type {{ id: bigint }} */ { id }) => ({ kind: 'entityDelete', entity: id })));
        if (!more) return;
    }
}
