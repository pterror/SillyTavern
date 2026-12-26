import { isCharacterFilename } from '../../public/scripts/character-filename.js';
import { FILTER_ITEMS_LIMIT, MENTIONS_PER_PAGE } from '@st/worldbuilding/protocol';
import { FIELD, TYPE } from '../library-codes.js';
import { thumbnailsOf } from '../thumbnail-urls.js';
import { entryAsWorld, keysOfEntry } from '../world-info-engine.js';
import { entryEdited } from './entry-edited.js';
import { parseRegexFromString } from './key-matching.js';
import { storedImageUrl } from '@st/name-styles/name-style';
import { newWorldInfoEntryDefinition, newWorldInfoEntryTemplate } from '../../public/scripts/world-info-entry-defaults.js';

export const SENTENCE_SIDE_CHARACTERS = 200;
const SENTENCE_WINDOW = 4 * SENTENCE_SIDE_CHARACTERS;

const NOT_ENTRY_SETTINGS = new Set(['key', 'comment', 'content', 'characterFilterNames', 'characterFilterTags', 'characterFilterExclude']);

/** @type {Readonly<Record<string, unknown>>} */
export const ENTRY_SETTINGS_DEFAULTS = Object.freeze({
    ...Object.fromEntries(Object.entries(newWorldInfoEntryDefinition).filter(([field]) => !NOT_ENTRY_SETTINGS.has(field)).map(([field, { default: value }]) => [field, value])),
    characterFilter: { isExclude: false, names: [], tags: [] },
});

const isPlainObject = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * @param {unknown} one
 * @param {unknown} other
 * @returns {boolean}
 */
function sameValue(one, other) {
    if (Array.isArray(one) && Array.isArray(other)) return one.length === other.length && one.every((v, i) => sameValue(v, other[i]));
    if (isPlainObject(one) && isPlainObject(other)) {
        const [a, b] = [(one), /** @type {Record<string, unknown>} */ (other)];
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        return [...keys].every(k => sameValue(a[k], b[k]));
    }
    return Object.is(one, other);
}

/**
 * ENTRY_SETTINGS_DEFAULTS fields of `entry`, missing ones filled with upstream's default; `differs` if any isn't the
 * default.
 * @param {Record<string, unknown>} entry
 * @returns {{ settings: Record<string, unknown>, differs: boolean }}
 */
export function entrySettingsOf(entry) {
    /** @type {Record<string, unknown>} */
    const settings = {};
    let differs = false;
    for (const [field, fallback] of Object.entries(ENTRY_SETTINGS_DEFAULTS)) {
        const value = entry[field] === undefined ? structuredClone(fallback) : entry[field];
        settings[field] = value;
        if (!sameValue(value, fallback)) differs = true;
    }
    return { settings, differs };
}

/**
 * @param {string} text
 * @param {number} side
 */
const lastCharacters = (text, side) => {
    const characters = Array.from(text);
    if (characters.length <= side) return text;
    const cut = characters.slice(-side).join('');
    const word = cut.search(/\s/u);
    return word === -1 ? cut : cut.slice(word + 1);
};

/**
 * @param {string} text
 * @param {number} side
 */
const firstCharacters = (text, side) => {
    const characters = Array.from(text);
    if (characters.length <= side) return text;
    const cut = characters.slice(0, side).join('');
    const word = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'), cut.lastIndexOf('\t'));
    return word <= 0 ? cut : cut.slice(0, word);
};

/**
 * Splits the sentence containing `span` around it; each side is capped at SENTENCE_SIDE_CHARACTERS, cut at a word.
 * @param {string} text
 * @param {[number, number] | undefined} span
 * @returns {{ before: string, mention: string, after: string }}
 */
export function sentenceAround(text, span) {
    const [from, to] = span ?? [0, 0];
    const start = Math.max(0, from - SENTENCE_WINDOW);
    const end = Math.min(text.length, to + SENTENCE_WINDOW);
    const window = text.slice(start, end);
    const [at, until] = [from - start, to - start];
    let sentenceStart = 0;
    let sentenceEnd = window.length;
    for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(window)) {
        if (index <= at) sentenceStart = index;
        if (index + segment.length >= until && index + segment.length > at) {
            sentenceEnd = index + segment.length;
            break;
        }
    }
    return {
        before: lastCharacters(window.slice(sentenceStart, at).trimStart(), SENTENCE_SIDE_CHARACTERS),
        mention: window.slice(at, until),
        after: firstCharacters(window.slice(until, sentenceEnd).trimEnd(), SENTENCE_SIDE_CHARACTERS),
    };
}

