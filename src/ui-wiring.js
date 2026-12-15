import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import writeFileAtomic from 'write-file-atomic';
import { userImageFile, userImageUrl } from './user-image-path.js';
import { createUi } from '@st/server-ui';
import { OPTION_FIELDS, backgroundsArea } from '@st/backgrounds/server';
import { settingsArea } from '@st/settings/server';
import { FULL_RANGE, PLACES } from '@st/settings/protocol';
import { presetsArea } from '@st/presets/server';
import { VIEW as PRESETS_VIEW } from '@st/presets/protocol';
import { presetPorts } from './preset-ui-ports.js';
import { heldOf } from './settings-held.js';
import { coveredBy } from './settings-model/interface-places.js';
import { settingNames } from '../public/scripts/setting-schemas.js';
import { swipesArea } from '@st/swipes/server';
import { activationsArea } from '@st/activations/server';
import { worldbuildingArea } from '@st/worldbuilding/server';
import { nameStylesArea } from '@st/name-styles/server';
import { storedImageUrl } from '@st/name-styles/name-style';
import { usageStatsArea } from '@st/usage-stats/server';
import { STATS_BACKUP_FILE } from './old-stats-file.js';
import { helpArea } from '@st/help/server';
import { recentHistoryArea } from '@st/recent-history/server';
import { recentHistoryPorts } from './recent-history-ports.js';
import { tabsArea } from '@st/tabs/server';
import { characterEditorArea } from '@st/character-editor/server';
import { PAGE as CHARACTER_EDITOR_PAGE } from '@st/character-editor/protocol';
import { characterEditorPorts } from './character-editor-store.js';
import { PAGE as BACKGROUNDS_PAGE, VIEW as BACKGROUNDS_VIEW } from '@st/backgrounds/protocol';
import { PAGE as CHARACTERS_PAGE } from '@st/characters/protocol';
import { PAGE as HELP_PAGE } from '@st/help/protocol';
import { PAGE as NAME_STYLES_PAGE } from '@st/name-styles/protocol';
import { PAGE as PERSONAS_PAGE, VIEW as PERSONAS_VIEW } from '@st/personas/protocol';
import { OPTION_FIELDS as PERSONA_OPTION_FIELDS, personasArea } from '@st/personas/server';
import { personaPorts } from './persona-ports.js';
import { PAGE as RECENT_HISTORY_PAGE } from '@st/recent-history/protocol';
import { PAGE as USAGE_STATS_PAGE } from '@st/usage-stats/protocol';
import { PAGE as WORLDBUILDING_PAGE } from '@st/worldbuilding/protocol';
import { tabPorts } from './tab-ports.js';
import { readTabStates, writeTabState } from './tab-states.js';
import { nameStylesPorts } from './name-styles-store.js';
import { chatReadsBook, resolveChatLinkNameStyles } from './chat-links.js';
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
import { resolvedActivations } from './world-info/activation-references.js';
import { countWithConnection } from './connection-counts.js';
import { matchDefaultsOf } from './world-info/key-matching.js';
import { WORLD_INFO_GLOBAL_DEFAULTS, worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';
import { unstoredGreetingNodeId } from '../public/scripts/node-identity.js';
import { readSettingsFor, settingsContextOf, settingsWriteContextOf } from './settings-reads.js';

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
import { readCardGreetings } from './first-message-state.js';
import { changeGreetings, writeGreeting } from './endpoints/characters.js';
import { editorGreeting, showEditorGreeting } from './tab-views.js';
import { openTokenizer } from './endpoints/tokenizers-current.js';
import { readTokenizerState } from './connection-state-header.js';
import { TOKEN_KEY_KINDS, readCount, tokenKeyHash } from './token-count-store.js';
import { textMatches } from './text-matches.js';
import { getEngine } from '../engine/load.js';
import { openReading, outsideReadings } from '../engine/reads.js';
import { hashGreetingText } from './greeting-ops.js';
import { scopedMacroSources, macroAuthorshipOf } from '../public/scripts/text-authorship.js';
import { scopeMacroValues } from './message-macros.js';
import { messageScopeOf } from './message-scope.js';
import { substituteNames } from './name-substitution.js';
import { nameMacrosIn } from '../public/scripts/name-macros.js';
import { connectionOfUpstream, limitedConnectionOf } from './connection.js';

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
 * @param {ViewContext} context
 */
async function openChat(context) {
    if (!context.chat) return null;
    const store = await userStore(directoriesOf(context.user), context.user.handle);
    const tree = BigInt(context.chat.tree);
    const actor = { user: context.user.handle, session: context.actsFor };
    const at = await store.chats.landingOf(tree, actor);
    return { store, tree, actor, at };
}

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
            return (await readFolders(user.directories.root)).map(f => ({ id: f.id, name: f.name, cover: f.thumbnailFile || null }));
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
            if (sanitize(file) !== file) throw new Error(`Not a background's name: ${file}`);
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
        async setCover(user, id, file) {
            await updateFolder(user.directories.root, id, { thumbnailFile: file });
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
            const chat = await openChat(context);
            if (!chat) return null;
            const there = await chat.store.chats.stateAt({ tree: chat.tree, at: chat.at, session: chat.actor.session });
            const state = there && 'state' in there ? there.state : {};
            return Array.isArray(state[LIST_KEY]) ? state[LIST_KEY].filter(x => typeof x === 'string') : [];
        },
        async write(context, list) {
            const chat = await openChat(context);
            if (!chat) throw new Error('No chat is open');
            const merged = await chat.store.chats.mergeMetadata({ tree: chat.tree, at: chat.at, set: { [LIST_KEY]: list }, unset: [], actor: chat.actor });
            if (!merged.ok) throw new Error(`The chat's state wasn't written: ${merged.reason}`);
        },
        async saveImage(context, upload) {
            const chat = await openChat(context);
            if (!chat) throw new Error('No chat is open');
            const directories = directoriesOf(context.user);
            const speaker = (await chat.store.people.speakers([chat.tree])).get(chat.tree);
            const [key] = await chat.store.lib.store.libraryKeys([chat.tree]);
            const folder = sanitize(speaker?.name || key?.key || 'chat');
            const extension = path.extname(upload.name).toLowerCase();
            if (!IMAGE_EXTENSIONS.has(extension.slice(1))) throw new Error(`Not an image to keep: ${upload.name}`);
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
            const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
            const { settings: resolved, sources } = await settingsPorts.view(context, owner, range ?? FULL_RANGE);
            const background = resolved.background ?? {};
            const stated = OPTION_FIELDS.filter(field => background[field] !== undefined);
            return {
                stored: Object.fromEntries(stated.map(field => [field, background[field]])),
                levels: Object.fromEntries(stated.flatMap(field => (sources[`background.${field}`] === undefined ? [] : [[field, sources[`background.${field}`]]]))),
            };
        },
        async write(context, range, change) {
            const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
            return settingsPorts.write(context, owner, range, Object.entries(change).map(([field, value]) => [`background.${field}`, value]));
        },
    },
    range: context => settings.tabRange(context),
};

