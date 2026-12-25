import { presentIds } from './present.js';
import { FIELD, NAME_HISTORY, TYPE, renamesOf } from './library-codes.js';
import { storedValues } from './entity-values.js';
import { greetingModelOf, writtenTimes } from './greeting-items.js';

const ONLY = { fields: [FIELD.name], lists: [NAME_HISTORY] };

/**
 * What chats need of the library.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @returns {import('./chat-engine.js').People}
 */
export function libraryPeople(lib) {
    /**
     * @param {import('./library-engine.js').StoredEntity | null} e
     * @returns {import('./chat-codec.js').Speaker | null}
     */
    const speakerOf = e => {
        if (!e || e.type !== TYPE.character) return null;
        const name = e.values.find(v => v.field === FIELD.name);
        const value = name === undefined ? '' : name.text !== undefined ? name.text : JSON.parse(/** @type {string} */ (name.json));
        const history = storedValues(e).lists.get(NAME_HISTORY);
        return { id: e.id, name: value, avatar: e.key, ...(history === undefined ? {} : { renames: renamesOf(history) }) };
    };
    return {
        async speakers(ids, { shown = false } = {}) {
            const found = await lib.entities(ids, ONLY);
            /** @type {Map<bigint, import('./chat-codec.js').Speaker>} */
            const out = new Map();
            found.forEach((e, i) => {
                const s = shown && e?.damaged ? null : speakerOf(e);
                if (s) out.set(ids[i], s);
            });
            const gone = ids.filter((_, i) => found[i] === null);
            if (gone.length) {
                /** @type {({ key: string, name: string | null } | null)[]} */
                const erased = await lib.store.chatQuery('erased', { ids: gone });
                erased.forEach((e, i) => {
                    if (e) out.set(gone[i], { id: gone[i], name: e.name ?? '', avatar: e.key });
                });
            }
            return out;
        },
        async greetingModel(card) {
            const [e] = await lib.entities([card]);
            if (!e || e.type !== TYPE.character) return null;
            const model = greetingModelOf(e);
            return { greetings: model.greetings.filter(g => g.text !== ''), defaultId: model.defaultId, defaultEpoch: model.defaultEpoch };
        },
        async greetingTimes(cards) {
            const found = await lib.entities(cards, { fields: [FIELD.greeting_written], lists: [] });
            return new Map(cards.map((card, i) => [card, writtenTimes(found[i]?.values.find(v => v.field === FIELD.greeting_written)?.json)]));
        },
        async greeters(tree) {
            const ids = (await presentIds(lib.store, { tree, at: null })).map(person => person.id);
            const found = ids.length ? await lib.entities(ids, { fields: [], lists: [] }) : [];
            return ids.filter((_, i) => found[i] && (found[i].damaged || !found[i].binned));
        },
        newId: () => lib.nextId++,
    };
}