/**
 * @param {Record<string, unknown>} entry
 * @returns {unknown}
 */
const namesOf = entry => (isPlainObject(entry.extensions) ? /** @type {Record<string, unknown>} */ (entry.extensions).names : undefined);

/**
 * @param {Record<string, unknown>} entry
 * @param {string[]} keys
 * @param {string} key
 * @param {'name' | 'trigger'} as
 */
function withKeyAs(entry, keys, key, as) {
    const stored = namesOf(entry);
    const names = Array.isArray(stored) ? stored.filter(name => typeof name === 'string') : [];
    if (as === 'trigger' && !names.includes(key)) return { ...entry, key: keys };
    const next = as === 'name' ? [...names.filter(name => name !== key), key] : names.filter(name => name !== key);
    const extensions = isPlainObject(entry.extensions) ? /** @type {Record<string, unknown>} */ (entry.extensions) : {};
    return { ...entry, key: keys, extensions: { ...extensions, names: next } };
}

const NO_SUCH_KEY = 'That entry has no such key.';
const NOT_A_NAME = 'A pattern can only be a trigger, not a name.';
const KEY_TAKEN = 'That entry already has that key.';

/** @param {string} key */
const isPattern = key => parseRegexFromString(key) !== null;

/**
 * Renames `key` in place; a key listed in `extensions.names` stays listed.
 * @param {Record<string, unknown>} entry
 * @param {string[]} keys
 * @param {string} key
 * @param {string} to
 * @returns {Record<string, unknown> | { rejected: string }}
 */
function renamedKey(entry, keys, key, to) {
    if (!keys.includes(key)) return { rejected: NO_SUCH_KEY };
    if (to === key) return entry;
    if (keys.includes(to)) return { rejected: KEY_TAKEN };
    const stored = namesOf(entry);
    const isName = Array.isArray(stored) && stored.includes(key);
    if (isName && isPattern(to)) return { rejected: NOT_A_NAME };
    const renamed = { ...entry, key: keys.map(k => (k === key ? to : k)) };
    if (!isName) return renamed;
    const extensions = /** @type {Record<string, unknown>} */ (entry.extensions);
    return { ...renamed, extensions: { ...extensions, names: /** @type {string[]} */ (stored).map(name => (name === key ? to : name)) } };
}

/**
 * @param {Record<string, unknown>} current
 * @param {import('@st/worldbuilding/server').EntryEdit} edit
 * @returns {Record<string, unknown> | { rejected: string }}
 */
export function editedEntry(current, edit) {
    const keys = keysOfEntry(current);
    switch (edit.change) {
        case 'text':
            return { ...current, content: edit.text };
        case 'title':
            return { ...current, comment: edit.title };
        case 'addKeys': {
            if (edit.as === 'name' && edit.keys.some(isPattern)) return { rejected: NOT_A_NAME };
            const added = [...new Set(edit.keys)];
            const all = [...keys, ...added.filter(key => !keys.includes(key))];
            return added.reduce((entry, key) => withKeyAs(entry, all, key, edit.as), current);
        }
        case 'renameKey':
            return renamedKey(current, keys, edit.key, edit.to);
        case 'setKeyAs':
            if (edit.as === 'name' && isPattern(edit.key)) return { rejected: NOT_A_NAME };
            return keys.includes(edit.key) ? withKeyAs(current, keys, edit.key, edit.as) : { rejected: NO_SUCH_KEY };
        case 'removeKey':
            return keys.includes(edit.key) ? { ...current, key: keys.filter(k => k !== edit.key) } : { rejected: NO_SUCH_KEY };
        case 'settings':
            return { ...current, ...edit.fields };
        case 'characterFilter':
            return { ...current, characterFilter: changedFilter(filterOf(current), edit.filter) };
    }
}

/**
 * @param {Record<string, unknown>} entry
 * @returns {{ isExclude: boolean, names: string[], tags: string[] }}
 */