export const SETTINGS_VIEWS = ['settings', 'presets'];

export const WORLD_LIST_VIEWS = ['worldbuilding.worlds', 'worldbuilding.world'];

/**
 * @param {import('@st/protocol').ChatOwner | null} owner
 */
const contextOf = owner => ({ avatar: owner && 'avatar' in owner ? owner.avatar : null, groupId: owner && 'group' in owner ? owner.group : null });

/**
 * Keeps the model list a chat completion status check answers, for the source the check names
 * (`response.locals.chatSource`).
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
                .then(changed => changed && ui.changed(user, SETTINGS_VIEWS))
                .catch(error => console.error('[model lists] not kept:', error));
        }
        return json(body);
    };
    next();
}

/**
 * A status check that finds a KoboldAI server another kind than was known: the settings show it as the kind it is.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('express').NextFunction} next
 */
export function rememberKoboldFlavors(request, response, next) {
    if (!request.user) return next();
    const before = koboldFlavorsVersion();
    const user = uiUser(request);
    response.on('finish', () => {
        if (koboldFlavorsVersion() !== before) ui.changed(user, SETTINGS_VIEWS);
    });
    next();
}

/** @type {import('@st/settings/server').Ports} */
const settingsPorts = {
    async view(context, owner, range) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) {
            const settings = readAllSettings(directoriesOf(context.user));
            return { settings, sources: {}, connection: limitedConnectionOf(connectionOfUpstream(settings)) };
        }
        return document.view(await settingsContextOf(directoriesOf(context.user), { ...contextOf(owner), tab: context }), range);
    },
    async levels(context, owner) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) return ['default', 'user'].map(level => ({ level, name: null }));
        return /** @type {any} */ (await document.levelsOf(settingsWriteContextOf(context, owner)));
    },
    async write(context, owner, range, entries) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error(`The settings of ${context.user.handle} aren't open`);
        return document.writeAll(settingsWriteContextOf(context, owner), range, entries);
    },
    async switchPreset(context, owner, range, key, on) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error(`The settings of ${context.user.handle} aren't open`);
        return document.switchAt(settingsWriteContextOf(context, owner), range, key, on);
    },
    async places(context, owner) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) return { members: Object.fromEntries(Object.keys(PLACES).map(id => [id, []])), touching: {}, cycles: [] };
        const { members, touching, cycles } = await document.interfaceOf(settingsWriteContextOf(context, owner), PLACES);
        return { members, touching, cycles };
    },
    async covered(context, owner, set) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) return [];
        const { metaOf } = await document.interfaceOf(settingsWriteContextOf(context, owner), PLACES);
        return coveredBy(set, settingNames(), metaOf);
    },
    async statements(context, owner, level) {
        const document = settingsDocumentOf(context.user.directories);
        return document ? document.listAt(settingsWriteContextOf(context, owner), level) : null;
    },
    async editStatements(context, owner, level, change) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error(`The settings of ${context.user.handle} aren't open`);
        return document.editAt(settingsWriteContextOf(context, owner), level, /** @type {any} */ (change));
    },
    held: heldOf,
    async ownerOf(user, chat) {
        const store = await userStore(directoriesOf(user), user.handle);
        const [key] = await store.lib.store.libraryKeys([BigInt(chat.tree)]);
        if (!key) return null;
        return key.type === TYPE.group ? { group: key.key } : { avatar: key.key };
    },
    models: (user, source) => modelListOf(user.directories, source),
    defaults: () => ({ oai_settings: chatCompletionDefaults, world_info_settings: WORLD_INFO_GLOBAL_DEFAULTS }),
    async viewState({ user, session, device }, name) {
        const document = settingsDocumentOf(user.directories);
        if (!document) return undefined;
        return document.resolve(await document.placesOf({ session, device }), [name])[name]?.value;
    },
    async setViewState({ user, session, device }, name, value) {
        const document = settingsDocumentOf(user.directories);
        if (!document) throw new Error(`The settings of ${user.handle} aren't open`);
        const places = await document.placesOf({ session, device });
        await document.state(places, name, value, { session, device, avatar: null, groupId: null, line: null, actor: { user: user.handle, session } });
    },
};


