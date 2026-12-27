import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import writeFileAtomic from 'write-file-atomic';
import { userImageFile, userImageUrl } from './user-image-path.js';
import { Refused, createUi } from '@st/server-ui';
import { OPTION_FIELDS, backgroundsFeature } from '@st/backgrounds/server';
import { isApplied, settingsFeature } from '@st/settings/server';
import { NAMES_VIEW } from '@st/texts/protocol';
import { textsFeature } from '@st/texts/server';
import { FULL_RANGE, LIVE_VIEW, PLACES, SETTINGS_PAGES, APPLIED_VIEW, VIEW } from '@st/settings/protocol';
import { presetsFeature } from '@st/presets/server';
import { PAGE as PRESETS_PAGE, VIEW as PRESETS_VIEW } from '@st/presets/protocol';
import { presetPorts } from './preset-ui-ports.js';
import { heldOf } from './settings-held.js';
import { coveredBy } from './settings-model/interface-places.js';
import { settingNames } from '../public/scripts/setting-schemas.js';
import { BOX_VIEW, MESSAGES_VIEW } from '@st/chats/protocol';
import { chatsFeature } from '@st/chats/server';
import { chatChanges } from './chats-changes.js';
import { chatReads } from './chats-reads.js';
import { historyNamed } from './chats-shown.js';
import { tabChat } from './chat-request.js';
import { MESSAGE_COUNTS_EVENT } from './message-count-service.js';
import { pointOfTab } from './message-writer.js';
import { changePoint } from './point-changes.js';
import { swipesFeature } from '@st/swipes/server';
import { swipesPorts } from './swipes-ports.js';
import { activationsFeature } from '@st/activations/server';
import { repliesFeature } from '@st/replies/server';
import { RUNNING_VIEW } from '@st/replies/protocol';
import { worldbuildingFeature } from '@st/worldbuilding/server';
import { nameStylesFeature } from '@st/name-styles/server';
import { storedImageUrl } from '@st/name-styles/name-style';
import { usageStatsFeature } from '@st/usage-stats/server';
import { libraryFigures } from './library-figures.js';
import { STATS_BACKUP_FILE } from './old-stats-file.js';
import { PAGE as BIN_PAGE } from '@st/bin/protocol';
import { binFeature } from '@st/bin/server';
import { charactersFeature } from '@st/characters/server';
import { JOBS_VIEW } from '@st/characters/protocol';
import { characterWork } from './character-work.js';
import { characterBrowserFeature } from '@st/character-browser/server';
import { characterListPorts } from './character-list-ports.js';
import { binPorts, characterPorts } from './library-ports.js';
import { helpFeature } from '@st/help/server';
import { recentHistoryFeature } from '@st/recent-history/server';
import { recentHistoryPorts } from './recent-history-ports.js';
import { tabsFeature } from '@st/tabs/server';
import { characterEditorFeature } from '@st/character-editor/server';
import { PAGE as CHARACTER_EDITOR_PAGE } from '@st/character-editor/protocol';
import { characterEditorPorts } from './character-editor-store.js';
import { OPTION_SETTINGS, PAGE as BACKGROUNDS_PAGE, VIEW as BACKGROUNDS_VIEW } from '@st/backgrounds/protocol';
import { LIST_VIEW as CHARACTER_LIST_VIEW, PAGE as CHARACTERS_PAGE, STATE_VIEW as CHARACTER_LIST_STATE_VIEW, TAGS_VIEW as CHARACTER_LIST_TAGS_VIEW } from '@st/character-browser/protocol';
import { PAGE as HELP_PAGE } from '@st/help/protocol';
import { BACKUPS_PAGE, KEYS_PAGE } from '@st/protocol';
import { FOUND_VIEW as TAGS_FOUND_VIEW, ON_VIEW as TAGS_ON_VIEW, PAGE as TAGS_PAGE, VIEW as TAGS_VIEW } from '@st/tags/protocol';
import { tagsFeature } from '@st/tags/server';
import { tagPorts, watchTagMoves } from './tag-ports.js';
import { PAGE as NAME_STYLES_PAGE, RENDERED_VIEW as NAME_STYLES_RENDERED_VIEW } from '@st/name-styles/protocol';
import { FROM_MESSAGE, IN_USE_SETTING as PERSONA_IN_USE, IN_USE_VIEW as PERSONA_IN_USE_VIEW, PAGE as PERSONAS_PAGE } from '@st/personas/protocol';
import { personasFeature } from '@st/personas/server';
import { personaPorts } from './persona-ports.js';
import { playedAt } from './played.js';
import { PAGE as RECENT_HISTORY_PAGE } from '@st/recent-history/protocol';
import { PAGE as USAGE_STATS_PAGE } from '@st/usage-stats/protocol';
import { PAGE as WORLDBUILDING_PAGE } from '@st/worldbuilding/protocol';
import { tabPorts } from './tab-ports.js';
import { readTabStates, writeTabState } from './tab-states.js';
import { nameStylesPorts } from './name-styles-store.js';
import { chatReadsBook } from './chat-links.js';
import { deviceHeaderOf, sessionHeaderOf } from './request-session.js';
import { References } from './world-info/references.js';
import { entrySettingsOf, worldbuildingEntryPorts } from './world-info/worldbuilding-entries.js';
import { entryAsWorld } from './world-info-engine.js';
import { worldbuildingWorldPorts } from './world-info/worldbuilding-worlds.js';
import { withPictureUrls } from './world-info/worldbuilding-pictures.js';
import { worldbuildingSearchPorts } from './world-info/worldbuilding-search.js';
import { worldbuildingBulkPorts } from './world-info/worldbuilding-bulk.js';
import { worldbuildingViewPorts } from './world-info/worldbuilding-views.js';
import { triggeringKeys } from './world-info/activation-record.js';
import { activationRecordOf, resolvedActivations } from './world-info/activation-references.js';
import { countWithConnection } from './connection-counts.js';
import { textsPorts } from './texts-ports.js';
import { matchDefaultsOf } from './world-info/key-matching.js';
import { WORLD_INFO_GLOBAL_DEFAULTS, worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';
import { idIn, readSettingsFor, resolveSettingsFor, settingsContextOf, settingsWriteContextOf } from './settings-reads.js';
import { pointOfSession } from './settings-places.js';
import { presentAt, presentIds } from './present.js';

import { onUserStoreOpened, userStore } from './user-stores.js';
import { TYPE } from './library-engine.js';
import { clientRelativePath, humanizedDateTime } from './util.js';
import { createFolder, deleteFolder, readFolders, retargetCovers, updateFolder } from './background-folders.js';
import { backgroundOf, changeBackgroundFolders, imageThumbnails, imagesOf, removeImage, renameImage, userImageKey, writeBackground, writeUserImage } from './image-entities.js';
import { settingsDocumentOf } from './settings-documents.js';
import { modelListOf, rememberModelList } from './model-lists.js';
import { koboldFlavorsVersion } from './backend-status.js';
import { default_settings as chatCompletionDefaults } from '../public/scripts/chat-completion-defaults.js';
import { readAllSettings } from './settings-store.js';
import { changeGreetings, makeCharacter, requestOf, writeGreeting } from './endpoints/characters.js';
import { cardTokenCounts } from './card-token-counts.js';
import { CHAR_INFO_TAB, CHAT_OPENAI_MAX_CONTEXT, MAX_CONTEXT } from '../public/scripts/settings.js';
import { editorGreeting, showEditorGreeting } from './tab-views.js';
import { damageMessage } from './damaged.js';
import { openReading, outsideReadings, reading } from '../engine/reads.js';
import { actionsOf, duringAction } from './action-memory.js';
import { isAutomatic, startAutomatic, stopAutomatic } from './automatic-replies.js';
import { failedRounds, roundEvents, roundOf, runningRounds, stopRound } from './rounds.js';
import { promptRequest, quietReply, startReply } from './reply-start.js';
import { apiOf, chatSourceOf, connectionFor, connectionOf, connectionOfUpstream, limitedConnectionOf } from './connection.js';
import { reportedContextList } from '@st/settings/model-limits';
import { connectionStatus, hordeModelsSource, modelsSource, nanoGptProvidersSource, openRouterProvidersSource, openRouterQuantizationsSource, secretsSource, tokenizersSource } from './pick-sources.js';
import { valuesBySetting } from './settings-model/settings-compat.js';
import { connectionOfPage } from '../public/scripts/connection-settings.js';

/** @typedef {import('@st/server-ui').User} User */
/** @typedef {import('@st/server-ui').ViewContext} ViewContext */

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'apng', 'bmp', 'avif']);