function filterOf(entry) {
    const stored = isPlainObject(entry.characterFilter) ? /** @type {Record<string, unknown>} */ (entry.characterFilter) : {};
    const strings = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);
    return { isExclude: stored.isExclude === true, names: strings(stored.names), tags: strings(stored.tags) };
}

/**
 * @param {{ isExclude: boolean, names: string[], tags: string[] }} filter
 * @param {{ exclude: boolean } | { add: import('@st/worldbuilding/protocol').FilterItem } | { remove: import('@st/worldbuilding/protocol').FilterItem }} change
 */
function changedFilter(filter, change) {
    if ('exclude' in change) return { ...filter, isExclude: change.exclude };
    const item = 'add' in change ? change.add : change.remove;
    const [list, key] = 'character' in item ? /** @type {const} */ (['names', item.character]) : /** @type {const} */ (['tags', item.tag]);
    const without = filter[list].filter(k => k !== key);
    return { ...filter, [list]: 'add' in change ? [...without, key] : without };
}

/**
 * Upstream filters name a character by avatar file name without extension; the store keys by the full file name, and
 * cards are always PNG.
 * @param {string} key
 */
const avatarOfFilterKey = key => `${key}.png`;

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {Record<string, unknown>} entry
 * @returns {Promise<import('@st/worldbuilding/protocol').CharacterFilterView>}
 */
async function characterFilterView(lib, entry) {
    const filter = filterOf(entry);
    const names = filter.names.slice(0, FILTER_ITEMS_LIMIT);
    const tags = filter.tags.slice(0, Math.max(0, FILTER_ITEMS_LIMIT - names.length));
    const characters = await lib.entities(await lib.ids(TYPE.character, names.map(avatarOfFilterKey)));
    const tagNames = await tagNamesOf(lib, tags);
    return {
        exclude: filter.isExclude,
        characters: names.map((key, i) => ({ key, ...characterLabel(characters[i]) })),
        tags: tags.map(key => ({ key, named: tagNames.get(key) ?? null })),
        more: filter.names.length + filter.tags.length - names.length - tags.length,
    };
}

/**
 * A merged tag resolves to the name of the tag it was merged into.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string[]} keys
 * @returns {Promise<Map<string, import('@st/protocol/name-styles').Named>>}
 */
async function tagNamesOf(lib, keys) {
    if (keys.length === 0) return new Map();
    const statuses = await lib.tags.status(keys);
    const intoOf = new Map(statuses.flatMap((status, i) => (status?.state === 'deleted' && status.into !== undefined ? [[keys[i], status.into]] : [])));
    const live = [...statuses, ...await lib.tags.status([...new Set(intoOf.values())])]
        .flatMap(status => (status?.state === 'live' ? [status.id] : []));
    const byKey = new Map((await lib.tags.definitions([...new Set(live)])).flatMap(tag => {
        const named = tag && tagNamed(tag);
        return named ? [[String(tag.id), named]] : [];
    }));
    return new Map(keys.flatMap(key => {
        const name = byKey.get(intoOf.get(key) ?? key);
        return name === undefined ? [] : [[key, name]];
    }));
}

/**
 * @param {Record<string, unknown>} tag
 * @returns {import('@st/protocol/name-styles').Named | null}
 */
function tagNamed(tag) {
    if (typeof tag.id !== 'string' || typeof tag.name !== 'string' || typeof tag.thing !== 'string') return null;
    return { thing: tag.thing, text: tag.name, labelKind: 'name' };
}

/**
 * @param {import('../entity-values.js').StoredEntity | null} entity
 * @returns {{ named: import('@st/protocol/name-styles').Named | null, picture: string | null }}
 */
function characterLabel(entity) {
    if (!entity || entity.type !== TYPE.character) return { named: null, picture: null };
    const value = entity.values.find(v => v.field === FIELD.name);
    const name = value?.text ?? (value?.json === undefined ? '' : JSON.parse(value.json));
    const thumbnails = thumbnailsOf(entity, 'avatar');
    return { named: { thing: String(entity.id), text: typeof name === 'string' ? name : '', labelKind: 'name' }, picture: thumbnails.thumbnail_still ?? thumbnails.thumbnail };
}