const COUNTING_AT_ONCE = 2;

const WHOLE = { offset: 0, limit: Number.MAX_SAFE_INTEGER };

/**
 * @param {ViewContext} context
 */
async function chatOfTab(context) {
    if (!context.chat) return null;
    const store = await userStore(directoriesOf(context.user), context.user.handle);
    const tree = BigInt(context.chat.tree);
    const [key] = await store.lib.store.libraryKeys([tree]);
    const avatar = key && key.type !== TYPE.group ? key.key : null;
    const groupId = key && key.type === TYPE.group ? key.key : null;
    return { store, tree, avatar, groupId, actor: { user: context.user.handle, session: context.actsFor } };
}

/**
 * @param {Record<string, any>} entry an alternative as the chat engine reads it; a card greeting, or the opening that
 *   stands in for one, is dated by when the card wrote the greeting's text (`written`)
 * @param {string | null} [avatar] the chat's character, whose card greetings an opening naming no `original_avatar` is
 * @returns {import('@st/swipes/server').Swipe}
 */
const swipeOf = (entry, avatar = null) => ({
    authorship: authorshipOf(entry),
    id: entry.node_id ?? unstoredGreetingNodeId(entry, avatar) ?? '',
    nodeId: entry.node_id ?? null,
    greeting: greetingOf(entry.greeting),
    text: typeof entry.mes === 'string' ? entry.mes : '',
    name: typeof entry.name === 'string' ? entry.name : '',
    isUser: !!entry.is_user,
    isSystem: !!entry.is_system,
    date: 'written' in entry ? entry.written : typeof entry.send_date === 'string' || typeof entry.send_date === 'number' ? entry.send_date : null,
});