const LIST_KEY = 'chat_backgrounds';

/**
 * @param {User} user
 * @returns {import('./users.js').UserDirectoryList}
 */
const directoriesOf = user => /** @type {any} */ (user.directories);

/**
 * @param {User} user
 */
const libOf = async user => (await userStore(directoriesOf(user), user.handle)).lib;

/**
 * @param {User} user
 * @param {string} file
 * @param {string} source
 */
async function putBackground(user, file, source) {
    const directories = directoriesOf(user);
    const image = await fs.promises.readFile(source);
    await fs.promises.mkdir(directories.backgrounds, { recursive: true });
    await writeFileAtomic(path.join(directories.backgrounds, file), image);
    await writeBackground(await libOf(user), file, image);
}

/**
 * @param {User} user
 * @param {string[]} ids
 */
async function knownFolders(user, ids) {
    const known = new Set((await readFolders(user.directories.root)).map(f => f.id));
    return ids.filter(id => known.has(id));
}

/** @type {import('@st/backgrounds/server').Ports} */
const backgroundPorts = {
    files: {
        async list(user) {
            const lib = await libOf(user);
            return (await imagesOf(lib, TYPE.background)).map(backgroundOf).sort((a, b) => Intl.Collator().compare(a.file, b.file));
        },
        async folders(user) {
            return (await readFolders(user.directories.root)).map(f => ({ id: f.id, name: f.name }));
        },
        async save(user, upload) {
            const file = sanitize(upload.name);
            await putBackground(user, file, upload.path);
            return file;
        },
        async copyIn(user, from, name) {
            const directories = directoriesOf(user);
            const source = userImageFile(directories, from);
            if (!source) throw new Error(`Not a user image: ${from}`);
            const file = sanitize(name);
            await putBackground(user, file, source);
            return file;
        },
        async rename(user, file, to) {
            const directories = directoriesOf(user);
            const from = path.join(directories.backgrounds, sanitize(file));
            const target = path.join(directories.backgrounds, sanitize(to));
            if (sanitize(file) !== file || sanitize(to) !== to || !fs.existsSync(from) || fs.existsSync(target)) return false;
            await fs.promises.rename(from, target);
            if (!(await renameImage(await libOf(user), TYPE.background, file, to))) {
                await fs.promises.rename(target, from);
                return false;
            }
            await retargetCovers(user.directories.root, file, to);
            return true;
        },
        async remove(user, file) {
            const directories = directoriesOf(user);
            if (sanitize(file) !== file) throw new Error(`invalid background name: ${file}`);
            await removeImage(await libOf(user), TYPE.background, file);
            await fs.promises.rm(path.join(directories.backgrounds, file), { force: true });
            await retargetCovers(user.directories.root, file, '');
        },
        async createFolder(user, name) {
            await createFolder(user.directories.root, name);
        },
        async renameFolder(user, id, name) {
            await updateFolder(user.directories.root, id, { name });
        },
        async deleteFolder(user, id) {
            await deleteFolder(user.directories.root, id);
            const lib = await libOf(user);
            for (const background of (await imagesOf(lib, TYPE.background)).map(backgroundOf)) {
                if (background.folders.includes(id)) await changeBackgroundFolders(lib, background.file, folders => folders.filter(f => f !== id));
            }
        },
        async addToFolder(user, id, files) {
            if (!(await knownFolders(user, [id])).length) throw new Error(`Folder '${id}' not found.`);
            const lib = await libOf(user);
            for (const file of files) await changeBackgroundFolders(lib, file, folders => [...folders, id]);
        },
        async removeFromFolder(user, id, files) {
            const lib = await libOf(user);
            for (const file of files) await changeBackgroundFolders(lib, file, folders => folders.filter(f => f !== id));
        },
        async setFolders(user, file, ids) {
            const valid = await knownFolders(user, ids);
            await changeBackgroundFolders(await libOf(user), file, () => valid);
        },
    },
    chat: {
        async list(context) {
            const chat = await tabChat(context);
            if (!chat) return null;
            const list = (await chat.store.chats.held(chat.tree, (await pointOfTab(chat)).at))[LIST_KEY];
            return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
        },
        async write(context, list) {
            const chat = await tabChat(context);
            if (!chat) throw new Error('No history is open');
            const written = await changePoint(chat, { how: 'own' }, () => ({ set: { [LIST_KEY]: list } }));
            if ('refused' in written) throw new Error(`cannot write the chat's backgrounds: ${written.refused}`);
            await showTabsChat(context);
        },
        async saveImage(context, upload) {
            const chat = await tabChat(context);
            if (!chat) throw new Error('No history is open');
            const directories = directoriesOf(context.user);
            const { people } = await presentAt(chat.store.lib, await pointOfTab(chat));
            const folder = sanitize(people.length === 1 ? people[0].name : '') || 'chat';
            const extension = path.extname(upload.name).toLowerCase();
            if (!IMAGE_EXTENSIONS.has(extension.slice(1))) throw new Error(`not an image: ${upload.name}`);
            const target = path.join(directories.userImages, folder, sanitize(`${folder}_${humanizedDateTime()}${extension}`));
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            const image = await fs.promises.readFile(upload.path);
            await writeFileAtomic(target, image);
            const relative = clientRelativePath(directories.root, target);
            await writeUserImage(chat.store.lib, relative, image);
            return userImageUrl(relative);
        },
        async deleteImage(context, relative) {
            const directories = directoriesOf(context.user);
            const target = userImageFile(directories, relative);
            if (!target) throw new Error(`Not a user image: ${relative}`);
            await removeImage(await libOf(context.user), TYPE.userImage, userImageKey(clientRelativePath(directories.root, target)));
            await fs.promises.rm(target, { force: true });
        },
        async images(context, paths) {
            const lib = await libOf(context.user);
            const directories = directoriesOf(context.user);
            const keys = paths.map(p => {
                const file = userImageFile(directories, p);
                return file ? userImageKey(clientRelativePath(directories.root, file)) : '';
            });
            const backgroundThumbnails = await imageThumbnails(lib, TYPE.userImage, keys, 'bg');
            return Object.fromEntries(paths.map((p, i) => {
                const found = backgroundThumbnails.get(keys[i]);
                return [p, { thumbnail: found?.thumbnail ?? null, thumbnail_still: found?.thumbnail_still ?? null, animated: (found?.thumbnail_still ?? null) !== null }];
            }));
        },
    },
    options: {
        async read(context, range) {
            const { values, valueSources } = await settingsPorts.view(context, await settingsPorts.characterOf(context), range ?? FULL_RANGE);
            const stated = OPTION_FIELDS.filter(field => values[OPTION_SETTINGS[field]] !== undefined);
            return {
                stored: Object.fromEntries(stated.map(field => [field, values[OPTION_SETTINGS[field]]])),
                levels: Object.fromEntries(stated.flatMap(field => (valueSources[OPTION_SETTINGS[field]] === undefined ? [] : [[field, valueSources[OPTION_SETTINGS[field]]]]))),
            };
        },
        async write(context, range, change) {
            return settingsPorts.write(context, await settingsPorts.characterOf(context), range, Object.entries(change).map(([field, value]) => [OPTION_SETTINGS[/** @type {keyof typeof OPTION_SETTINGS} */ (field)], value]));
        },
    },
    range: context => settings.tabRange(context),
};

