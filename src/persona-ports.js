import { countWithConnection } from './connection-counts.js';
import { makeCharacter, requestOf } from './endpoints/characters.js';
import { connectPersonas, importPersonas, personaRecordsOf } from './persona-import.js';
import { openSettingsDocument } from './settings-document.js';
import { settingsDocumentOf } from './settings-documents.js';
import { cardOfPersona, personaRecord, personasFromUpstream, placeOf } from './settings-model/personas.js';
import { idIn, settingsContextOf } from './settings-reads.js';
import { FIELD, LISTS } from './library-codes.js';
import { estimateTokenCount } from './tokenizer-resolve.js';
import { userStore } from './user-stores.js';

/** @typedef {import('@st/server-ui').User} User */

/**
 * @param {User} user
 * @returns {import('./users.js').UserDirectoryList}
 */
const directoriesOf = user => /** @type {any} */ (user.directories);

/** @param {User} user */
const storeOf = user => userStore(directoriesOf(user), user.handle);

const isObject = (/** @type {unknown} */ value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {import('./library-engine.js').LibraryEngine} lib */
async function personaIds(lib) {
    /** @type {bigint[]} */
    const ids = [];
    for (let cursor; ;) {
        const page = /** @type {any} */ (await lib.query({ within: { personas: true }, sortField: 'name', sortOrder: 'asc', includeTotal: false, cursor }));
        ids.push(...page.rows.map((/** @type {{ id: string }} */ row) => BigInt(row.id)));
        if (!page.cursor) return ids;
        cursor = page.cursor;
    }
}

/**
 * @param {Pick<import('@st/personas/server').Ports, 'inUse' | 'range' | 'sortOrder' | 'place'>} settings
 * @returns {import('@st/personas/server').Ports}
 */
export function personaPorts(settings) {
    return {
        ...settings,
        async nameOf(user, character) {
            const { lib } = await storeOf(user);
            const id = idIn(character);
            const [card] = id === null || await lib.character(id) === null ? [] : await lib.cards([id]);
            return /** @type {any} */ (card)?.data?.name ?? null;
        },
        async change({ user, session }, character, { name, title, description }) {
            const { lib } = await storeOf(user);
            const id = BigInt(character);
            if (await lib.character(id, { fields: [], lists: [] }) === null) return false;
            if (description !== undefined) {
                const written = await lib.editCardField(id, 'description', () => ({ value: description }), { user: user.handle, session });
                if (written === 'missing') return false;
            }
            if (name === undefined && title === undefined) return true;
            const [card] = await lib.cards([id]);
            if (!card) return false;
            const data = { ...card.data, ...(name === undefined ? {} : { name }), extensions: { ...card.data?.extensions, ...(title === undefined ? {} : { title }) } };
            const from = card.data?.name ?? card.name;
            const renamed = name === undefined || name === from ? {} : { renamed: { from, pastChats: false } };
            await lib.writeCard(id, JSON.stringify({ ...card, ...(name === undefined ? {} : { name }), data }), renamed);
            return true;
        },
        async make(user, name, picture) {
            try {
                return String(await makeCharacter(requestOf({ directories: directoriesOf(user), handle: user.handle }), {
                    card: cardOfPersona(personaRecord(name, {})),
                    lists: [LISTS.personas],
                    image: picture?.path ?? null,
                    imageName: picture?.name,
                }));
            } catch (error) {
                if (error instanceof Error && error.name === 'ImageReadError') return { refused: error.message };
                throw error;
            }
        },
        async tokens(user, tab, character) {
            const directories = directoriesOf(user);
            const { lib } = await storeOf(user);
            const id = BigInt(character);
            const entity = await lib.character(id, { fields: [FIELD.description], lists: [] });
            if (!entity) return null;
            const description = entity.values[0]?.text ?? '';
            const counted = await countWithConnection(directories, await settingsContextOf(directories, { tab }), [description]);
            return counted?.counts[0] ?? estimateTokenCount(description);
        },
        async list(user) {
            const { lib } = await storeOf(user);
            const ids = await personaIds(lib);
            const [records, rows] = await Promise.all([personaRecordsOf(lib, ids), lib.rows(ids)]);
            const items = new Map(rows.flatMap(row => (row ? [[row.id, /** @type {any} */ (row.item)]] : [])));
            return records.map(({ id, record, book }) => {
                const item = items.get(String(id));
                return /** @type {any} */ ({
                    ...record,
                    ...placeOf(record),
                    lorebook: book === null ? null : { id: String(book), name: record.lorebook },
                    character: String(id),
                    thumbnail: item?.thumbnail ?? null,
                    elsewhere: item?.lists?.includes('characters') ?? false,
                });
            });
        },
        async username(user) {
            await openSettingsDocument(directoriesOf(user), user.handle);
            const name = settingsDocumentOf(user.directories)?.model().statements.username;
            return typeof name === 'string' && name !== '' ? name : null;
        },
        async backup(user, played) {
            const { lib } = await storeOf(user);
            const personas = await personaRecordsOf(lib, await personaIds(lib));
            return {
                personas: Object.fromEntries(personas.map(({ avatar, record }) => [avatar, record.name])),
                persona_descriptions: Object.fromEntries(personas.map(({ avatar, record: { name: _name, ...described } }) => [avatar, { ...described, connections: [] }])),
                default_persona: personas.find(({ id }) => String(id) === played)?.avatar ?? null,
            };
        },
        async restore(user, backup) {
            const given = /** @type {any} */ (backup);
            if (!isObject(given) || !isObject(given.personas)) return null;
            const from = personasFromUpstream(given);
            const store = await storeOf(user);
            const { ids, made, warnings } = await importPersonas(store, directoriesOf(user), from.personas);
            const connecting = from.connected.filter(({ persona }) => made.includes(persona));
            const played = from.inUse === undefined ? undefined : ids.get(from.inUse);
            return {
                made: made.map(avatar => String(ids.get(avatar))),
                skipped: from.personas.filter(({ avatar }) => !made.includes(avatar)).map(({ record }) => record.name),
                warnings: [...from.warnings, ...warnings, ...await connectPersonas(store, connecting, ids)],
                played: played === undefined ? null : String(played),
            };
        },
    };
}