/**
 * @param {Record<string, any>} entry an alternative as the chat engine reads it
 * @returns {import('@st/swipes/protocol').Authorship | null}
 */
function authorshipOf(entry) {
    const { persona } = messageScopeOf(entry);
    const authorship = macroAuthorshipOf(entry);
    return persona === null && authorship === null ? null : { persona, generated: authorship?.generated ?? [] };
}

/**
 * @param {unknown} greeting an opening's `greeting`, as the chat engine names the card greeting it is
 * @returns {{ avatar: string, id: number } | null}
 */
function greetingOf(greeting) {
    const g = /** @type {{ avatar?: unknown, id?: unknown } | null | undefined} */ (greeting);
    return typeof g?.avatar === 'string' && g.avatar !== '' && Number.isInteger(g.id) ? { avatar: g.avatar, id: /** @type {number} */ (g.id) } : null;
}

/**
 * @param {string} avatar
 * @param {import('./first-message-state.js').CardGreetingList} card
 * @returns {import('@st/swipes/server').ListedCard}
 */
const listedCard = (avatar, card) => ({ avatar, ids: card.ids, greetings: card.texts, defaultPosition: card.defaultIndex });

/**
 * @param {import('@st/server-ui').ViewContext} context
 * @param {import('@st/swipes/protocol').TokenizerState} tokenizer
 */
async function tokenizerOf(context, tokenizer) {
    const state = readTokenizerState(tokenizer);
    if (!state) return null;
    const directories = directoriesOf(context.user);
    return openTokenizer(state, directories, { settingsContext: await settingsContextOf(directories, { tab: context }) });
}

/**
 * @param {import('@st/server-ui').ViewContext} context
 * @param {import('@st/swipes/protocol').Target} target
 * @returns {Promise<import('@st/swipes/server').Listed | null>}
 */
async function listedSwipes(context, target) {
    if ('message' in target) {
        const store = await userStore(directoriesOf(context.user), context.user.handle);
        const found = await store.chats.swipes({ node_id: target.message });
        if (!found) return null;
        return { swipes: found.swipes.map(entry => swipeOf(entry)), current: found.selected, cards: [], addsTo: null, firstMessageSwipes: null };
    }
    const chat = await chatOfTab(context);
    if ('firstMessage' in target) {
        if (!chat) return null;
        const offered = await chat.store.chats.cardGreetings(chat.tree);
        const firstMessageSwipes = await chat.store.chats.firstMessageSwipes({ tree: chat.tree, actor: chat.actor, range: WHOLE });
        const avatars = chat.avatar ? [chat.avatar] : [...new Set(offered.avatars.filter(a => a !== ''))];
        const cardGreetings = await Promise.all(avatars.map(avatar => readCardGreetings(chat.store, avatar)));
        return {
            swipes: firstMessageSwipes.swipes.map(entry => swipeOf(entry, chat.avatar)),
            current: firstMessageSwipes.total > 0 ? firstMessageSwipes.default_index : null,
            cards: avatars.flatMap((avatar, i) => (cardGreetings[i] ? [listedCard(avatar, /** @type {import('./first-message-state.js').CardGreetingList} */ (cardGreetings[i]))] : [])),
            addsTo: chat.avatar && cardGreetings[0] ? chat.avatar : null,
            firstMessageSwipes: null,
        };
    }
    const store = chat?.store ?? await userStore(directoriesOf(context.user), context.user.handle);
    const card = await readCardGreetings(store, target.greetings);
    if (!card) return null;
    const offered = chat ? await chat.store.chats.cardGreetings(chat.tree) : null;
    const inChat = chat && (chat.avatar === target.greetings || offered?.avatars.includes(target.greetings))
        ? await chat.store.chats.firstMessageSwipes({ tree: chat.tree, actor: chat.actor, range: WHOLE })
        : null;
    return {
        swipes: card.texts.map((text, k) => {
            const greeting = { avatar: target.greetings, id: card.ids[k] };
            return { id: unstoredGreetingNodeId({ extra: { greeting_id: greeting.id } }, greeting.avatar) ?? '', nodeId: null, greeting, text, name: card.name, isUser: false, isSystem: false, date: card.written[k] ?? null };
        }),
        current: card.defaultIndex,
        cards: [listedCard(target.greetings, card)],
        addsTo: target.greetings,
        firstMessageSwipes: inChat ? inChat.swipes.map(entry => ({ nodeId: typeof entry.node_id === 'string' ? entry.node_id : null, greeting: greetingOf(entry.greeting) })) : null,
    };
}