// LIVE_VIEW holds the connection status check, which a settings write outside the settings feature's actions changes
// too; its results are kept by settings key, so a re-read with unchanged settings checks nothing again.
export const SETTINGS_VIEWS = [VIEW, LIVE_VIEW, APPLIED_VIEW, PRESETS_VIEW];
// The views a change of the connection's facts (model lists, a server's flavor) changes: nothing the page puts into effect.
const CONNECTION_VIEWS = SETTINGS_VIEWS.filter(view => view !== APPLIED_VIEW);

// Settings, whose changes no reading sees, that character lists and tags read.
const LIST_SETTINGS = new Set(['tag_sort_mode', 'aux_field']);
const LIST_SETTING_VIEWS = [TAGS_VIEW, TAGS_ON_VIEW, TAGS_FOUND_VIEW, CHARACTER_LIST_STATE_VIEW, CHARACTER_LIST_VIEW, CHARACTER_LIST_TAGS_VIEW];

const WORLD_LIST_VIEWS = ['worldbuilding.worlds', 'worldbuilding.world'];

/** Settings routes outside the UI actions, with the views their writes change. @type {[RegExp, string[]][]} */
const OLD_WRITES = [
    [/^\/api\/settings\/(save|save-partial)$/, [...SETTINGS_VIEWS, ...WORLD_LIST_VIEWS, NAMES_VIEW, ...LIST_SETTING_VIEWS]],
    [/^\/api\/settings\/state$/, SETTINGS_VIEWS],
];

/**
 * Middleware: marks the views a settings write changes, for the settings routes outside the UI actions and for
 * settings changes a request carried (`carriedSettings`, reported in `X-ST-Settings-Saved`).
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('express').NextFunction} next
 */
export function markSettingsWrites(request, response, next) {
    if (request.method !== 'POST' || !request.user) return next();
    const written = OLD_WRITES.find(([route]) => route.test(request.path))?.[1];
    response.on('finish', () => {
        if (response.statusCode >= 400) return;
        const views = written ?? (response.getHeader('X-ST-Settings-Saved') === undefined ? undefined : SETTINGS_VIEWS);
        if (views) ui.changed(uiUser(request), views);
    });
    next();
}

/**
 * Middleware: stores the model list from a chat completion status response for `response.locals.chatSource`.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('express').NextFunction} next
 */
export function rememberModelLists(request, response, next) {
    if (!request.user) return next();
    const json = response.json.bind(response);
    response.json = body => {
        const source = response.locals.chatSource;
        if (response.statusCode < 400 && typeof source === 'string' && Array.isArray(body?.data)) {
            const user = uiUser(request);
            rememberModelList(request.user.directories, source, body.data)
                .then(changed => changed && ui.changed(user, CONNECTION_VIEWS))
                .catch(error => console.error('[model lists] cannot store model list:', error));
        }
        return json(body);
    };
    next();
}

/**
 * Middleware: refreshes settings views when a status check changes a KoboldAI server's detected flavor.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('express').NextFunction} next
 */
export function rememberKoboldFlavors(request, response, next) {
    if (!request.user) return next();
    const before = koboldFlavorsVersion();
    const user = uiUser(request);
    response.on('finish', () => {
        if (koboldFlavorsVersion() !== before) ui.changed(user, CONNECTION_VIEWS);
    });
    next();
}

const SETTING_DEFAULTS = valuesBySetting({ settings: { oai_settings: chatCompletionDefaults, world_info_settings: WORLD_INFO_GLOBAL_DEFAULTS }, sources: {}, named: {}, namedSources: {} }).values;

