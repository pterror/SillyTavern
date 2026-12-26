import fs from 'node:fs';

import { FOLDERS, SORTS } from '@st/tags/protocol';
import { isPublicByDefault } from './library-engine-tags.js';
import { settingsDocumentOf } from './settings-documents.js';
import { onUserStoreOpened, userStore } from './user-stores.js';

/** @typedef {import('@st/server-ui').User} User */
/** @typedef {import('@st/tags/protocol').Tag} Tag */
/** @typedef {import('./library-engine-tags.js').LibraryTags} LibraryTags */

const SORT_SETTING = 'tag_sort_mode';

/** @param {User} user */
const tagsOf = async user => (await userStore(/** @type {any} */ (user.directories), user.handle)).lib.tags;

/**
 * @param {Record<string, any>} definition see `tagDefinition`
 * @returns {Tag}
 */
export const tagOf = definition => ({
    id: definition.id,
    name: /** @type {any} */ (typeof definition.name === 'string' ? definition.name : definition.id),
    thing: definition.thing,
    folder: FOLDERS.find(folder => folder === definition.folder_type) ?? 'NONE',
    hidden: definition.is_hidden_on_character_card === true,
    personal: !isPublicByDefault(definition),
});

/**
 * @param {LibraryTags} tags
 * @param {string[]} ids
 * @returns {Promise<Tag[]>} those that are there, in that order
 */
export async function tagsById(tags, ids) {
    const live = (await tags.status(ids)).flatMap(status => (status?.state === 'live' ? [status.id] : []));
    return (await tags.definitions(live)).flatMap(definition => (definition === null ? [] : [tagOf(definition)]));
}

/**
 * The order tags are listed in, as resolved for the tab.
 * @param {import('@st/server-ui').ViewContext} context
 * @returns {Promise<import('@st/tags/protocol').Sort>}
 */
export async function tagSortOf({ user, session, device }) {
    const document = settingsDocumentOf(user.directories);
    const stated = document?.resolve(await document.placesOf({ session, device }), [SORT_SETTING])[SORT_SETTING]?.value;
    return SORTS.find(sort => sort === stated) ?? 'manual';
}

/** @type {Record<string, string>} */
const WHY = {
    exists: 'is there already',
    deleted: 'was deleted',
    missing: 'is gone',
    unreadable: 'can’t be read: its stored data is damaged',
    same: 'is the tag itself',
};

/**
 * @param {LibraryTags} tags
 * @param {{ id: string, reason: string }[]} rejected
 * @returns {Promise<string | null>}
 */
async function whyNot(tags, rejected) {
    if (rejected.length === 0) return null;
    const names = new Map((await tagsById(tags, rejected.map(({ id }) => id))).map(tag => [tag.id, tag.name]));
    return rejected.map(({ id, reason }) => {
        const name = names.has(id) ? `The tag “${names.get(id)}”` : 'That tag';
        if (reason === 'unordered') return `${name} is too far into the tags that have no place in your order yet.`;
        if (reason === 'no-room') return 'There was no room left in the order there.';
        return `${name} ${WHY[reason] ?? `was refused (${reason})`}.`;
    }).join(' ');
}

/** Moves that failed after they were accepted, by user. @type {Map<string, string[]>} */
const failedMoves = new Map();
const FAILED_MOVES_KEPT = 20;

/**
 * Keeps the moves that fail once they are taken up, for `failedMoves`.
 * @param {(user: User) => void} changed
 */
export function watchTagMoves(changed) {
    onUserStoreOpened(({ lib, root, handle }) => {
        const user = /** @type {User} */ (/** @type {any} */ ({ handle, directories: { root } }));
        // Another account may have had the name.
        failedMoves.delete(handle);
        lib.tags.on('tag-move-failed', (/** @type {import('./library-engine-tags.js').TagMoveFailed} */ { tagId, tagName, anchorId, anchorName, rejectedId, reason }) => {
            const why = reason === 'no-room' ? 'there was no room left in the order there'
                : `${rejectedId === tagId ? 'it' : 'that tag'} ${WHY[reason] ?? reason}`;
            const failed = [...failedMoves.get(handle) ?? [], `“${tagName ?? tagId}” wasn’t moved next to “${anchorName ?? anchorId}”: ${why}.`];
            failedMoves.set(handle, failed.slice(-FAILED_MOVES_KEPT));
            changed(user);
        });
    });
}