/**
 * The listed alternatives, each with the values of the macros it draws. They are read out of the chat, so their macros
 * read no messages.
 * @param {import('@st/server-ui').ViewContext} context
 * @param {import('@st/swipes/protocol').Target} target
 * @param {import('@st/swipes/server').Listed | null} listed
 * @returns {Promise<import('@st/swipes/server').Listed | null>}
 */
async function withMacroValues(context, target, listed) {
    if (!listed) return listed;
    const macroRequests = listed.swipes.map(a => ({
        sources: scopedMacroSources(a.text, a.authorship ?? null),
        speaker: a.isUser ? null : a.name,
        persona: a.authorship?.persona ?? null,
    }));
    if (!macroRequests.some(each => each.sources.length > 0)) return listed;
    const chat = await chatOfTab(context);
    const owner = 'greetings' in target ? { avatar: target.greetings, groupId: null } : { avatar: chat?.avatar ?? null, groupId: chat?.groupId ?? null };
    const key = (/** @type {{ speaker: string | null, persona?: string | null }} */ each) => JSON.stringify([each.speaker, each.persona ?? null]);
    const byScope = new Map((await scopeMacroValues(directoriesOf(context.user), owner, macroRequests)).map(each => [key(each), { values: each.values, ...(each.about ? { about: each.about } : {}) }]));
    return { ...listed, swipes: listed.swipes.map((a, i) => ({ ...a, macros: byScope.get(key(macroRequests[i])) ?? { values: {} } })) };
}