/** @type {import('@st/settings/server').Ports} */
const settingsPorts = {
    async view(context, character, range) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) {
            const settings = readAllSettings(directoriesOf(context.user));
            const { values } = valuesBySetting({ settings, sources: {}, named: connectionOfPage(settings), namedSources: {} });
            return { settings, sources: {}, values, valueSources: {}, connection: limitedConnectionOf(connectionOfUpstream(settings)) };
        }
        return document.view(await settingsContextOf(directoriesOf(context.user), { character: idIn(character), tab: context }), range);
    },
    async levels(context, character) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) return ['default', 'user'].map(level => ({ level, name: null }));
        return /** @type {any} */ (await document.levelsOf(settingsWriteContextOf(context, idIn(character))));
    },
    async write(context, character, range, entries) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error(`settings not open for ${context.user.handle}`);
        const refused = await document.writeAll(settingsWriteContextOf(context, idIn(character)), range, entries);
        if (entries.some(([name]) => LIST_SETTINGS.has(name))) ui.changed(context.user, LIST_SETTING_VIEWS);
        return refused;
    },
    async switchPreset(context, character, range, key, on) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error(`settings not open for ${context.user.handle}`);
        const refused = await document.switchAt(settingsWriteContextOf(context, idIn(character)), range, key, on);
        ui.changed(context.user, LIST_SETTING_VIEWS);
        return refused;
    },
    async places(context, character) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) return { members: Object.fromEntries(Object.keys(PLACES).map(id => [id, []])), touching: {}, cycles: [] };
        const { members, touching, cycles } = await document.interfaceOf(settingsWriteContextOf(context, idIn(character)), PLACES);
        return { members, touching, cycles };
    },
    async covered(context, character, set) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) return [];
        const { metaOf } = await document.interfaceOf(settingsWriteContextOf(context, idIn(character)), PLACES);
        return coveredBy(set, settingNames(), metaOf);
    },
    async statements(context, character, level) {
        const document = settingsDocumentOf(context.user.directories);
        return document ? document.listAt(settingsWriteContextOf(context, idIn(character)), level) : null;
    },
    async editStatements(context, character, level, change) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error(`settings not open for ${context.user.handle}`);
        const refused = await document.editAt(settingsWriteContextOf(context, idIn(character)), level, /** @type {any} */ (change));
        ui.changed(context.user, LIST_SETTING_VIEWS);
        return refused;
    },
    held: heldOf,
    async characterOf(context) {
        if (!context.chat) return null;
        const { lib, chats } = await userStore(directoriesOf(context.user), context.user.handle);
        const point = await pointOfSession(chats, context.actsFor);
        const present = point ? await presentIds(lib.store, point) : [];
        return present.length === 1 ? String(present[0].id) : null;
    },
    models: (user, source) => modelListOf(user.directories, source),
    defaults: () => SETTING_DEFAULTS,
    async viewState({ user, session, device }, name) {
        const document = settingsDocumentOf(user.directories);
        if (!document) return undefined;
        return document.resolve(await document.placesOf({ session, device }), [name])[name]?.value;
    },
    async setViewState({ user, session, device }, name, value) {
        const document = settingsDocumentOf(user.directories);
        if (!document) throw new Error(`settings not open for ${user.handle}`);
        const places = await document.placesOf({ session, device });
        await document.state(places, name, value, { session, device, character: null, point: null, actor: { user: user.handle, session } });
    },
};


const START_LENGTH = 200;

/**
 * @param {unknown} content
 * @returns {string}
 */
function startOf(content) {
    if (typeof content !== 'string') return '';
    const text = content.trim();
    return text.length > START_LENGTH ? `${text.slice(0, START_LENGTH).trimEnd()}…` : text;
}

/**
 * @param {any[]} sources
 * @returns {import('@st/activations/protocol').Where[]}
 */
const whereOf = sources => sources.flatMap(s => {
    if (typeof s?.node === 'string') return [{ message: s.node, spans: Array.isArray(s.spans) ? s.spans : [] }];
    if (typeof s?.field === 'string') return [{ field: s.field }];
    if (typeof s?.inject === 'string') return [{ inject: s.inject }];
    return [];
});

// Loaded late: the endpoints import this module.
const generation = () => import('./endpoints/generation.js');

/** @type {import('./rounds.js').Generate} */
const generateTurn = async (request, response) => (await generation()).generateTurn(request, response);

/**
 * Refreshes settings views if a KoboldAI server's detected flavor changes meanwhile.
 * @template T
 * @param {import('@st/server-ui').User} user
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function rememberingKoboldFlavors(user, run) {
    const before = koboldFlavorsVersion();
    try {
        return await run();
    } finally {
        if (koboldFlavorsVersion() !== before) ui.changed(user, CONNECTION_VIEWS);
    }
}

/**
 * Those of `rounds` whose reply is for the line the tab is on: it goes at the line's end or in place of a message on it.
 * One the tab itself asked for stays while the line grows past it, and one stored already while the line goes through it.
 * A quiet one is only for who asked.
 * @param {ViewContext} context
 * @param {import('./rounds.js').Round[]} rounds
 */
async function roundsAt({ user, actsFor }, rounds) {
    const { chats } = await userStore(directoriesOf(user), user.handle);
    const point = await pointOfSession(chats, actsFor);
    if (point === null) return [];
    const [end] = point.at === null ? [null] : await chats.externalIds([point.at]);
    const isFor = await Promise.all(
        rounds.map(
            async ({ tree, current, session }) =>
                tree === point.tree &&
                !!current &&
                current.type !== 'quiet' &&
                (current.into !== null || current.type !== 'normal' || current.after === end || session === actsFor) &&
                (await chats.goesThrough(point.at, current.into ?? current.after)),
        ),
    );
    return rounds.filter((_, i) => isFor[i]);
}

/** @type {import('@st/replies/server').Ports} */
const repliesPorts = {
    running: async (context) =>
        (await roundsAt(context, [...failedRounds(context.user.handle), ...runningRounds(context.user.handle).filter(({ accepted, dropped, isWaiting }) => accepted && !dropped && !isWaiting)])).map(
            (round) => {
                const { current } = round;
                const written = current.written?.();
                return {
                    text: /** @type {any} */ (written?.mes ?? null),
                    reasoning: /** @type {any} */ (written?.extra.reasoning ?? ''),
                    error: /** @type {any} */ (round.error),
                    unsaved: round.isUnsaved,
                    id: round.id,
                    session: round.session,
                    asked: round.turns[0].entry.id,
                    turn: current.n,
                    type: current.type,
                    after: current.after,
                    into: current.into,
                    speaker: current.speaker,
                    waiting: round.waiting.map(({ id: next }) => String(next)),
                };
            },
        ),
    async start(context, payload) {
        const chat = await tabChat(context, payload.history);
        if (!chat) return null;
        for (const failed of await roundsAt(context, failedRounds(context.user.handle))) {
            // Dismissed, it would be lost; and what is asked for goes under it.
            if (failed.isUnsaved) await failed.save();
            if (failed.isUnsaved) return { refused: `Not done, because the reply above isn't saved. ${failed.error}` };
            failed.dismiss();
        }
        const round = startReply(context, payload, generateTurn);
        await round.accepting();
        return { round: round.id, isStored: round.accepted };
    },
    dismiss(user, id) {
        const failed = roundOf(id, user.handle);
        if (!failed || failed.error === null) return false;
        failed.dismiss();
        return true;
    },
    async save(user, id) {
        const failed = roundOf(id, user.handle);
        if (!failed?.isUnsaved) return null;
        await failed.save();
        return { error: failed.error };
    },
    async stop(user, id) {
        const running = roundOf(id, user.handle);
        if (!running || running.over) return false;
        await stopRound(id, user.handle);
        return true;
    },
    prompt: (context, asked) =>
        rememberingKoboldFlavors(context.user, async () => (await generation()).promptNow(/** @type {any} */ (promptRequest(context, asked)))),
    async promptOf({ user }, { message }) {
        const { chats } = await userStore(directoriesOf(user), user.handle);
        const found = await chats.readItemization({ node_id: message });
        if (!found) throw new Refused('No prompt is kept for this message.');
        return /** @type {import('@st/replies/protocol').Itemization} */ (/** @type {unknown} */ (found.entry));
    },
    quiet: (context, asked) => rememberingKoboldFlavors(context.user, () => quietReply(context, asked, generateTurn)),
    automatic: {
        in: async ({ user, actsFor }) =>
            isAutomatic((await userStore(directoriesOf(user), user.handle)).chats, actsFor),
        async start({ user, actsFor, device }) {
            const point = await pointOfSession((await userStore(directoriesOf(user), user.handle)).chats, actsFor);
            if (point)
                startAutomatic({ user, session: actsFor, device, ...point }, generateTurn, () =>
                    ui.changed(user, [RUNNING_VIEW]),
                );
        },
        stop: stopAutomatic,
    },
};