/**
 * @param {any} report see `LibraryTags.restore`
 * @returns {string[]}
 */
function restoreWarnings(report) {
    const list = (/** @type {unknown[]} */ ids) => ids.map(id => JSON.stringify(id)).join(', ');
    return [
        ...report.invalidTags.map((/** @type {string} */ json) => `Not a tag: ${json}.`),
        ...report.keptTags.map((/** @type {any} */ { name }) => `“${name}” was there already and stayed as it was.`),
        ...report.namesTaken.map((/** @type {any} */ { id, name }) => `The tag ${id} wasn’t renamed to “${name}”, which another tag is called. The rest of it was restored.`),
        ...report.unreadableTags.map((/** @type {any} */ { name }) => `“${name}” wasn’t restored: the stored tag can’t be read.`),
        ...report.invalidKeys.map((/** @type {any} */ { key, value }) => `The tags of ${key} aren’t a list: ${value}.`),
        ...report.missingKeys.map((/** @type {string} */ key) => `There is no character ${key || JSON.stringify(key)}.`),
        ...report.undefinedTagIds.map((/** @type {any} */ { key, tagIds }) => `${key} didn’t get these, as there are no such tags: ${list(tagIds)}.`),
        ...report.deletedTagIds.map((/** @type {any} */ { key, tagIds }) => `${key} didn’t get these, as those tags were deleted: ${list(tagIds)}.`),
        ...report.failedKeys.map((/** @type {any} */ { key, message }) => `${key} got no tags, as its stored data can’t be read: ${message}.`),
    ];
}

