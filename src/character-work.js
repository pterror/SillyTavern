import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { importChubRelatedLorebooks } from './card-import-extras.js';
import { SOURCE_KEYS, cardSource } from './card-source.js';
import { createJobs } from './character-jobs.js';
import { damageMessage } from './damaged.js';
import { downloadContent } from './endpoints/content-manager.js';
import { duplicateOneCharacter, importCard, pictureCharacter, readCardContent, renameCharacter, requestOf } from './endpoints/characters.js';
import { importWorldInfoFromRaw } from './endpoints/worldinfo.js';
import { listsOf } from './library-engine.js';
import { LISTS as LIST_NAMES } from '@st/characters/protocol';
import { FIELD, HASH, LISTS, LISTS_FIELD } from './library-codes.js';
import { resolveSettingsFor, settingsContextOf } from './settings-reads.js';
import { cropOf, hashHex, normalizeCrop } from './thumbnail-urls.js';
import { ALWAYS_ALLOW_CUSTOM_CSS } from './settings-model/settings.js';
import { userStore } from './user-stores.js';

/** @typedef {import('@st/server-ui').User} User */
/** @typedef {import('@st/server-ui').ViewContext} ViewContext */
/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */

/** @param {User} user */
const directoriesOf = user => /** @type {import('./users.js').UserDirectoryList} */ (/** @type {any} */ (user.directories));
/** @param {User} user */
const libOf = async user => (await userStore(directoriesOf(user), user.handle)).lib;
/** @param {User} user */
const asked = user => requestOf({ directories: directoriesOf(user), handle: user.handle });

const messageOf = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));

/**
 * @param {LibraryEngine} lib
 * @param {bigint} character
 */
async function nameOf(lib, character) {
    const [row] = await lib.rows([character]);
    return String(/** @type {any} */ (row?.item)?.name ?? '');
}

/**
 * @param {User} user
 * @param {bigint} character
 * @returns {Promise<string>}
 */
async function descriptionOf(user, character) {
    const { data, description } = JSON.parse(await readCardContent(directoriesOf(user), character) ?? '{}');
    return String(data?.description ?? description ?? '');
}

const ROLES = /{{(char|user)}}/gi;
const hasRoles = (/** @type {string} */ description) => description.search(ROLES) !== -1;
const swappedRoles = (/** @type {string} */ description) => description.replace(ROLES, (_, role) => (role.toLowerCase() === 'char' ? '{{user}}' : '{{char}}'));

/**
 * @param {{ user: User, lib: LibraryEngine, character: bigint, swap: boolean }} o one that isn't there. `swap`: puts a
 *   copy there, with {{char}} and {{user}} swapped in its description, if it names them
 * @returns {Promise<string | null>} why not
 */
async function putInPersonas({ user, lib, character, swap }) {
    const entity = await lib.character(character, { fields: [LISTS_FIELD], lists: [] });
    if (!entity) return 'It is gone.';
    const description = swap ? await descriptionOf(user, character) : '';
    if (!hasRoles(description)) {
        await lib.setLists(character, [...listsOf(entity), LISTS.personas]);
        return null;
    }
    const copied = await duplicateOneCharacter(asked(user), character);
    if (!copied.ok) return copied.error;
    const swapped = swappedRoles(description);
    await lib.editCardField(copied.character, 'description', () => ({ value: swapped }), { user: user.handle, session: null });
    await lib.setLists(copied.character, [LISTS.personas]);
    return null;
}

/**
 * What is done to each character of a bulk edit; null once it is, else why not.
 * @type {Record<import('@st/character-browser/protocol').BulkAction, (o: { user: User, lib: LibraryEngine, character: bigint, tags: string[], swap: boolean, job: import('@st/characters/protocol').Job }) => Promise<string | null>>}
 */
const EDITS = {
    async favorite({ lib, character }) {
        const [entity] = await lib.entities([character], { fields: [], lists: [] });
        return entity && await lib.setFav(character, !entity.fav) !== null ? null : 'It is gone.';
    },
    async duplicate({ user, character }) {
        const copied = await duplicateOneCharacter(asked(user), character);
        return copied.ok ? null : copied.error;
    },
    async persona({ user, lib, character, swap, job }) {
        const entity = await lib.character(character, { fields: [LISTS_FIELD], lists: [] });
        if (entity && listsOf(entity).includes(LISTS.personas)) {
            job.already++;
            return null;
        }
        return putInPersonas({ user, lib, character, swap });
    },
    async tagAdd({ lib, character, tags }) {
        for (const tag of tags) {
            if ((await lib.tags.assign(character, tag)).result !== 'ok') return 'It or the tag is gone.';
        }
        return null;
    },
    async tagRemove({ lib, character, tags }) {
        for (const tag of tags) await lib.tags.unassign(character, tag);
        return null;
    },
    async tagReset({ lib, character }) {
        for (const tag of (await lib.tags.tagIdsFor([character]))[String(character)] ?? []) await lib.tags.unassign(character, tag);
        return null;
    },
};