for (const [event, view] of [['changed', RUNNING_VIEW], ['typed', BOX_VIEW]])
    roundEvents.on(event, (/** @type {import('./rounds.js').Round} */ round) => {
        ui.changed({ handle: round.handle, directories: round.asked.user.directories }, [view]);
    });

/** @type {import('@st/activations/server').Ports} */
const activationsPorts = {
    nameStylesOf: (context, view, things) => nameStyles.nameStylesOf(context, view, things),
    async panel(user, message) {
        const store = await userStore(directoriesOf(user), user.handle);
        const written = await activationRecordOf(store, message);
        if (!written) return null;
        const record = await resolvedActivations(store.lib.store, written);
        const refs = [...record.entries, ...record.cut].map(entry => entry.ref);
        const descriptions = new Map();
        for (const ref of refs) {
            if (!ref || descriptions.has(ref.entry)) continue;
            const [entry, world] = await Promise.all([
                store.lib.store.worldQuery('worldbuildingEntry', { book: BigInt(ref.book), entry: BigInt(ref.entry) }),
                worldbuildingPorts.readWorld(user, ref.book),
            ]);
            if (entry && !entry.deleted && !entry.damaged && world) descriptions.set(ref.entry, {
                label: entry.label,
                world: { thing: ref.book, text: world.name, labelKind: 'name' },
                start: startOf(entry.text),
                open: ref,
            });
        }
        const described = ref => descriptions.get(ref?.entry) ?? {
            label: { thing: null, text: 'An unavailable entry' },
            world: { thing: null, text: 'A world' },
            start: '',
            open: null,
        };

        return {
            entries: record.entries.map(e => ({
                ...described(e.ref),
                reason: e.reason,
                keys: (Array.isArray(e.keys) ? e.keys : []).map(k => ({ key: String(k.key), where: whereOf(Array.isArray(k.in) ? k.in : []) })),
                via: Array.isArray(e.via) ? e.via.filter(v => Number.isInteger(v)) : [],
            })),
            cut: (Array.isArray(record.cut) ? record.cut : []).map(c => ({ ...described(c.ref), reason: c.reason })),
        };
    },
};

/**
 * @param {import('@st/server-ui').ViewContext} context
 * @param {bigint} book
 */
const referencesOf = async (context, book) => {
    const directories = directoriesOf(context.user);
    const settings = readSettingsFor(directories, await settingsContextOf(directories, { tab: context, world: book }), ['world_info_settings']);
    return new References((await userStore(directories, context.user.handle)).lib, { defaults: matchDefaultsOf(worldInfoGlobalsOf(settings.world_info_settings)) });
};

/** @param {import('@st/worldbuilding/protocol').OverviewLayout} layout */
const regionLayout = layout => ({
    regionColumns: layout.regionsByNestingLevel.map(region => region.columns),
    regionRows: layout.regionsByNestingLevel.map(region => region.rows),
});
const optionalId = (/** @type {string | null} */ id) => (id === null ? null : BigInt(id));

onUserStoreOpened(({ lib, events, root, handle }) => {
    /** @type {import('@st/server-ui').User} */
    const user = /** @type {any} */ ({ handle, directories: { root } });
    lib.store.watch((/** @type {unknown} */ changes) => {
        ui.storeChanged(user, changes);
        outsideReadings(() => tabs.storeChanged(user, changes)).catch(error => console.error('[tabs] cannot close pages with deleted subjects:', error));
    });
    events.on(MESSAGE_COUNTS_EVENT, () => ui.changed(user, [MESSAGES_VIEW]));
    // Job steps keep found loops in memory only, so refresh the view.
    events.on('worldbuildingJobStep', () => ui.changed(user, ['worldbuilding.loopsLeftByJobs']));
});

const recentHistory = recentHistoryFeature(recentHistoryPorts);

/** @type {import('@st/usage-stats/server').Stored} */
const NO_STATS = { userMsgs: 0, charMsgs: 0, userWords: 0, charWords: 0, swipes: 0, genMs: 0, genUnknown: 0, firstUserAt: null };

const usageStats = usageStatsFeature({
    async totals(user) {
        const { totals } = await (await libOf(user)).store.chatQuery('stats', { characters: [] });
        return totals;
    },
    async character(user, character) {
        const { characters: [stats] } = await (await libOf(user)).store.chatQuery('stats', { characters: [BigInt(character)] });
        return stats ?? NO_STATS;
    },
    async oldStatsFile(user) {
        return fs.existsSync(path.join(user.directories.root, STATS_BACKUP_FILE)) ? STATS_BACKUP_FILE : null;
    },
    figures: async (user, limit) => libraryFigures(await libOf(user), limit),
});