/**
 * @typedef {object} EntryPortsWiring
 * @property {(user: import('@st/server-ui').User) => Promise<import('../library-engine.js').LibraryEngine>} libOf
 * @property {(context: import('@st/server-ui').ViewContext, book: bigint) => Promise<import('./references.js').References>} referencesOf
 *   uses the match settings resolved for the tab and book
 * @property {(user: import('@st/server-ui').User, texts: string[]) => Promise<{ counts: number[], key: string } | null>} countTokens
 */

/**
 * Picture URL per entry, in order; null when the entry has no picture or isn't in `book`.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint} book
 * @param {bigint[]} entries
 * @returns {Promise<(string | null)[]>}
 */
async function picturesOf(lib, book, entries) {
    if (entries.length === 0) return [];
    /** @type {(string | null)[]} */
    const pictureIds = await lib.store.worldQuery('worldbuildingPictures', { book, entities: entries });
    return pictureIds.map(id => (id === null ? null : storedImageUrl(id)));
}

/**
 * @param {EntryPortsWiring} wiring
 * @returns {Pick<import('@st/worldbuilding/server').Ports, 'readEntry' | 'readCardSettings' | 'findCharacters' | 'readKeyEntries' | 'readKeySuggestions' | 'editEntry' | 'undoEdit' | 'createEntry' | 'removeEntry' | 'restoreEntry' | 'putEntryInWorld' | 'undoPutIn' |'duplicateEntry' | 'applySortAsOrder' | 'placeInWorldOrder'>}
 */