/**
 * @param {{ jobsChanged: (user: User) => void, userNameOf: (context: ViewContext) => Promise<string> }} o
 *   `userNameOf`: whom the user plays in the tab
 */
export function characterWork({ jobsChanged, userNameOf }) {
    const jobs = createJobs(jobsChanged);

    /**
     * Gets the lorebooks the card links to, in a job.
     * @param {ViewContext} context
     * @param {bigint} character
     * @param {any} card
     */
    const getLinkedLorebooks = (context, character, card) => {
        if (!card?.data?.extensions?.chub?.related_lorebooks?.length) return;
        const directories = directoriesOf(context.user);
        jobs.start(context.user, 'lorebooks', [character], {
            async one(id, job) {
                job.lorebooks = (await importChubRelatedLorebooks(directories, await settingsContextOf(directories, { tab: context }), id, card)).length;
                return null;
            },
            kept: job => job.lorebooks > 0,
        });
    };

    /**
     * @param {ViewContext} context
     * @param {{ path: string, name: string }} file
     * @param {{ over?: string, tags: string[], sourceUrl?: string }} to
     * @returns {Promise<import('@st/characters/protocol').Imported | 'gone' | { refused: string }>}
     */
    const importInto = async (context, file, { over, tags, sourceUrl }) => {
        const { user, session } = context;
        const request = requestOf({ directories: directoriesOf(user), handle: user.handle, session, userName: await userNameOf(context) });
        let done;
        try {
            done = await importCard(request, { ...file, over: over === undefined ? null : BigInt(over), sourceUrl });
        } catch (error) {
            console.error('[characters]', error);
            return { refused: messageOf(error) };
        }
        if (done === 'gone') return 'gone';
        if ('duplicateOf' in done) return { character: String(done.duplicateOf), duplicate: true };
        const lib = await libOf(user);
        for (const tag of tags) await lib.tags.assign(done.character, tag);
        getLinkedLorebooks(context, done.character, done.card);
        return {
            character: String(done.character),
            name: done.card?.name ?? '',
            tagged: done.tagDefinitions.length > 0,
            droppedGreetings: done.dropped.length,
            duplicate: false,
        };
    };

    /**
     * @param {ViewContext} context
     * @param {string} source
     * @param {{ over?: string, tags: string[] }} to
     * @param {import('@st/characters/protocol').Job} job
     * @returns {Promise<string | null>} why not
     */
    const download = async (context, source, to, job) => {
        const { type, name, content } = await downloadContent(source);
        if (type === 'lorebook') {
            await importWorldInfoFromRaw(directoriesOf(context.user), name, content.toString('utf8'));
            job.lorebooks++;
            return null;
        }
        const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'character-download-'));
        try {
            const file = path.join(folder, 'card');
            await fs.promises.writeFile(file, content);
            const done = await importInto(context, { path: file, name }, { ...to, sourceUrl: source });
            if (done === 'gone') return 'The character to replace is gone.';
            if ('refused' in done) return done.refused;
            if (done.duplicate) {
                job.already++;
                return null;
            }
            const { character, name: characterName, tagged } = done;
            job.imported++;
            job.replaced = to.over !== undefined;
            job.droppedGreetings += done.droppedGreetings;
            job.last = { character, name: characterName, tagged };
            return null;
        } finally {
            await fs.promises.rm(folder, { recursive: true, force: true });
        }
    };

    /**
     * Runs `link` once each of `books` is known to be a lorebook.
     * @param {User} user
     * @param {string[]} books
     * @param {(lib: LibraryEngine, books: bigint[]) => Promise<boolean>} link
     */
    const linking = async (user, books, link) => {
        const lib = await libOf(user);
        const ids = books.map(BigInt);
        const names = await lib.bookNames(ids);
        if (ids.some(id => names.get(id) === null)) return { refused: 'That world is gone.' };
        return link(lib, ids);
    };

    /** @type {Omit<import('@st/characters/server').Ports, 'delete' | 'linked' | 'list' | 'card'>} */
    const ports = {
        async details(user, tab, character) {
            const directories = directoriesOf(user);
            const lib = await libOf(user);
            const id = BigInt(character);
            const [entity, [found]] = await Promise.all([lib.character(id), lib.cardsWith([id], SOURCE_KEYS)]);
            if (!entity || !found) return null;
            const chosen = entity.values.find(v => v.field === FIELD.allow_global_styles)?.json;
            const { name } = ALWAYS_ALLOW_CUSTOM_CSS;
            const isAllowed = chosen === undefined
                ? resolveSettingsFor(directories, await settingsContextOf(directories, { tab }), [name])[name]?.value
                : JSON.parse(chosen);
            const hash = hashHex(entity, HASH.avatarIdentity);
            return {
                source: cardSource(found.card),
                globalStyles: isAllowed === true,
                // The hash keeps the browser from showing a picture it had before.
                picture: hash === null ? null : `/characters/${encodeURIComponent(entity.key)}?picture=${hash}`,
                crop: cropOf(entity),
                lists: LIST_NAMES.filter(list => listsOf(entity).includes(LISTS[list])),
            };
        },
        async putInPersonas(user, character, swap) {
            const lib = await libOf(user);
            const id = BigInt(character);
            const entity = await lib.character(id);
            if (!entity) return 'gone';
            if (listsOf(entity).includes(LISTS.personas)) return { done: 'already' };
            if (swap === undefined && hasRoles(await descriptionOf(user, id))) return { done: 'asks', name: /** @type {any} */ (await nameOf(lib, id)) };
            const reason = await putInPersonas({ user, lib, character: id, swap: swap === true });
            return reason === null ? { done: 'put' } : { refused: reason };
        },
        lorebook: (user, character, lorebook) => linking(user, lorebook === null ? [] : [lorebook], (lib, [book = null]) => lib.linkBook(BigInt(character), book)),
        lorebooks: (user, character, lorebooks) => linking(user, lorebooks, async (lib, books) => await lib.extraLinks(BigInt(character), 'set', books) !== null),
        globalStyles: async (user, character, allowed) => (await libOf(user)).setAllowGlobalStyles(BigInt(character), allowed),
        favorite: async (user, character, favorite) => await (await libOf(user)).setFav(BigInt(character), favorite) !== null,
        rename: (user, character, name, pastChats) => renameCharacter(asked(user), BigInt(character), name, { pastChats }),
        async picture(user, character, { image, name, crop }) {
            try {
                return await pictureCharacter(asked(user), BigInt(character), { image, name, crop: normalizeCrop(crop) });
            } catch (error) {
                if (error instanceof Error && error.name === 'ImageReadError') return { refused: error.message };
                throw error;
            }
        },
        async duplicate(user, character) {
            const copied = await duplicateOneCharacter(asked(user), BigInt(character));
            if (copied.ok) return String(copied.character);
            return copied.status === 404 ? null : { refused: copied.error };
        },
        import: importInto,
        jobs: {
            read: jobs.read,
            dismiss: jobs.dismiss,
            download: (context, { sources, over, tags }) => jobs.start(context.user, 'download', sources, {
                async one(source, job) {
                    const reason = await download(context, source, { over, tags }, job).catch((error) => {
                        console.error('[characters]', error);
                        return messageOf(error);
                    });
                    return reason === null ? null : { name: source, reason };
                },
            }),
        },
    };

    return {
        /** Ends the jobs of an account that is closed. */
        closeUser: jobs.close,
        ports,
        /**
         * Edits characters one after another, in a job.
         * @param {User} user
         * @param {{ action: import('@st/character-browser/protocol').BulkAction, tags: string[], characters: string[], swap: boolean }} o
         */
        run(user, { action, tags, characters, swap }) {
            jobs.start(user, action, characters, {
                async one(id, job) {
                    const lib = await libOf(user);
                    const character = BigInt(id);
                    const reason = await EDITS[action]({ user, lib, character, tags, swap, job }).catch(async (error) => {
                        const damaged = await damageMessage(directoriesOf(user), error);
                        if (damaged === null) throw error;
                        return damaged;
                    });
                    return reason === null ? null : { name: await nameOf(lib, character), reason };
                },
            });
        },
        /** @type {import('@st/character-browser/server').Ports['namesRoles']} */
        async namesRoles(user, characters) {
            const lib = await libOf(user);
            for (const id of characters.map(BigInt)) {
                const entity = await lib.character(id);
                if (!entity || listsOf(entity).includes(LISTS.personas)) continue;
                // One whose card can't be read is told of by the job.
                if (hasRoles(await descriptionOf(user, id).catch(() => ''))) return nameOf(lib, id);
            }
            return null;
        },
    };
}