export const nameStyles = nameStylesFeature(nameStylesPorts({ libOf }), {
    renderedChanged: user => ui.changed(user, [NAME_STYLES_RENDERED_VIEW]),
});
export const characterEditor = characterEditorFeature(characterEditorPorts({ libOf, elsewhere: {
    async makeCharacter(user, made) {
        try {
            return await makeCharacter(requestOf({ directories: directoriesOf(user), handle: user.handle }), made);
        } catch (error) {
            if (error instanceof Error && error.name === 'ImageReadError') return { refused: error.message };
            throw error;
        }
    },
    async counts(user, tab, character) {
        const directories = directoriesOf(user);
        const context = await settingsContextOf(directories, { character, tab });
        const { name } = apiOf(connectionFor(directories, context)) === 'openai' ? CHAT_OPENAI_MAX_CONTEXT : MAX_CONTEXT;
        return {
            counts: await cardTokenCounts(directories, tab, character),
            contextSize: Number(resolveSettingsFor(directories, context, [name])[name]?.value),
        };
    },
    async shownTab(context) {
        const tab = await settingsPorts.viewState(context, CHAR_INFO_TAB.name);
        return typeof tab === 'string' ? tab : null;
    },
    showTab: (context, tab) => settingsPorts.setViewState(context, CHAR_INFO_TAB.name, tab),
}, greetings: {
    async write(user, actor, character, id, edit) {
        const directories = directoriesOf(user);
        const store = await userStore(directories, user.handle);
        return writeGreeting({ directories, store, character: BigInt(character), id, edit, actor });
    },
    async change(context, character, change) {
        const directories = directoriesOf(context.user);
        const store = await userStore(directories, context.user.handle);
        const result = await changeGreetings({ directories, store, character: BigInt(character), change });
        if (result.ok) return { ok: true, ...(Number.isInteger(result.id) ? { id: result.id } : {}) };
        const same = Number.isInteger(result.sameId) ? { same: result.sameId } : {};
        return { ok: false, reason: result.reason ?? 'The greetings changed elsewhere; reload and try again.', ...same };
    },
    async shown(context, character) {
        const document = settingsDocumentOf(context.user.directories);
        return document ? editorGreeting(document, { session: context.session, device: context.device }, character) : null;
    },
    async show(context, character, id, order) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error('settings not open');
        const tab = { session: context.session, device: context.device };
        return showEditorGreeting(document, tab, { user: context.user.handle, session: context.session }, character, id, order);
    },
} }));

/**
 * @param {import('@st/server-ui').User} user
 * @param {string[]} texts
 * @returns {Promise<{ counts: number[], key: string } | null>} `key` identifies the tokenizer used
 */
async function countWorldTexts(user, texts) {
    try {
        const counted = await countWithConnection(directoriesOf(user), {}, texts);
        return counted ? { counts: counted.counts, key: counted.key } : null;
    } catch (error) {
        console.error('cannot count world texts:', error);
        return null;
    }
}

/** @type {import('@st/worldbuilding/server').Ports} */
const worldbuildingPorts = {
    nameStylesOf: nameStyles.nameStylesOf,
    ...worldbuildingWorldPorts({
        libOf,
        async userSetting(user, name) {
            return settingsDocumentOf(user.directories)?.resolve([], [name])[name]?.value;
        },
        async stateUserSetting(user, name, value) {
            await settingsDocumentOf(user.directories)?.state([], name, value, { level: 'user', session: null, device: undefined, character: null, point: null, actor: { user: user.handle, session: null } });
        },
        async booksChanged(user, change) {
            const document = settingsDocumentOf(user.directories);
            return document ? document.booksChanged(change) : change();
        },
        countTokens: countWorldTexts,
    }),
    ...worldbuildingEntryPorts({
        libOf,
        referencesOf,
        countTokens: countWorldTexts,
    }),
    ...worldbuildingSearchPorts({ libOf }),
    ...worldbuildingBulkPorts({ libOf }),
    ...worldbuildingViewPorts({ libOf }),
    async chatReadsWorld(context, book) {
        if (!context.chat) return false;
        const store = await userStore(directoriesOf(context.user), context.user.handle);
        return chatReadsBook(directoriesOf(context.user), store, BigInt(context.chat.tree), { user: context.user.handle, session: context.actsFor }, BigInt(book), context.device);
    },
    async triggeredBy(context, reply, entries) {
        if (!context.chat) return entries.map(() => null);
        const store = await userStore(directoriesOf(context.user), context.user.handle);
        /** @type {({ entry: bigint } | null)[]} */
        const places = await store.lib.store.worldQuery('places', { ids: entries.map(({ entry }) => BigInt(entry)) });
        const replyMessage = await store.chats.displayedMessage(BigInt(context.chat.tree), reply);
        return triggeringKeys(replyMessage ? await activationRecordOf(store, reply) : null, places.map(place => (place ? String(place.entry) : null)));
    },
    async entryIn(user, book, entry) {
        return (await (await libOf(user)).books.entryIn(BigInt(book), BigInt(entry))) !== null;
    },
    async readCard(user, book, entry, limits) {
        const lib = await libOf(user);
        const entryPage = await lib.store.worldQuery('worldbuildingEntry', { book: BigInt(book), entry: BigInt(entry) });
        if (entryPage === null || entryPage.deleted || entryPage.damaged) return null;
        const stored = await lib.books.entryIn(BigInt(book), BigInt(entry));
        const { settings } = entrySettingsOf(stored ? entryAsWorld(stored) : {});
        return {
            title: entryPage.title,
            keys: entryPage.keys,
            settings: /** @type {import('@st/worldbuilding/protocol').EntrySettings} */ (settings),
            label: entryPage.label,
            picture: entryPage.picture === null ? null : storedImageUrl(entryPage.picture),
            relations: entryPage.relations.slice(0, limits.relations),
            moreRelations: Math.max(0, entryPage.relations.length - limits.relations),
            text: entryPage.text,
            textCut: false,
        };
    },
    async readLoopsLeftByJobs(user, book) {
        return (await libOf(user)).books.jobs.loopsLeft(BigInt(book));
    },
    async readOverview(user, { book, groupBy, sort, firstRank, endRank, layout }) {
        const lib = await libOf(user);
        return withPictureUrls(await lib.store.worldQuery('worldbuildingOverview', {
            book: BigInt(book),
            groupBy: groupBy === null ? null : Number(groupBy),
            ...(groupBy === null && sort.by !== 'world' ? { sort: sort.by, descending: sort.descending } : {}),
            firstRank,
            endRank,
            stepLandedOn: null,
            cardTextCharacters: layout.cardTextCharacters,
            ...regionLayout(layout),
        }));
    },
    async stepOverview(user, { book, groupBy, layout, ...step }) {
        const lib = await libOf(user);
        return lib.store.worldQuery('worldbuildingStep', { book: BigInt(book), groupBy: groupBy === null ? null : Number(groupBy), ...regionLayout(layout), ...step });
    },
    async readBacklinks(user, { book, entry, layout, endRank, loadedRanges, maxCards }) {
        const lib = await libOf(user);
        const backlinks = await lib.store.worldQuery('worldbuildingBacklinks', {
            book: BigInt(book),
            entry: BigInt(entry),
            defaultEndRank: endRank,
            maxCards,
            loadedRanges: loadedRanges.map(range => ({ ...range, kind: Number(range.kind) })),
            cardTextCharacters: layout.cardTextCharacters,
            ...regionLayout(layout),
        });
        return backlinks === null ? null : withPictureUrls(backlinks.sections);
    },
    async stepBacklinks(user, { book, entry, kind, layout, ...step }) {
        const lib = await libOf(user);
        return lib.store.worldQuery('worldbuildingStep', { book: BigInt(book), entry: BigInt(entry), groupBy: Number(kind), ...regionLayout(layout), ...step });
    },
    async readRelationKinds(user, book) {
        const lib = await libOf(user);
        return (await lib.books.relationKinds(BigInt(book))).map(kind => ({ id: String(kind.id), name: kind.name, mergingInto: kind.mergingInto === undefined ? null : String(kind.mergingInto) }));
    },
    async createRelationKind({ user }, book, name) {
        const id = await (await libOf(user)).books.createRelationKind(BigInt(book), name);
        return id === 'missing' ? null : String(id);
    },
    async renameRelationKind({ user }, book, kind, name) {
        return (await libOf(user)).books.renameRelationKind(BigInt(book), Number(kind), name);
    },
    async deleteRelationKind({ user }, book, kind) {
        return (await libOf(user)).books.deleteRelationKind(BigInt(book), Number(kind));
    },
    async mergeRelationKind({ user }, book, kind, into) {
        return (await libOf(user)).books.mergeRelationKind(BigInt(book), Number(kind), Number(into));
    },
    async changeRelations({ user, session }, book, changes, loopCheckLimit) {
        const lib = await libOf(user);
        const edits = changes.map(change => ({
            change: change.change,
            entry: BigInt(change.entry),
            kind: Number(change.kind),
            target: BigInt(change.target),
            ...('newTarget' in change ? { newTarget: BigInt(change.newTarget) } : {}),
            ...('after' in change ? { after: optionalId(change.after), before: optionalId(change.before) } : {}),
            ...('weak' in change ? { weak: change.weak } : {}),
        }));
        return lib.books.changeRelations(BigInt(book), edits, loopCheckLimit, { user: user.handle, session });
    },
};