export function worldbuildingEntryPorts({ libOf, referencesOf, countTokens }) {
    const actorOf = (/** @type {import('@st/worldbuilding/server').Who} */ who) => ({ user: who.user.handle, session: who.session });

    /**
     * Reads mention pages from `from` onward until `checks` entries have been checked in total.
     * @param {import('@st/server-ui').ViewContext} context
     * @param {bigint} book
     * @param {bigint} entry
     * @param {import('@st/worldbuilding/server').PagesRun} run
     * @param {number} checks
     * @returns {Promise<import('@st/worldbuilding/protocol').MentionedIn>}
     */
    const mentionsOf = async (context, book, entry, { from, pages }, checks) => {
        const references = await referencesOf(context, book);
        /** @type {{ cursor: string | null, found: { entry: bigint, text: string, span: [number, number] | undefined }[], next: string | null, lookedThrough: number, stoppedForBound: boolean }[]} */
        const referencePages = [];
        /** @type {string | null} */
        let cursor = from;
        let checksLeft = checks;
        while (referencePages.length < pages) {
            const page = await references.to(book, entry, { ...(cursor === null ? {} : { cursor }), limit: MENTIONS_PER_PAGE, withText: true, checksAtMost: checksLeft });
            if (!page) break;
            const found = page.references.map(reference => ({ entry: reference.entry, text: reference.text ?? '', span: reference.spans[0] }));
            referencePages.push({ cursor, found, next: page.next, lookedThrough: page.lookedThrough, stoppedForBound: page.stoppedForBound });
            checksLeft -= page.checked;
            if (page.next === null || page.stoppedForBound) break;
            cursor = page.next;
        }
        const sources = referencePages.flatMap(page => page.found.map(found => found.entry));
        const lib = await libOf(context.user);
        /** @type {(import('@st/worldbuilding/protocol').Named | null)[]} */
        const labels = sources.length === 0 ? [] : await lib.store.worldQuery('worldbuildingLabels', { book, entities: sources });
        const pictures = await picturesOf(lib, book, sources);
        let at = 0;
        return {
            pages: referencePages.map(({ cursor: pageCursor, found, next, lookedThrough, stoppedForBound }) => ({
                cursor: pageCursor,
                entries: found.flatMap(({ text, span }) => {
                    const picture = pictures[at];
                    const source = labels[at++];
                    return source ? [{ from: source, picture, sentence: sentenceAround(text, span) }] : [];
                }),
                next,
                lookedThrough,
                stoppedForBound,
            })),
        };
    };

    return {
        async readCardSettings(user, book, entries, tokens) {
            const lib = await libOf(user);
            const b = BigInt(book);
            const stored = await Promise.all(entries.map(entry => lib.books.entryIn(b, BigInt(entry), { shown: true })));
            const own = stored.flatMap(one => (one ? [one.entity.id] : []));
            const versions = new Map((await lib.books.lastChanges(own)).map((version, i) => [own[i], version]));
            const worlds = stored.map(one => (one ? entryAsWorld(one) : null));
            const counts = tokens ? (await countTokens(user, worlds.flatMap(world => (world ? [String(world.content ?? '')] : []))))?.counts ?? null : null;
            let counted = 0;
            return worlds.map((world, at) => {
                const entity = stored[at]?.entity;
                if (!world || !entity) return null;
                const { settings } = entrySettingsOf(world);
                const chance = settings.useProbability && Number(settings.probability) < 100 ? Number(settings.probability) : null;
                return {
                    version: String(versions.get(entity.id)),
                    status: settings.disable ? 'never' : settings.constant ? 'always' : settings.vectorized ? 'found' : 'keyword',
                    keysecondary: /** @type {string[]} */ (settings.keysecondary),
                    selectiveLogic: /** @type {import('@st/worldbuilding/protocol').EntrySettings['selectiveLogic']} */ (settings.selectiveLogic),
                    position: /** @type {import('@st/worldbuilding/protocol').EntrySettings['position']} */ (settings.position),
                    depth: Number(settings.depth),
                    order: Number(settings.order),
                    chance,
                    tokens: counts ? counts[counted++] ?? null : null,
                };
            });
        },
        async readEntry(context, book, entry, { mentions, mentionChecks, textLinkReads }) {
            const { user } = context;
            const lib = await libOf(user);
            const [b, e] = [BigInt(book), BigInt(entry)];
            const entryContent = await lib.store.worldQuery('worldbuildingEntry', { book: b, entry: e });
            if (entryContent === null) return null;
            if (entryContent.deleted) return entryContent;
            if (entryContent.damaged) return { deleted: false, damaged: true, label: entryContent.label };
            const { deleted, entryKey, label, title, keys, text, relations } = entryContent;
            const stored = await lib.books.entryIn(b, e);
            const asWorld = stored ? entryAsWorld(stored) : {};
            const { settings, differs } = entrySettingsOf(asWorld);
            const counted = await countTokens(user, [entryContent.text]);
            const found = (await (await referencesOf(context, b)).links(b, e, entryContent.text, { maxReads: textLinkReads })) ?? { links: [], complete: true };
            const linked = [...new Set(found.links.map(link => link.entry))];
            const linkedPictures = new Map((await picturesOf(lib, b, linked)).map((picture, i) => [linked[i], picture]));
            return {
                deleted, entryKey, label, title, keys, text, relations,
                ownId: String(entryContent.entry),
                version: String(entryContent.version),
                alsoIn: entryContent.alsoIn.map((/** @type {{ place: bigint, book: bigint, name: string }} */ other) => ({ book: String(other.book), name: other.name, entry: String(other.place) })),
                picture: entryContent.picture === null ? null : storedImageUrl(entryContent.picture),
                links: found.links.map(link => ({ ...link, entry: String(link.entry), picture: linkedPictures.get(link.entry) ?? null })),
                linksComplete: found.complete,
                settings: /** @type {import('@st/worldbuilding/protocol').EntrySettings} */ (settings),
                settingsDifferFromDefaults: differs,
                tokens: counted?.counts[0] ?? null,
                tokensKey: counted?.key ?? null,
                characterFilter: await characterFilterView(lib, asWorld),
                mentionedIn: await mentionsOf(context, b, e, mentions, mentionChecks),
            };
        },
        async findCharacters(user, { query, limit }) {
            const lib = await libOf(user);
            const found = await lib.query({ search: query, limit, includeTotal: false, sortField: 'search', tieSortField: 'name', tieSortOrder: 'asc' });
            const rows = found === 'invalid-cursor' ? [] : /** @type {{ id: string }[]} */ (found.rows ?? []);
            const characters = (await lib.entities(rows.map(row => BigInt(row.id)))).filter(entity => entity !== null && isCharacterFilename(entity.key));
            const tags = await lib.tags.query({ sort: 'alphabetical', pageSize: limit, search: query });
            const tagRows = tags === 'invalid-cursor' ? [] : tags.rows;
            return {
                characters: characters.map(entity => ({ key: String(entity?.key).slice(0, -'.png'.length), ...characterLabel(entity) })),
                tags: tagRows.flatMap(t => {
                    const named = tagNamed(t);
                    return named === null ? [] : [{ key: /** @type {string} */ (t.id), named }];
                }),
            };
        },
        async readKeySuggestions(user, { book, typed, limit }) {
            const lib = await libOf(user);
            return lib.store.worldQuery('worldbuildingKeySuggestions', { book: BigInt(book), typed, limit });
        },
        async readKeyEntries(user, { book, entry, key, limit }) {
            const lib = await libOf(user);
            return lib.store.worldQuery('worldbuildingKeyEntries', { book: BigInt(book), entry: BigInt(entry), key, limit });
        },
        async editEntry(who, book, entry, edit, version, scope) {
            const lib = await libOf(who.user);
            return entryEdited(book, entry, await lib.books.editEntryById(BigInt(book), BigInt(entry), current => editedEntry(current, edit), actorOf(who), version === null ? null : BigInt(version), scope));
        },
        async undoEdit(who, book, entry, undo) {
            const lib = await libOf(who.user);
            return entryEdited(book, entry, await lib.books.undoEdit(BigInt(book), BigInt(entry), undo, actorOf(who)));
        },
        async createEntry(who, book, { after, name, relation }, loopCheckLimit) {
            const lib = await libOf(who.user);
            const entry = { ...structuredClone(newWorldInfoEntryTemplate), ...(name === null ? {} : { key: [name], extensions: { names: [name] } }) };
            const made = await lib.books.createEntryIn(BigInt(book), {
                after: after === null ? null : BigInt(after),
                entry,
                relation: relation === null ? null : { kind: Number(relation.kind), target: BigInt(relation.target) },
            }, loopCheckLimit, actorOf(who));
            if (made === 'missing' || 'rejected' in made) return made;
            return { entry: String(made.entry), unreachableLoops: made.unreachableLoops };
        },
        async removeEntry(who, book, entry, how) {
            const lib = await libOf(who.user);
            const [b, e] = [BigInt(book), BigInt(entry)];
            if (await lib.books.nameOf(b) === null) return 'missing';
            /** @type {(import('@st/worldbuilding/protocol').Named | null)[]} */
            const [label] = await lib.store.worldQuery('worldbuildingLabels', { book: b, entities: [e] });
            if (!label) return 'no entry';
            const set = await lib.books.newDeleteSet();
            const done = await lib.books.removeEntry(b, e, how, actorOf(who), set);
            if (typeof done === 'string') return done;
            return { label, set: String(set), unreachableLoops: done.unreachableLoops };
        },
        async restoreEntry(who, book, entry) {
            const lib = await libOf(who.user);
            return lib.books.restoreIn(BigInt(book), BigInt(entry), actorOf(who));
        },
        async putEntryInWorld(who, book, entry, toBook, takeOut) {
            const lib = await libOf(who.user);
            if (await lib.books.nameOf(BigInt(toBook)) === null) return { rejected: 'That world no longer exists.' };
            const set = takeOut ? await lib.books.newDeleteSet() : null;
            const put = await lib.books.putIn(BigInt(book), BigInt(entry), BigInt(toBook), { takeOut, set }, actorOf(who));
            if (typeof put === 'string' || 'rejected' in put) return put;
            return { entry: String(put.entry), set: set === null ? null : String(set), unreachableLoops: put.unreachableLoops };
        },
        async undoPutIn(who, book, entry, from) {
            const lib = await libOf(who.user);
            return lib.books.undoPutIn(BigInt(book), BigInt(entry), from === null ? null : { book: BigInt(from.book), set: BigInt(from.set) }, actorOf(who));
        },
        async placeInWorldOrder(who, book, entry, after) {
            const lib = await libOf(who.user);
            return lib.books.placeInWorldOrder(BigInt(book), BigInt(entry), after === null ? null : BigInt(after), actorOf(who));
        },
        async applySortAsOrder(who, book, sort, numbering, scope) {
            const lib = await libOf(who.user);
            return lib.books.applySortAsOrder(BigInt(book), sort, numbering, actorOf(who), scope);
        },
        async duplicateEntry(who, book, entry, loopCheckLimit) {
            const lib = await libOf(who.user);
            const made = await lib.books.duplicateIn(BigInt(book), BigInt(entry), loopCheckLimit, actorOf(who));
            if (typeof made === 'string' || 'rejected' in made) return made;
            return { entry: String(made.entry), unreachableLoops: made.unreachableLoops };
        },
    };
}