/** @type {import('@st/swipes/server').Ports} */
const swipesPorts = {
    async list(context, target) {
        return withMacroValues(context, target, await listedSwipes(context, target));
    },
    hash: text => hashGreetingText(text),
    counts: {
        async stored(context, tokenizer, texts) {
            const opened = await tokenizerOf(context, tokenizer);
            const identity = opened ? await opened.identity() : null;
            if (identity === null) return texts.map(() => null);
            return Promise.all(texts.map(text => text === ''
                ? 0
                : readCount(directoriesOf(context.user), identity, tokenKeyHash(TOKEN_KEY_KINDS.TEXT, text)).catch(() => null)));
        },
        async count(context, tokenizer, texts, each) {
            const opened = await tokenizerOf(context, tokenizer);
            if (!opened) {
                texts.forEach((_, i) => each(i, null));
                return;
            }
            const counter = await opened.storedCounter();
            let next = 0;
            let stopped = false;
            const worker = async () => {
                for (let i = next++; i < texts.length && !stopped; i = next++) {
                    const text = texts[i];
                    if (!each(i, text === '' ? 0 : await counter.countText(text).catch(() => null))) stopped = true;
                    await new Promise(resolve => setImmediate(resolve));
                }
            };
            await Promise.all(Array.from({ length: COUNTING_AT_ONCE }, worker));
            await opened.writeTokenCounts();
        },
    },
    match: (query, texts) => textMatches(getEngine(), query, texts),
    async greeting(context, avatar, op) {
        const directories = directoriesOf(context.user);
        const store = await userStore(directories, context.user.handle);
        const actor = { user: context.user.handle, session: context.actsFor };
        const chat = await chatOfTab(context);
        const group = chat?.groupId ? { tree: chat.tree, groupId: chat.groupId } : undefined;
        const { result, firstMessage } = await changeGreetings({ directories, store, actor, avatar, change: op, group });
        if (result.ok) return { ok: true, firstMessage: firstMessage && group ? { ...firstMessage, group_id: group.groupId } : firstMessage };
        const same = Number.isInteger(result.sameId) ? { id: result.sameId, position: result.same ?? (await store.lib.greetingModel(avatar)).greetings.findIndex(greeting => greeting.id === result.sameId) } : undefined;
        return { ok: false, reason: result.reason ?? 'The greetings changed.', ...(same ? { same } : {}) };
    },
    async move(context, nodeId, insertAt) {
        const chat = await chatOfTab(context);
        if (!chat) return { ok: false, reason: 'No chat is open.' };
        return chat.store.chats.placeMessage({ tree: chat.tree, node_id: nodeId, insertAt, actor: chat.actor });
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

/** @type {import('@st/activations/server').Ports} */
const activationsPorts = {
    nameStylesOf: (context, view, things) => nameStyles.nameStylesOf(context, view, things),
    async panel(user, message) {
        const store = await userStore(directoriesOf(user), user.handle);
        const record = await resolvedActivations(store, message);
        if (!record) return null;
        const refs = [...record.entries, ...record.cut].map(entry => entry.ref);
        const descriptions = new Map();
        for (const ref of refs) {
            if (!ref || descriptions.has(ref.entry)) continue;
            const [entry, world] = await Promise.all([
                store.lib.store.worldQuery('worldbuildingEntry', { book: BigInt(ref.book), entry: BigInt(ref.entry) }),
                worldbuildingPorts.readWorld(user, ref.book),
            ]);
            if (entry && !entry.deleted && world) descriptions.set(ref.entry, {
                label: entry.label,
                world: { thing: ref.book, text: world.name, labelKind: 'name' },
                start: startOf(entry.text),
                open: ref,
            });
        }
        const described = ref => descriptions.get(ref?.entry) ?? {
            label: { thing: null, text: 'An unavailable entry' },
            world: { thing: null, text: 'A lorebook' },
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
        outsideReadings(() => tabs.storeChanged(user, changes)).catch(error => console.error('[tabs] Pages whose subject is deleted were not closed:', error));
    });
    // A job step leaves the loops it found in memory.
    events.on('worldbuildingJobStep', () => ui.changed(user, ['worldbuilding.loopsLeftByJobs']));
});

const recentHistory = recentHistoryArea(recentHistoryPorts);

/** @type {import('@st/usage-stats/server').Stored} */
const NO_STATS = { userMsgs: 0, charMsgs: 0, userWords: 0, charWords: 0, swipes: 0, genMs: 0, genUnknown: 0, firstUserAt: null };

const usageStats = usageStatsArea({
    async totals(user) {
        const { totals } = await (await libOf(user)).store.chatQuery('stats', { owners: [] });
        return totals;
    },
    async character(user, avatar) {
        const lib = await libOf(user);
        const [id] = await lib.ids(TYPE.character, [avatar]);
        if (id === null || id === undefined) return NO_STATS;
        const { owners: [stats] } = await lib.store.chatQuery('stats', { owners: [id] });
        return stats ?? NO_STATS;
    },
    async oldStatsFile(user) {
        return fs.existsSync(path.join(user.directories.root, STATS_BACKUP_FILE)) ? STATS_BACKUP_FILE : null;
    },
});

export const nameStyles = nameStylesArea(nameStylesPorts({ libOf }));
export const characterEditor = characterEditorArea(characterEditorPorts({ libOf, greetings: {
    async write(user, actor, avatar, id, edit) {
        const directories = directoriesOf(user);
        const store = await userStore(directories, user.handle);
        return writeGreeting({ directories, store, avatar, id, edit, actor });
    },
    async change(context, avatar, change) {
        const directories = directoriesOf(context.user);
        const store = await userStore(directories, context.user.handle);
        const { result } = await changeGreetings({ directories, store, actor: null, avatar, change });
        if (result.ok) return { ok: true, ...(Number.isInteger(result.id) ? { id: result.id } : {}) };
        const same = Number.isInteger(result.sameId) ? { same: result.sameId } : {};
        return { ok: false, reason: result.reason ?? 'The greetings changed.', ...same };
    },
    async shown(context, avatar) {
        const document = settingsDocumentOf(context.user.directories);
        return document ? editorGreeting(document, { session: context.session, device: context.device }, avatar) : null;
    },
    async show(context, avatar, id, order) {
        const document = settingsDocumentOf(context.user.directories);
        if (!document) throw new Error('the settings aren\'t open');
        const tab = { session: context.session, device: context.device };
        return showEditorGreeting(document, tab, { user: context.user.handle, session: context.session }, avatar, id, order);
    },
} }));
resolveChatLinkNameStyles((context, scope, things, o) => nameStyles.nameStylesOf(context, scope, things, o));

/**
 * @param {import('@st/server-ui').User} user
 * @param {string[]} texts
 * @returns {Promise<{ counts: number[], key: string } | null>} `key`: the tokenizer that counted them
 */
async function countWorldTexts(user, texts) {
    try {
        const counted = await countWithConnection(directoriesOf(user), {}, texts);
        return counted ? { counts: counted.counts, key: counted.key } : null;
    } catch (error) {
        console.error('Could not count a world\'s texts:', error);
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
            await settingsDocumentOf(user.directories)?.state([], name, value, { level: 'user', session: null, device: undefined, avatar: null, groupId: null, line: null, actor: { user: user.handle, session: null } });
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
        return chatReadsBook(directoriesOf(context.user), store, BigInt(context.chat.tree), { user: context.user.handle, session: context.actsFor }, BigInt(book));
    },
    async triggeredBy(context, reply, entries) {
        if (!context.chat) return entries.map(() => null);
        const store = await userStore(directoriesOf(context.user), context.user.handle);
        const replyMessage = await store.chats.displayedMessage(BigInt(context.chat.tree), reply);
        return triggeringKeys(replyMessage ? await resolvedActivations(store, reply) : null, entries);
    },
    async entryIn(user, book, entry) {
        return (await (await libOf(user)).books.entryIn(BigInt(book), BigInt(entry))) !== null;
    },
    async readCard(user, book, entry, limits) {
        const lib = await libOf(user);
        const entryPage = await lib.store.worldQuery('worldbuildingEntry', { book: BigInt(book), entry: BigInt(entry) });
        if (entryPage === null || entryPage.deleted) return null;
        const [stored, form] = await Promise.all([lib.books.entryIn(BigInt(book), BigInt(entry)), lib.books.bookForm(BigInt(book))]);
        const { settings } = entrySettingsOf(stored && form ? entryAsWorld(stored, form.form) : {});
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

const settings = settingsArea(settingsPorts, { followRange: [PRESETS_VIEW, BACKGROUNDS_VIEW, PERSONAS_VIEW] });

/** @type {import('@st/presets/server').Ports['scopeOf']} */
const presetScopeOf = async context => ({
    ...context,
    owner: context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null,
    range: await settings.tabRange(context),
});

const backgrounds = backgroundsArea(backgroundPorts);
const worldbuilding = worldbuildingArea(worldbuildingPorts);
const help = helpArea();
const personas = personasArea(personaPorts({
    inUse: {
        async read(context, range) {
            const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
            const { settings: resolved, sources } = await settingsPorts.view(context, owner, /** @type {import('@st/settings/protocol').LevelRange} */ (range ?? FULL_RANGE));
            const avatar = typeof resolved.persona === 'string' && resolved.persona !== '' ? resolved.persona : null;
            return { avatar, level: avatar === null ? null : sources.persona ?? null };
        },
        async write(context, range, avatar) {
            const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
            return settingsPorts.write(context, owner, /** @type {import('@st/settings/protocol').LevelRange} */ (range), [['persona', avatar]]);
        },
    },
    options: {
        async read(context, range) {
            const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
            const { settings: resolved } = await settingsPorts.view(context, owner, /** @type {import('@st/settings/protocol').LevelRange} */ (range));
            const stated = resolved.personas ?? {};
            return Object.fromEntries(PERSONA_OPTION_FIELDS.filter(field => stated[field] !== undefined).map(field => [field, stated[field]]));
        },
        async write(context, range, change) {
            const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
            return settingsPorts.write(context, owner, /** @type {import('@st/settings/protocol').LevelRange} */ (range), Object.entries(change).map(([field, value]) => [`personas.${field}`, value]));
        },
    },
    async filledNames(context, texts) {
        if (!texts.some(({ text }) => nameMacrosIn(text).length > 0)) return texts.map(({ text }) => text);
        const owner = context.chat ? await settingsPorts.ownerOf(context.user, context.chat) : null;
        const where = {
            avatar: owner && 'avatar' in owner ? owner.avatar : null,
            groupId: owner && 'group' in owner ? owner.group : null,
            chat: /** @type {any} */ (context.chat),
        };
        const { scopeNamesOf } = await import('./endpoints/macros.js');
        /** @type {Map<string, ReturnType<typeof scopeNamesOf>>} */
        const scopes = new Map();
        return Promise.all(texts.map(async ({ persona, text }) => {
            if (nameMacrosIn(text).length === 0) return text;
            let scope = scopes.get(persona);
            if (!scope) scopes.set(persona, scope = scopeNamesOf(directoriesOf(context.user), { ...where, persona }));
            return substituteNames(text, (await scope).names);
        }));
    },
    range: context => settings.tabRange(context),
    nameStylesOf: (context, view, things) => nameStyles.nameStylesOf(context, view, things),
}));

/**
 *  {import('@st/protocol').PageSpec} spec
 *  {import('@st/server-ui').Area} area the page's
 *  {import('@st/tabs/server').Page}
 */
const pageOf = (spec, area) => (area.subject ? { ...spec, subject: area.subject } : spec);

export const tabs = tabsArea(tabPorts, [
    pageOf(RECENT_HISTORY_PAGE, recentHistory.area),
    pageOf(BACKGROUNDS_PAGE, backgrounds),
    pageOf(USAGE_STATS_PAGE, usageStats.area),
    pageOf(HELP_PAGE, help),
    pageOf(NAME_STYLES_PAGE, nameStyles.area),
    pageOf(WORLDBUILDING_PAGE, worldbuilding),
    pageOf(PERSONAS_PAGE, personas.area),
    pageOf(CHARACTER_EDITOR_PAGE, characterEditor.area),
    // No area of its own: the character list is read through the character routes.
    CHARACTERS_PAGE,
]);

export const ui = createUi([backgrounds, settings, personas.area, presetsArea({ ...presetPorts, scopeOf: presetScopeOf }), swipesArea(swipesPorts), activationsArea(activationsPorts), worldbuilding, nameStyles.area, characterEditor.area, usageStats.area, help, recentHistory.area, tabs.area], {
    sessionStore: {
        read: async (user, session) => readTabStates(await libOf(user), session),
        write: async (user, session, name, value) => writeTabState(await libOf(user), session, name, value),
    },
    // Each read of a view is one reading (`engine/reads.js`); a view read in parts reads them all in it.
    reading() {
        const one = openReading();
        return { run: one.run, end: one.end, visited: one.visited };
    },
    userOf: request => (request.user ? uiUser(request) : null),
    async chatOf(user, owner) {
        const store = await userStore(directoriesOf(user), user.handle);
        const [tree] = await store.people.trees([owner]);
        return tree === null || tree === undefined ? null : { tree: String(tree) };
    },
});

/**
 * The looks of what an old page's answer draws, kept as what that place of the tab draws (`scope`), so a look's edit
 * answers them again. A thing's look is drawn by its entity id; a request with no tab draws none.
 * @param {import('express').Request} request
 * @param {string} scope
 * @param {(string | bigint | null | undefined)[]} things
 * @param {{ adding?: boolean }} [o] more of what the scope draws, kept with what it drew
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