/**
 * Keeps from the connection status check a chat source's model list, as `rememberModelLists` does for the status
 * route, or the context size the service reports, in its `reportedContextList`.
 * @param {import('@st/settings/server').LiveContext} at
 * @param {import('./connection-check.js').ConnectionCheck} check
 */
function rememberCheckedModels(at, check) {
    if (!check.ok) return;
    const connection = connectionOf(at.values);
    const source = chatSourceOf(connection);
    const reported = reportedContextList(limitedConnectionOf(connection));
    const [list, records] = source !== undefined ? [source, check.models]
        : reported !== undefined && check.context !== null ? [reported, [{ id: connection.model, max_context_length: check.context }]]
            : [undefined, []];
    if (list === undefined || records.length === 0) return;
    rememberModelList(directoriesOf(at.context.user), list, records)
        .then(changed => changed && ui.changed(at.context.user, CONNECTION_VIEWS))
        .catch(error => console.error('[model lists] cannot store model list:', error));
}

// `koboldFlavorsVersion` as of the last connection status check. A check that detects KoboldCpp or KoboldAI changes
// the connection's `main_api` (apiOf in src/connection.js), so the settings views change, as `rememberKoboldFlavors`
// reports for the status routes.
let koboldFlavorsChecked = koboldFlavorsVersion();

/**
 * @param {import('@st/settings/server').LiveContext} at
 * @param {import('./connection-check.js').ConnectionCheck} check
 */
function rememberChecked(at, check) {
    const flavors = koboldFlavorsVersion();
    if (flavors !== koboldFlavorsChecked) {
        koboldFlavorsChecked = flavors;
        ui.changed(at.context.user, CONNECTION_VIEWS);
    }
    rememberCheckedModels(at, check);
}

const settings = settingsFeature(settingsPorts, {
    followRange: [PRESETS_VIEW, BACKGROUNDS_VIEW, PERSONA_IN_USE_VIEW],
    sources: {
        models: modelsSource(rememberCheckedModels),
        secrets: secretsSource,
        'horde-models': hordeModelsSource,
        tokenizers: tokenizersSource,
        'openrouter-providers': openRouterProvidersSource,
        'openrouter-quantizations': openRouterQuantizationsSource,
        'nanogpt-providers': nanoGptProvidersSource,
    },
    status: connectionStatus(rememberChecked),
});

/** @type {import('@st/presets/server').Ports['scopeOf']} */
const presetScopeOf = async context => ({
    ...context,
    character: await settingsPorts.characterOf(context),
    range: await settings.tabRange(context),
});

const backgrounds = backgroundsFeature(backgroundPorts);
const worldbuilding = worldbuildingFeature(worldbuildingPorts);
const help = helpFeature();

const playedByTab = (/** @type {import('@st/server-ui').ViewContext} */ context) => playedAt(directoriesOf(context.user), { tab: context });
/** @type {import('@st/personas/server').Ports['inUse']['write']} */
const writePersona = async (context, range, character) =>
    settingsPorts.write(context, await settingsPorts.characterOf(context), /** @type {import('@st/settings/protocol').LevelRange} */ (range), [[PERSONA_IN_USE, character]]);

const personas = personasFeature(personaPorts({
    inUse: {
        async read(context, range) {
            if (range === null) {
                const { id, from, level, gone } = await playedByTab(context);
                const character = id ?? gone;
                return { character: character === null ? null : String(character), level: from === 'message' ? FROM_MESSAGE : level };
            }
            const { values, valueSources } = await settingsPorts.view(context, await settingsPorts.characterOf(context), /** @type {import('@st/settings/protocol').LevelRange} */ (range));
            const inUse = idIn(values[PERSONA_IN_USE]);
            return inUse === null ? { character: null, level: null } : { character: String(inUse), level: valueSources[PERSONA_IN_USE] ?? null };
        },
        write: writePersona,
        async play(context, range, character) {
            const refused = await writePersona(context, range, character);
            if (refused !== null || character === undefined) return refused;
            const { id, from, level } = await playedByTab(context);
            const isSaidInChat = from === 'message' || level === 'here' || level === 'bookmarks';
            return isSaidInChat && String(id) !== character ? writePersona(context, { from: 'default', to: 'here' }, character) : null;
        },
    },
    place: (context, character, { position, depth, role }) => settingsPorts.write(context, character, { from: 'default', to: 'character' }, /** @type {[string, unknown][]} */ ([
        ['persona/description_position', position],
        ['persona/description_depth', depth],
        ['persona/description_role', role],
    ]).filter(([, value]) => value !== undefined)),
    range: context => settings.tabRange(context),
    async sortOrder(context) {
        const { values } = await settingsPorts.view(context, await settingsPorts.characterOf(context), /** @type {import('@st/settings/protocol').LevelRange} */ (FULL_RANGE));
        return values['persona/sort_order'] === 'za' ? 'za' : 'az';
    },
}));