const isObject = (/** @type {unknown} */ value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * @param {LibraryTags} tags
 * @returns {Promise<{ tags: object[], tag_map: Record<string, string[]>, tag_uses: Record<string, Record<string, boolean>> }>} in upstream's format; `tag_uses` is ours
 */
async function backupOf(tags) {
    /** @type {object[]} */
    const definitions = [];
    for await (const batch of tags.backupDefinitions()) definitions.push(...batch);
    /** @type {Map<string, string[]>} */
    const map = new Map();
    /** @type {Map<string, Record<string, boolean>>} */
    const uses = new Map();
    for await (const batch of tags.backupAssignments()) {
        for (const { key, tagIds, uses: switched } of batch) {
            if (tagIds.length > 0) map.set(key, [...new Set([...map.get(key) ?? [], ...tagIds])]);
            if (switched) uses.set(key, { ...uses.get(key), ...switched });
        }
    }
    return { tags: definitions, tag_map: Object.fromEntries(map), tag_uses: Object.fromEntries(uses) };
}

/**
 * @param {Pick<import('@st/tags/server').Ports, 'nameStylesOf'> & { sortWritten: (user: User) => void }} o
 * @returns {import('@st/tags/server').Ports}
 */
export function tagPorts({ nameStylesOf, sortWritten }) {
    return {
        nameStylesOf,
        async page(user, { sort, contains, limit, cursor }) {
            const page = await (await tagsOf(user)).query({ sort, pageSize: limit, cursor, ...(contains === '' ? {} : { contains }) });
            if (page === 'invalid-cursor') return 'moved';
            return { tags: page.rows.map(tagOf), next: page.cursor };
        },
        async counted(user, tags) {
            const library = await tagsOf(user);
            const live = (await library.status(tags.map(tag => tag.id))).map(status => (status?.state === 'live' ? status.id : null));
            const there = tags.flatMap((tag, i) => (live[i] === null ? [] : [{ tag, id: /** @type {bigint} */ (live[i]) }]));
            const { counts, approximate } = await library.counts(there.map(({ id }) => id), there.map(({ tag }) => tag.id));
            const some = new Set(approximate);
            return tags.map(tag => ({ ...tag, count: counts[tag.id] ?? 0, approximate: some.has(tag.id) }));
        },
        byIds: async (user, ids) => tagsById(await tagsOf(user), ids),
        async named(user, name) {
            const [found] = await (await tagsOf(user)).findByNames([name]);
            return found?.tag ? tagOf(found.tag) : null;
        },
        async on(user, character) {
            const tags = await tagsOf(user);
            const states = await tags.tagStates([BigInt(character)]);
            const state = states[character];
            if (state === undefined) return null;
            return (await tagsById(tags, state.order)).map(tag => ({
                tag,
                use: { public: state.uses[tag.id] ?? !tag.personal, switched: Object.hasOwn(state.uses, tag.id) },
            }));
        },
        async create(user, name, free) {
            const made = await (await tagsOf(user)).create({
                id: crypto.randomUUID(),
                name,
                folder_type: 'NONE',
                filter_state: 'UNDEFINED',
                is_hidden_on_character_card: false,
                create_date: Date.now(),
            }, { freeName: free });
            if (!made?.tag) throw new Error(`tag not made: ${JSON.stringify(made)}`);
            return tagOf(made.tag);
        },
        async edit(user, id, { name, folder, hidden, personal }) {
            const tags = await tagsOf(user);
            const { rejected } = await tags.edit(id, {
                ...(name === undefined ? {} : { name }),
                ...(folder === undefined ? {} : { folder_type: folder }),
                ...(hidden === undefined ? {} : { is_hidden_on_character_card: hidden }),
                ...(personal === undefined ? {} : { personal }),
            });
            return whyNot(tags, rejected);
        },
        async move(user, id, anchor, side, sort) {
            const tags = await tagsOf(user);
            const placement = side === 'before' ? { before: anchor } : { after: anchor };
            if (sort === 'manual') return whyNot(tags, (await tags.moveDefinition(id, placement)).rejected);
            const { rejected, queued } = await tags.reorderDefinitions(id, placement, sort);
            if (queued) void tags.startPass();
            return whyNot(tags, rejected);
        },
        async assign(user, character, id) {
            const { result, reason } = await (await tagsOf(user)).assign(BigInt(character), id);
            if (result === 'not_found') return 'That character is gone.';
            return reason === 'deleted' ? 'That tag was deleted.' : null;
        },
        async unassign(user, character, id) {
            await (await tagsOf(user)).unassign(BigInt(character), id);
            return null;
        },
        async use(user, character, id, isPublic) {
            const set = await (await tagsOf(user)).setUse(BigInt(character), id, isPublic);
            return set === 'ok' ? null : 'That character no longer has this tag.';
        },
        async delete(user, id, mergeInto) {
            const tags = await tagsOf(user);
            const { rejected, target } = await tags.delete(id, mergeInto);
            const why = await whyNot(tags, rejected);
            return why === null ? { into: target ? tagOf(target).name : null } : { rejected: why };
        },
        unused: async user => (await tagsOf(user)).countUnused(),
        prune: async (user, limit) => (await (await tagsOf(user)).prune(limit)).length,
        backup: async user => JSON.stringify(await backupOf(await tagsOf(user))),
        async restore(user, file, overwrite) {
            /** @type {any} */
            let backup;
            try {
                backup = JSON.parse(await fs.promises.readFile(file.path, 'utf8'));
            } catch {
                return null;
            }
            if (!isObject(backup) || !Array.isArray(backup.tags) || !isObject(backup.tag_map)) return null;
            const tagUses = isObject(backup.tag_uses) ? backup.tag_uses : undefined;
            return restoreWarnings(await (await tagsOf(user)).restore({ tags: backup.tags, tagMap: backup.tag_map, overwrite, tagUses }));
        },
        failedMoves: user => failedMoves.get(user.handle) ?? [],
        dismissFailed: user => void failedMoves.delete(user.handle),
        sort: {
            read: tagSortOf,
            async write(user, sort) {
                const document = settingsDocumentOf(user.directories);
                if (!document) throw new Error(`settings not open for ${user.handle}`);
                await document.state([], SORT_SETTING, sort, { level: 'user', session: null, device: undefined, character: null, point: null, actor: { user: user.handle, session: null } });
                sortWritten(user);
            },
        },
    };
}