/**
 *  {import('@st/protocol').PageSpec} spec
 *  {import('@st/server-ui').Feature} feature the page's
 *  {import('@st/tabs/server').Page}
 */
const pageOf = (spec, feature) => (feature.subject ? { ...spec, subject: feature.subject } : spec);

const tags = tagsFeature(tagPorts({ nameStylesOf: nameStyles.nameStylesOf, sortWritten: user => ui.changed(user, LIST_SETTING_VIEWS) }));
watchTagMoves(user => ui.changed(user, [TAGS_VIEW]));

export const characterJobs = characterWork({
    jobsChanged: user => ui.changed(user, [JOBS_VIEW]),
    async userNameOf(context) {
        const { id } = await playedByTab(context);
        const [row] = id === null ? [] : await (await libOf(context.user)).rows([id]);
        return String(/** @type {any} */ (row?.item)?.name ?? '');
    },
});

const characterBrowser = characterBrowserFeature(characterListPorts({ nameStylesOf: nameStyles.nameStylesOf, run: characterJobs.run, namesRoles: characterJobs.namesRoles }));

export const tabs = tabsFeature({
    ...tabPorts,
    async goTo(user, session, ...to) {
        const rejected = await tabPorts.goTo(user, session, ...to);
        if (rejected === null) await ui.sessionMoved(user, session);
        return rejected;
    },
    async startChat(user, session, start) {
        const rejected = await tabPorts.startChat(user, session, start);
        if (rejected === null) await ui.sessionMoved(user, session);
        return rejected;
    },
}, [
    pageOf(RECENT_HISTORY_PAGE, recentHistory.feature),
    pageOf(BACKGROUNDS_PAGE, backgrounds),
    PRESETS_PAGE,
    ...SETTINGS_PAGES,
    pageOf(USAGE_STATS_PAGE, usageStats.feature),
    pageOf(HELP_PAGE, help),
    KEYS_PAGE,
    BACKUPS_PAGE,
    pageOf(TAGS_PAGE, tags.feature),
    pageOf(NAME_STYLES_PAGE, nameStyles.feature),
    pageOf(WORLDBUILDING_PAGE, worldbuilding),
    pageOf(PERSONAS_PAGE, personas.feature),
    pageOf(CHARACTER_EDITOR_PAGE, characterEditor.feature),
    BIN_PAGE,
    pageOf(CHARACTERS_PAGE, characterBrowser.feature),
]);

const characters = charactersFeature({
    ...characterPorts({ historiesDeleted: (user, histories) => tabs.historiesDeleted(user, histories) }),
    ...characterJobs.ports,
});

const chats = chatsFeature({
    ...chatReads({ nameStylesFor: nameStyles.nameStylesFor }),
    ...chatChanges({
        shows: (context, tree) => ui.showChat(context.user, context.session, context.device, { tree }),
        historyDeleted: (user, history) => tabs.historiesDeleted(user, [history]),
    }),
});

/**
 * @param {import('@st/server-ui').User} user
 * @param {string} session
 */
async function chatOfSession(user, session) {
    const at = await (await userStore(directoriesOf(user), user.handle)).chats.pointer(session);
    return at ? { tree: String(at.tree) } : null;
}

/**
 * Follows the tab to the chat its session is in.
 * @param {ViewContext} context
 */
async function showTabsChat(context) {
    const chat = await chatOfSession(context.user, context.actsFor);
    if (chat) ui.showChat(context.user, context.session, context.device, chat);
}

/** @param {unknown} error e.g. the account was closed */
const notRemembered = error => console.warn('[actions] an action is not remembered:', error);

export const ui = createUi([backgrounds, settings, personas.feature, presetsFeature({ ...presetPorts, scopeOf: presetScopeOf, isApplied }), chats, swipesFeature(swipesPorts), activationsFeature(activationsPorts), repliesFeature(repliesPorts, [MESSAGES_VIEW, BOX_VIEW]), worldbuilding, nameStyles.feature, characterEditor.feature, usageStats.feature, help, recentHistory.feature, tabs.feature, characters, characterBrowser.feature, tags.feature, binFeature(binPorts), textsFeature(textsPorts)], {
    sessionStore: {
        read: async (user, session) => readTabStates(await libOf(user), session),
        write: async (user, session, name, value) => writeTabState(await libOf(user), session, name, value),
    },
    memory: {
        during: async (user, action, act) => duringAction((await libOf(user)).store, action, act),
        find: async (user, id) => actionsOf((await libOf(user)).store).find(id),
        answered(user, id, answer, soon) {
            void libOf(user).then(lib => actionsOf(lib.store).answered(id, answer, soon)).catch(notRemembered);
        },
        forget(user, id) {
            void libOf(user).then(lib => actionsOf(lib.store).forget(id)).catch(notRemembered);
        },
    },
    acting: act => reading(act),
    // A reply being written stands where its message will.
    together: [[MESSAGES_VIEW, RUNNING_VIEW]],
    // One reading (`engine/reads.js`) per view read, spanning all its parts.
    reading() {
        const one = openReading();
        return { run: one.run, end: one.end, visited: one.visited };
    },
    userOf: request => (request.user ? uiUser(request) : null),
    refusalOf: (user, error) => damageMessage(directoriesOf(user), error, 'Nothing was changed.'),
    async chatOf(user, history) {
        const tree = await historyNamed(await libOf(user), history);
        return tree === null ? null : { tree: String(tree) };
    },
    lastChat: chatOfSession,
});

/**
 * Name styles for `things` (entity ids) drawn by a legacy page, recorded under `scope` so a style edit pushes them
 * again. Requests without a session get none.
 * @param {import('express').Request} request
 * @param {string} scope
 * @param {(string | bigint | null | undefined)[]} things
 * @param {{ adding?: boolean }} [o] `adding`: add `things` to the scope's existing set instead of replacing it
 * @returns {Promise<import('@st/protocol/name-styles').NameStyles>}
 */
export async function pageNameStyles(request, scope, things, { adding = false } = {}) {
    const session = sessionHeaderOf(request);
    const thingIds = [...new Set(things.filter(t => t !== null && t !== undefined).map(String))];
    if (!request.user || session === undefined || session === 'none') return { styles: {}, things: {} };
    return nameStyles.nameStylesOf({ user: uiUser(request), session, actsFor: session, device: deviceHeaderOf(request), chat: null }, scope, thingIds, { adding });
}

/**
 * @param {import('express').Request} request
 * @returns {User}
 */
export function uiUser(request) {
    return { handle: request.user.profile.handle, directories: /** @type {any} */ (request.user.directories) };
}
