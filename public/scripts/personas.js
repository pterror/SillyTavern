import { displayedThumbnail } from './displayed-thumbnail.js';
import {
    buildAvatarList,
    getCurrentCharacter,
    getSelectionState,
    default_user_avatar,
    replaceDisplayedImage,
    menu_type,
    name2,
    reloadCurrentChat,
    saveMetadata,
    saveSettingsDebounced,
    setUserName,
    settingsHashesStored,
    settingsPending,
    settingsTaken,
    updateMessage,
    chatOpEditMany,
} from '../script.js';
import { characterToEntity, groupToEntity } from './character-list.js';
import { name1 } from './app-selection-state.js';
import { chat, chat_metadata } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { askOnChatOpen, chatOpenCount, takeChatOpenPart } from './chat-open-parts.js';
import { charactersStore } from './character-store.js';
import { characterRepository } from './character-repository.js';
import { eventSource, event_types } from './events.js';
import { power_user, personaStore, defaultPersonaRecord } from './power-user.js';
import {
    PAGINATION_TEMPLATE,
    clearInfoBlock,
    debounce,
    delay,
    download,
    ensureImageFormatSupported,
    flashHighlight,
    onlyUnique,
    parseJsonFile,
    setInfoBlock,
    localizePagination,
    renderPaginationDropdown,
    paginationDropdownChangeHandler,
    addLongPressEvent,
    escapeHtml,
} from './utils.js';
import { debounce_timeout, persona_description_defaults, persona_description_positions } from './constants.js';
import { FILTER_TYPES, FilterHelper } from './filters.js';
import { groupsStore, selected_group } from './group-chats.js';
import { getGroupRows } from './group-store.js';
import { POPUP_RESULT, POPUP_TYPE, Popup, adjustCrop, callGenericPopup } from './popup.js';
import { t } from './i18n.js';
import { openWorld, worldNames } from './world-links.js';
import { renderTemplateAsync } from './templates.js';
import { saveMetadataDebounced } from './metadata-store.js';
import { viewStorage } from './view-state.js';
import { drawName, setNameStyles } from './names.js';
import { PERSONA_NAME_STYLES } from './name-scopes.js';

/**
 * @typedef {object} PersonaConnection A connection between a character and a character or group entity
 * @property {'character' | 'group'} type - Type of connection
 * @property {string} id - ID of the connection (character key (avatar url), group id)
 */

/** @typedef {'chat' | 'character' | 'default'} PersonaLockType Type of the persona lock */

/**
 * @typedef {object} PersonaState
 * @property {string} avatarId - The avatar id of the persona
 * @property {boolean} default - Whether this persona is the default one for all new chats
 * @property {object} locked - An object containing the lock states
 * @property {boolean} locked.chat - Whether the persona is locked to the currently open chat
 * @property {boolean} locked.character - Whether the persona is locked to the currently open character or group
 */

export { persona_description_positions };

const USER_AVATAR_PATH = 'User Avatars/';

let savePersonasPage = 0;
const GRID_STORAGE_KEY = 'Personas_GridView';
export const DEFAULT_DEPTH = persona_description_defaults.depth;
export const DEFAULT_ROLE = persona_description_defaults.role;

/** @type {string} The currently selected persona (identified by its avatar) */
export let user_avatar = '';

/** @type {FilterHelper} Filter helper for the persona list */
const personasFilter = new FilterHelper(debounce(getUserAvatars, debounce_timeout.quick));

/** @type {string} The last loaded chat id to remember for persona loading */
/** @type {number|null|undefined} */
let personaLastLoadedOpen;

/** @type {function(string): void} */
let navigateToAvatar = () => { };

/**
 * Checks if the Persona Management panel is currently open
 * @returns {boolean}
 */
export function isPersonaPanelOpen() {
    return document.querySelector('#persona-management-button .drawer-content')?.classList.contains('openDrawer') ?? false;
}

function switchPersonaGridView() {
    const state = viewStorage.getItem(GRID_STORAGE_KEY) === 'true';
    $('#user_avatar_block').toggleClass('gridView', state);
}

/**
 * Returns the URL of the avatar for the given user avatar Id.
 * @param {string} avatarImg User avatar Id
 * @returns {string} User avatar URL
 */
export function getUserAvatar(avatarImg) {
    return `${USER_AVATAR_PATH}${avatarImg}`;
}

export function initUserAvatar(avatar) {
    user_avatar = avatar;
    reloadUserAvatar();
    updatePersonaUIStates();
}

/**
 * Sets a user avatar file
 * @param {string} imgfile Link to an image file
 * @param {object} [options] Optional settings
 * @param {boolean} [options.toastPersonaNameChange=true] Whether to show a toast when the persona name is changed
 * @param {boolean} [options.navigateToCurrent=false] Whether to navigate to the current persona after setting the avatar
 */
export async function setUserAvatar(imgfile, { toastPersonaNameChange = true, navigateToCurrent = false } = {}) {
    const currentUserAvatar = user_avatar;
    user_avatar = imgfile && typeof imgfile === 'string' ? imgfile : $(this).attr('data-avatar-id');
    if (currentUserAvatar === user_avatar) {
        return;
    }
    reloadUserAvatar();
    updatePersonaUIStates({ navigateToCurrent: navigateToCurrent });
    selectCurrentPersona({ toastPersonaNameChange: toastPersonaNameChange });
    saveSettingsDebounced('user_avatar');
    $('.zoomed_avatar[forchar]').remove();
}

function reloadUserAvatar() {
    $('.mes').each(function () {
        if ($(this).attr('is_user') == 'true' && $(this).attr('force_avatar') == 'false') {
            $(this).find('.avatar img').attr('src', personaThumbnail(user_avatar));
        }
    });
}

/** @type {Map<string, { thumbnail: string, thumbnail_still?: string }>} */
const personaThumbnails = new Map();
/** @type {Map<string, string>} */
const personaRefs = new Map();
/** @type {Map<string, string>} */
const personaThings = new Map();

/**
 * The thing a persona's name is drawn by.
 * @param {string | null | undefined} avatar
 * @returns {string | undefined}
 */
export const personaThing = avatar => (avatar ? personaThings.get(avatar) : undefined);

export function drawYourName() {
    drawName($('#your_name'), personaThing(user_avatar), name1);
}
/** @type {Map<string, { x: number, y: number, width: number, height: number }>} */
const personaCrops = new Map();

/**
 * @param {string} avatar
 * @param {unknown} thumbnail
 * @param {unknown} [still]
 */
function rememberPersonaThumbnail(avatar, thumbnail, still) {
    if (typeof thumbnail !== 'string') return;
    const had = personaThumbnails.has(avatar);
    const before = personaThumbnail(avatar);
    personaThumbnails.set(avatar, { thumbnail, ...(typeof still === 'string' ? { thumbnail_still: still } : {}) });
    if (had) replaceDisplayedImage(before, personaThumbnail(avatar));
}

/**
 * @param {string} avatar
 * @param {{ thumbnail?: unknown, ref?: unknown } | null | undefined} saved
 */
function rememberPersonaImage(avatar, saved) {
    rememberPersonaThumbnail(avatar, saved?.thumbnail, /** @type {any} */ (saved)?.thumbnail_still);
    if (typeof saved?.ref === 'string') personaRefs.set(avatar, saved.ref);
}

/**
 * @param {string | undefined | null} avatar
 * @returns {string}
 */
export function personaThumbnail(avatar) {
    const thumbnails = avatar ? personaThumbnails.get(avatar) : undefined;
    return (thumbnails ? displayedThumbnail(thumbnails.thumbnail, thumbnails.thumbnail_still) : undefined) ?? default_user_avatar;
}

/**
 * @param {string | undefined | null} avatar
 * @returns {{ force_avatar: string, force_avatar_url: string | undefined, force_avatar_url_still?: string }}
 */
export function personaAvatar(avatar) {
    const ref = avatar ? personaRefs.get(avatar) : undefined;
    const thumbnails = avatar ? personaThumbnails.get(avatar) : undefined;
    if (!ref) return { force_avatar: default_user_avatar, force_avatar_url: undefined };
    return { force_avatar: ref, force_avatar_url: thumbnails?.thumbnail ?? default_user_avatar, ...(thumbnails?.thumbnail_still ? { force_avatar_url_still: thumbnails.thumbnail_still } : {}) };
}

/**
 * Sort the given personas
 * @param {string[]} personas - The persona names to sort
 * @returns {string[]} The sorted persona names array, same reference as passed in
 */
function sortPersonas(personas) {
    const option = $('#persona_sort_order').find(':selected');
    if (option.attr('value') === 'search') {
        personas.sort((a, b) => {
            const aScore = personasFilter.getScore(FILTER_TYPES.PERSONA_SEARCH, a);
            const bScore = personasFilter.getScore(FILTER_TYPES.PERSONA_SEARCH, b);
            return (aScore - bScore);
        });
    } else {
        personas.sort((a, b) => {
            const aName = String(personaStore.get(a)?.name || a);
            const bName = String(personaStore.get(b)?.name || b);
            return power_user.persona_sort_order === 'asc' ? aName.localeCompare(bName) : bName.localeCompare(aName);
        });
    }

    return personas;
}

/** Checks the state of the current search, and adds/removes the search sorting option accordingly */
function verifyPersonaSearchSortRule() {
    const searchTerm = personasFilter.getFilterData(FILTER_TYPES.PERSONA_SEARCH);
    const searchOption = $('#persona_sort_order option[value="search"]');
    const selector = $('#persona_sort_order');
    const isHidden = searchOption.attr('hidden') !== undefined;

    // If we have a search term, we are displaying the sorting option for it
    if (searchTerm && isHidden) {
        searchOption.removeAttr('hidden');
        selector.val(searchOption.attr('value'));
        flashHighlight(selector);
    }
    // If search got cleared, we make sure to hide the option and go back to the one before
    if (!searchTerm) {
        searchOption.attr('hidden', '');
        selector.val(power_user.persona_sort_order);
    }
}

/**
 * Gets a rendered avatar block.
 * @param {string} avatarId Avatar file name
 * @returns {JQuery<HTMLElement>} Avatar block
 */
function getUserAvatarBlock(avatarId) {
    const template = $('#user_avatar_template .avatar-container').clone();
    const personaName = personaStore.get(avatarId)?.name;
    const personaDescription = personaStore.get(avatarId)?.description;
    const personaTitle = personaStore.get(avatarId)?.title;

    drawName(template.find('.ch_name'), personaThing(avatarId), personaName || '[Unnamed Persona]');
    template.find('.ch_description').text(personaDescription || $('#user_avatar_block').attr('no_desc_text')).toggleClass('text_muted', !personaDescription);
    template.find('.ch_additional_info').text(personaTitle || '');
    template.attr('data-avatar-id', avatarId);
    template.find('.avatar').attr('data-avatar-id', avatarId).attr('title', avatarId);
    template.toggleClass('default_persona', avatarId === power_user.default_persona);
    template.find('img').attr('src', personaThumbnail(avatarId));

    // Make sure description block has at least three rows. Otherwise height looks inconsistent. I don't have a better idea for this.
    const currentText = template.find('.ch_description').text();
    if (currentText.split('\n').length < 3) {
        template.find('.ch_description').text(currentText + '\n\xa0\n\xa0');
    }

    $('#user_avatar_block').append(template);
    return template;
}

/**
 * Initialize missing personas in the power user settings.
 * @param {string[]} avatarsList List of avatar file names
 * @returns {Promise<void>}
 */
async function addMissingPersonas(avatarsList) {
    for (const persona of avatarsList) {
        if (!personaStore.has(persona)) {
            await initPersona(persona, '[Unnamed Persona]', '', '');
        }
    }
}

function registerPersonaListRedraw() {
    personaStore.onChange((change) => {
        if (change.op !== 'updated') {
            return;
        }
        if (!Object.hasOwn(change.patch, 'title') && !Object.hasOwn(change.patch, 'name')) {
            return;
        }
        getUserAvatars(true, change.id).catch(err => console.error('Failed to redraw persona list after change:', err));
    });
}

askOnChatOpen('personas', () => ({}));

/**
 * @typedef {{avatars: string[], thumbnails: Record<string, string>, thumbnails_still?: Record<string, string>, refs: Record<string, string>, crops?: Record<string, { x: number, y: number, width: number, height: number }>, things?: Record<string, string>, nameStyles?: import('@st/protocol/name-styles').NameStyles}} UserAvatarList
 */

/**
 * Gets a list of user avatars.
 * @param {boolean} doRender Whether to render the list
 * @param {string} openPageAt Item to be opened at
 * @param {UserAvatarList|null} [given]
 * @returns {Promise<string[]>} List of avatar file names
 */
export async function getUserAvatars(doRender = true, openPageAt = '', given = null) {
    const response = given ? null : await fetch('/api/avatars/get', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
    });
    if (given || response?.ok) {
        /** @type {UserAvatarList} */
        const data = given ?? await response.json();
        const allEntities = data?.avatars;

        if (!Array.isArray(allEntities)) {
            return [];
        }

        for (const [avatar, thumbnail] of Object.entries(data.thumbnails ?? {})) {
            rememberPersonaThumbnail(avatar, thumbnail, data.thumbnails_still?.[avatar]);
        }
        for (const [avatar, ref] of Object.entries(data.refs ?? {})) personaRefs.set(avatar, ref);
        personaThings.clear();
        for (const [avatar, thing] of Object.entries(data.things ?? {})) personaThings.set(avatar, thing);
        if (data.nameStyles) setNameStyles(PERSONA_NAME_STYLES, data.nameStyles);
        personaCrops.clear();
        for (const [avatar, crop] of Object.entries(data.crops ?? {})) personaCrops.set(avatar, crop);

        if (!doRender) {
            return allEntities;
        }

        // If any persona is missing from the power user settings, we add it
        await addMissingPersonas(allEntities);
        // Before printing the personas, we check if we should enable/disable search sorting
        verifyPersonaSearchSortRule();

        let entities = personasFilter.applyFilters(allEntities);
        entities = sortPersonas(entities);

        const storageKey = 'Personas_PerPage';
        const listId = '#user_avatar_block';
        const perPage = Number(viewStorage.getItem(storageKey)) || 5;
        const sizeChangerOptions = [5, 10, 25, 50, 100, 250, 500, 1000];

        $('#persona_pagination_container').pagination({
            dataSource: entities,
            pageSize: perPage,
            sizeChangerOptions,
            pageRange: 1,
            pageNumber: savePersonasPage || 1,
            position: 'top',
            showPageNumbers: false,
            showSizeChanger: true,
            formatSizeChanger: renderPaginationDropdown(perPage, sizeChangerOptions),
            prevText: '<',
            nextText: '>',
            formatNavigator: PAGINATION_TEMPLATE,
            showNavigator: true,
            callback: function (data) {
                $(listId).empty();
                for (const item of data) {
                    $(listId).append(getUserAvatarBlock(item));
                }
                updatePersonaUIStates();
                localizePagination($('#persona_pagination_container'));
            },
            afterSizeSelectorChange: function (e, size) {
                viewStorage.setItem(storageKey, e.target.value);
                paginationDropdownChangeHandler(e, size);
            },
            afterPaging: function (e) {
                savePersonasPage = e;
            },
            afterRender: function () {
                $(listId).scrollTop(0);
            },
        });

        navigateToAvatar = (avatarId) => {
            const avatarIndex = entities.indexOf(avatarId);
            const page = Math.floor(avatarIndex / perPage) + 1;

            if (avatarIndex !== -1) {
                $('#persona_pagination_container').pagination('go', page);
            }
        };

        openPageAt && navigateToAvatar(openPageAt);

        return allEntities;
    }
}

/**
 * Uploads an avatar file to the server
 * @param {string} url URL for the avatar file
 * @param {string} [name] Optional name of an existing avatar file to overwrite. Omit when creating
 * a brand new persona - the server mints the filename and returns it.
 * @returns {Promise<string>} The avatar filename the server stored the upload under
 */
async function uploadUserAvatar(url, name) {
    const fetchResult = await fetch(url);
    const blob = await fetchResult.blob();
    const file = new File([blob], 'avatar.png', { type: 'image/png' });
    const formData = new FormData();
    formData.append('avatar', file);

    if (name) {
        formData.append('overwrite_name', name);
    }

    const response = await fetch('/api/avatars/upload', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
        cache: 'no-cache',
        body: formData,
    });

    if (!response.ok) {
        throw new Error(`Failed to upload avatar: ${response.statusText}`);
    }

    // Get the actual path from the response
    const data = await response.json();
    const resolvedName = data?.path || name;
    await getUserAvatars(true, resolvedName);
    return resolvedName;
}

const PERSONA_SETTINGS_PATHS = ['power_user.persona_data', 'power_user.personas', 'power_user.persona_descriptions'];

/**
 * Takes personas another tab or this one changed, as the library's change feed reported them: their records, unless
 * the page holds persona changes of its own it hasn't saved (whose save then meets the change), and their images.
 * @param {Set<string>} upserted
 * @param {Set<string>} deleted
 */
export async function takePersonaChanges(upserted, deleted) {
    if (upserted.size === 0 && deleted.size === 0) return;
    if (!settingsPending(PERSONA_SETTINGS_PATHS)) {
        const response = await fetch('/api/avatars/personas', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatars: [...upserted, ...deleted] }),
        });
        if (!response.ok) throw new Error(`Failed to read personas: ${response.statusText}`);
        const { records, settingsHashes } = await response.json();
        for (const [avatar, record] of Object.entries(records ?? {})) {
            if (record === null) personaStore.remove(avatar);
            else if (personaStore.has(avatar)) personaStore.update(avatar, record);
            else personaStore.create(avatar, record);
        }
        settingsTaken(PERSONA_SETTINGS_PATHS);
        settingsHashesStored(settingsHashes ?? {}, PERSONA_SETTINGS_PATHS);
    }
    await getUserAvatars(true, user_avatar);
    setPersonaDescription();
    updatePersonaUIStates();
}

/**
 * @param {string} avatar
 */
async function adjustPersonaCrop(avatar) {
    if (!avatar) return;
    const chosen = await adjustCrop(getUserAvatar(avatar), personaCrops.get(avatar) ?? null);
    if (!chosen) return;
    const response = await fetch('/api/avatars/crop', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ avatar, crop: chosen.crop }),
    });
    if (!response.ok) {
        toastr.error(t`The crop was not saved.`);
        return;
    }
    const saved = await response.json();
    if (saved.crop) personaCrops.set(avatar, saved.crop);
    else personaCrops.delete(avatar);
    rememberPersonaImage(avatar, saved);
}

async function changeUserAvatar(e) {
    const form = document.getElementById('form_upload_avatar');

    if (!(form instanceof HTMLFormElement)) {
        console.error('Form not found');
        return;
    }

    const file = e.target.files[0];

    if (!file) {
        form.reset();
        return;
    }

    const formData = new FormData(form);
    const rawFile = formData.get('avatar');
    if (rawFile instanceof File) {
        const convertedFile = await ensureImageFormatSupported(rawFile);
        formData.set('avatar', convertedFile);
    }

    const response = await fetch('/api/avatars/upload', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
        cache: 'no-cache',
        body: formData,
    });

    if (response.ok) {
        const data = await response.json();

        const overwriteName = formData.get('overwrite_name');
        const dataPath = data?.path;

        if (overwriteName && dataPath) {
            await fetch(getUserAvatar(String(dataPath)), { cache: 'reload' });
            rememberPersonaImage(String(dataPath), data);
            reloadUserAvatar();
        }

        if (!overwriteName && dataPath) {
            await getUserAvatars();
            await delay(1);
            await createPersona(dataPath);
        }

        await getUserAvatars(true, dataPath || overwriteName);
    }

    // Will allow to select the same file twice in a row
    form.reset();
}

/**
 * Prompts the user to create a persona for the uploaded avatar.
 * @param {string} avatarId User avatar id
 * @returns {Promise} Promise that resolves when the persona is set
 */
async function createPersona(avatarId) {
    const personaName = await Popup.show.input(t`Enter a name for this persona:`, t`Cancel if you're just uploading an avatar.`, '');

    if (!personaName) {
        console.debug('User cancelled creating a persona');
        return;
    }

    const personaDescription = await Popup.show.input(t`Enter a description for this persona:`, t`You can always add or change it later.`, '', { rows: 4 });

    await initPersona(avatarId, personaName, personaDescription, '');
}

async function createDummyPersona() {
    const popup = new Popup(t`Enter a name for this persona:`, POPUP_TYPE.INPUT, '', {
        customInputs: [{
            id: 'persona_title',
            type: 'text',
            label: t`Persona Title (optional, display only)`,
        }],
    });

    const personaName = await popup.show();
    const personaTitle = String(popup.inputResults.get('persona_title') || '').trim();

    if (!personaName || typeof personaName !== 'string') {
        console.debug('User cancelled creating dummy persona');
        return;
    }

    const avatarId = await uploadUserAvatar(default_user_avatar);
    await initPersona(avatarId, personaName, '', personaTitle);
}

/**
 * Initializes a persona for the given avatar id.
 * @param {string} avatarId User avatar id
 * @param {string} personaName Name for the persona
 * @param {string} personaDescription Optional description for the persona
 * @param {string} personaTitle Optional title for the persona
 * @param {object} [options={}] Optional settings
 * @param {number} [options.position=persona_description_positions.IN_PROMPT] Description position (defaults to IN_PROMPT)
 * @param {number} [options.depth=DEFAULT_DEPTH] Description depth (defaults to DEFAULT_DEPTH)
 * @param {number} [options.role=DEFAULT_ROLE] Description role (defaults to DEFAULT_ROLE)
 * @param {string} [options.lorebook=''] Attached lorebook name
 * @returns {Promise<void>}
 */
async function initPersona(avatarId, personaName, personaDescription, personaTitle, {
    position = persona_description_positions.IN_PROMPT,
    depth = DEFAULT_DEPTH,
    role = DEFAULT_ROLE,
    lorebook = '',
} = {}) {
    /** @type {import('./power-user.js').PersonaRecord} */
    const record = {
        name: personaName,
        description: personaDescription || '',
        position: position,
        depth: depth,
        role: role,
        lorebook: lorebook,
        title: personaTitle || '',
        connections: [],
    };
    if (personaStore.has(avatarId)) {
        personaStore.update(avatarId, record);
    } else {
        personaStore.create(avatarId, record);
    }

    saveSettingsDebounced('power_user.persona_data');
}

/**
 * Converts a character given character (either by character id or the current character) to a persona.
 *
 * If a persona with the same name already exists, the user is prompted to confirm whether or not to overwrite it.
 * If the character description contains {{char}} or {{user}} macros, the user is prompted to confirm whether or not to swap them for persona macros.
 *
 * The function creates a new persona with the same name as the character, and sets the persona description to the character description with the macros swapped.
 * The function also saves the settings and refreshes the persona selector.
 *
 * @param {string} [avatar] - The character's avatar, which may be one the page doesn't hold. Defaults to the current character.
 * @returns {Promise<boolean>} A promise that resolves to true if the character was converted, false otherwise.
 */
export async function convertCharacterToPersona(avatar = getCurrentCharacter()?.avatar) {
    const character = avatar ? await characterRepository.full(avatar) : undefined;

    const avatarUrl = character?.avatar;
    if (!avatarUrl) {
        console.log('No avatar found for this character');
        return false;
    }

    const name = character?.name;
    let description = character?.description;
    const overwriteName = `${name} (Persona).png`;

    if (personaStore.has(overwriteName)) {
        const confirm = await Popup.show.confirm(t`Overwrite Existing Persona`, t`This character exists as a persona already. Do you want to overwrite it?`);
        if (!confirm) {
            console.log('User cancelled the overwrite of the persona');
            return false;
        }
    }

    if (description.includes('{{char}}') || description.includes('{{user}}')) {
        const confirm = await Popup.show.confirm(t`Persona Description Macros`, t`This character has a description that uses <code>{{char}}</code> or <code>{{user}}</code> macros. Do you want to swap them in the persona description?`);
        if (confirm) {
            description = description.replace(/{{char}}/gi, '{{personaChar}}').replace(/{{user}}/gi, '{{personaUser}}');
            description = description.replace(/{{personaUser}}/gi, '{{char}}').replace(/{{personaChar}}/gi, '{{user}}');
        }
    }

    const made = await fetch('/api/avatars/from-character', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ avatar: avatarUrl, overwrite_name: overwriteName }),
    });
    if (!made.ok) {
        toastr.error(t`The character's image couldn't be made into a persona's.`);
        return false;
    }
    rememberPersonaImage(overwriteName, await made.json());

    const record = {
        name: name,
        description: description,
        position: persona_description_positions.IN_PROMPT,
        depth: DEFAULT_DEPTH,
        role: DEFAULT_ROLE,
        lorebook: '',
        title: '',
        connections: [],
    };
    if (personaStore.has(overwriteName)) {
        personaStore.update(overwriteName, record);
    } else {
        personaStore.create(overwriteName, record);
    }

    saveSettingsDebounced('power_user.persona_data');

    console.log('Persona for character created');
    toastr.success(t`You can now pick ${name} as a persona in the Persona Management menu.`, t`Persona Created`);

    // Refresh the persona selector
    await getUserAvatars(true, overwriteName);
    // Reload the persona description
    setPersonaDescription();
    return true;
}

/**
 * @param {string} title
 * @param {string} text
 * @param {string} yesText
 * @param {string} noText
 * @param {string} yesAllText
 * @param {string} noAllText
 * @returns {Promise<'yes'|'no'|'yesAll'|'noAll'|'cancel'>}
 */
async function askForOneOfMany(title, text, yesText, noText, yesAllText, noAllText) {
    const content = `<h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>`;
    const result = await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
        okButton: false,
        cancelButton: t`Cancel`,
        customButtons: [
            { text: yesText, result: POPUP_RESULT.CUSTOM1 },
            { text: noText, result: POPUP_RESULT.CUSTOM2 },
            { text: yesAllText, result: POPUP_RESULT.CUSTOM3 },
            { text: noAllText, result: POPUP_RESULT.CUSTOM4 },
        ],
    });
    switch (result) {
        case POPUP_RESULT.CUSTOM1: return 'yes';
        case POPUP_RESULT.CUSTOM2: return 'no';
        case POPUP_RESULT.CUSTOM3: return 'yesAll';
        case POPUP_RESULT.CUSTOM4: return 'noAll';
        default: return 'cancel';
    }
}

/**
 * @param {AsyncIterable<string[]>} avatarBatches
 * @param {(done: number) => void} [onProgress]
 * @returns {Promise<{ converted: number, skipped: number, failed: string[], cancelled: boolean }>}
 */
export async function convertCharactersToPersonas(avatarBatches, onProgress) {
    /** @type {boolean|null} */
    let overwriteAll = null;
    /** @type {boolean|null} */
    let swapAll = null;
    let converted = 0;
    let skipped = 0;
    let seen = 0;
    /** @type {string[]} */
    const failed = [];
    /** @type {string|undefined} */
    let lastCreated;

    for await (const avatars of avatarBatches) {
        let cards;
        try {
            cards = await characterRepository.fullMany(avatars);
        } catch (error) {
            console.error('Could not read the characters to convert:', error);
            failed.push(...avatars);
            seen += avatars.length;
            onProgress?.(seen);
            continue;
        }
        for (const avatar of avatars) {
            seen++;
            const character = cards.get(avatar);
            if (!character) {
                failed.push(avatar);
                continue;
            }
            const name = character.name;
            let description = String(character.description ?? '');
            const overwriteName = `${name} (Persona).png`;

            if (personaStore.has(overwriteName)) {
                let overwrite = overwriteAll;
                if (overwrite === null) {
                    const answer = await askForOneOfMany(t`Persona already exists`,
                        t`${name} already exists as a persona.`,
                        t`Overwrite`, t`Skip`, t`Overwrite all`, t`Skip all`);
                    if (answer === 'cancel') return finish(true);
                    if (answer === 'yesAll') overwriteAll = true;
                    if (answer === 'noAll') overwriteAll = false;
                    overwrite = answer === 'yes' || answer === 'yesAll';
                }
                if (!overwrite) {
                    skipped++;
                    continue;
                }
            }

            if (description.includes('{{char}}') || description.includes('{{user}}')) {
                let swap = swapAll;
                if (swap === null) {
                    const answer = await askForOneOfMany(t`Persona Description Macros`,
                        t`${name}'s description uses {{char}} or {{user}}. Swap them in the persona description?`,
                        t`Swap`, t`Keep as is`, t`Swap all`, t`Keep all as is`);
                    if (answer === 'cancel') return finish(true);
                    if (answer === 'yesAll') swapAll = true;
                    if (answer === 'noAll') swapAll = false;
                    swap = answer === 'yes' || answer === 'yesAll';
                }
                if (swap) {
                    description = description.replace(/{{char}}/gi, '{{personaChar}}').replace(/{{user}}/gi, '{{personaUser}}');
                    description = description.replace(/{{personaUser}}/gi, '{{char}}').replace(/{{personaChar}}/gi, '{{user}}');
                }
            }

            const response = await fetch('/api/avatars/from-character', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ avatar, overwrite_name: overwriteName }),
            });
            if (!response.ok) {
                failed.push(name);
                continue;
            }

            const record = {
                name: name,
                description: description,
                position: persona_description_positions.IN_PROMPT,
                depth: DEFAULT_DEPTH,
                role: DEFAULT_ROLE,
                lorebook: '',
                title: '',
                connections: [],
            };
            if (personaStore.has(overwriteName)) {
                personaStore.update(overwriteName, record);
            } else {
                personaStore.create(overwriteName, record);
            }
            converted++;
            lastCreated = overwriteName;
        }
        onProgress?.(seen);
    }
    return finish(false);

    /** @param {boolean} cancelled */
    async function finish(cancelled) {
        if (converted > 0) {
            saveSettingsDebounced('power_user.persona_data');
            await getUserAvatars(true, lastCreated);
            setPersonaDescription();
        }
        return { converted, skipped, failed, cancelled };
    }
}


/**
 * Updates the UI for the Persona Management page with the current persona values
 */
/** @returns {string} */
export function getPersonaDescription() {
    return personaStore.get(user_avatar)?.description ?? '';
}

/** @returns {number} */
function getPersonaDescriptionPosition() {
    return personaStore.get(user_avatar)?.position ?? persona_description_positions.IN_PROMPT;
}

/** @returns {number} */
function getPersonaDescriptionDepth() {
    return personaStore.get(user_avatar)?.depth ?? DEFAULT_DEPTH;
}

/** @returns {number} */
function getPersonaDescriptionRole() {
    return personaStore.get(user_avatar)?.role ?? DEFAULT_ROLE;
}

/** @returns {string} */
export function getPersonaDescriptionLorebook() {
    return personaStore.get(user_avatar)?.lorebook ?? '';
}

export function setPersonaDescription() {
    drawYourName();

    if (getPersonaDescriptionPosition() === persona_description_positions.AFTER_CHAR) {
        getOrCreatePersonaDescriptor();
        personaStore.update(user_avatar, { position: persona_description_positions.IN_PROMPT });
        saveSettingsDebounced('power_user.persona_data');
    }

    $('#persona_depth_position_settings').toggle(getPersonaDescriptionPosition() === persona_description_positions.AT_DEPTH);
    $('#persona_description').val(getPersonaDescription());
    $('#persona_depth_value').val(getPersonaDescriptionDepth());
    $('#persona_description_position')
        .val(getPersonaDescriptionPosition())
        .find(`option[value="${getPersonaDescriptionPosition()}"]`)
        .attr('selected', String(true));
    $('#persona_depth_role')
        .val(getPersonaDescriptionRole())
        .find(`option[value="${getPersonaDescriptionRole()}"]`)
        .prop('selected', String(true));
    $('#persona_lore_button').toggleClass('world_set', !!getPersonaDescriptionLorebook());

    updatePersonaUIStates();
    updatePersonaConnectionsAvatarList();
}

/**
 * Gets a list of all personas in the current chat.
 *
 * @returns {string[]} An array of persona identifiers
 */
function getPersonasOfCurrentChat() {
    const personas = chat.filter(message => String(message.force_avatar).startsWith(USER_AVATAR_PATH))
        .map(message => message.force_avatar.replace(USER_AVATAR_PATH, ''))
        .filter(onlyUnique);
    return personas;
}

/**
 * Builds a list of persona avatars and populates the given block element with them.
 *
 * @param {HTMLElement} block - The HTML element where the avatar list will be rendered
 * @param {string[]} personas - An array of persona identifiers
 * @param {Object} [options] - Optional settings for building the avatar list
 * @param {boolean} [options.empty=true] - Whether to clear the block element before adding avatars
 * @param {boolean} [options.interactable=false] - Whether the avatars should be interactable
 * @param {boolean} [options.highlightFavs=true] - Whether to highlight favorite avatars
 */
function buildPersonaAvatarList(block, personas, { empty = true, interactable = false, highlightFavs = true } = {}) {
    const personaEntities = personas.map(avatar => ({
        type: 'persona',
        id: avatar,
        item: {
            name: personaStore.get(avatar)?.name,
            description: personaStore.get(avatar)?.description || '',
            avatar: avatar,
            fav: power_user.default_persona === avatar,
        },
    }));

    buildAvatarList($(block), personaEntities, { empty: empty, interactable: interactable, highlightFavs: highlightFavs });
}

let connectionsListDrawId = 0;

/**
 * Displays avatar connections for the current persona.
 * Converts connections to entities and populates the avatar list. Shows a message if no connections are found.
 */
export async function updatePersonaConnectionsAvatarList() {
    const drawId = ++connectionsListDrawId;
    /** @type {PersonaConnection[]} */
    const connections = personaStore.get(user_avatar)?.connections ?? [];
    const uncached = connections.filter(connection => connection.type === 'character' && !charactersStore.has(connection.id)).map(connection => connection.id);
    const groupIds = connections.filter(connection => connection.type === 'group').map(connection => String(connection.id));
    const [fetchedCharacters, groupRows] = await Promise.all([
        uncached.length === 0 ? new Map() : characterRepository.getMany(uncached).catch((error) => {
            console.error('Could not read the characters connected to the persona:', error);
            return /** @type {Map<string, Character>} */ (new Map());
        }),
        groupIds.length === 0 ? new Map() : getGroupRows(groupIds).catch((error) => {
            console.error('Could not read the groups connected to the persona:', error);
            return /** @type {Map<string, Group>} */ (new Map());
        }),
    ]);
    if (drawId !== connectionsListDrawId) return;
    const entities = connections.map(connection => {
        if (connection.type === 'character') {
            const character = charactersStore.get(connection.id) ?? fetchedCharacters.get(connection.id);
            if (character) return characterToEntity(character);
        }
        if (connection.type === 'group') {
            const group = groupRows.get(String(connection.id));
            if (group) return groupToEntity(group);
        }
        return undefined;
    }).filter(entity => entity?.item !== undefined);

    if (entities.length)
        buildAvatarList($('#persona_connections_list'), entities, { interactable: true });
    else
        $('#persona_connections_list').text(t`[No character connections. Click one of the buttons above to connect this persona.]`);
}


/**
 * Displays a popup for persona selection and returns the selected persona.
 *
 * @param {string} title - The title to display in the popup
 * @param {string} text - The text to display in the popup
 * @param {string[]} personas - An array of persona ids to display for selection
 * @param {Object} [options] - Optional settings for the popup
 * @param {string} [options.okButton='None'] - The label for the OK button
 * @param {(element: HTMLElement, ev: MouseEvent) => any} [options.shiftClickHandler] - A function to handle shift-click
 * @param {boolean|string[]} [options.highlightPersonas=false] - Whether to highlight personas - either by providing a list of persona keys, or true to highlight all present in current chat
 * @param {PersonaConnection} [options.targetedChar] - The targeted character or gorup for this persona selection
 * @returns {Promise<string?>} - A promise that resolves to the selected persona id or null if no selection was made
 */
async function askForPersonaSelection(title, text, personas, { okButton = 'None', shiftClickHandler = undefined, highlightPersonas = false, targetedChar = undefined } = {}) {
    const content = document.createElement('div');
    const titleElement = document.createElement('h3');
    titleElement.textContent = title;
    content.appendChild(titleElement);

    const textElement = document.createElement('div');
    textElement.classList.add('multiline', 'm-b-1');
    textElement.textContent = text;
    content.appendChild(textElement);

    const personaListBlock = document.createElement('div');
    personaListBlock.classList.add('persona-list', 'avatars_inline', 'avatars_multiline', 'text_muted');
    content.appendChild(personaListBlock);

    if (personas.length > 0)
        buildPersonaAvatarList(personaListBlock, personas, { interactable: true });
    else
        personaListBlock.textContent = t`[Currently no personas connected]`;

    const personasToHighlight = highlightPersonas instanceof Array ? highlightPersonas : (highlightPersonas ? getPersonasOfCurrentChat() : []);

    // Make the persona blocks clickable and close the popup
    personaListBlock.querySelectorAll('.avatar[data-type="persona"]').forEach(block => {
        if (!(block instanceof HTMLElement)) return;
        block.dataset.result = String(100 + personas.indexOf(block.dataset.pid));

        if (shiftClickHandler) {
            block.addEventListener('click', function (ev) {
                if (ev.shiftKey) {
                    shiftClickHandler(this, ev);
                }
            });
        }

        if (personasToHighlight && personasToHighlight.includes(block.dataset.pid)) {
            block.classList.add('is_active');
            block.title = block.title + '\n\n' + t`Was used in current chat.`;
            if (block.classList.contains('is_fav')) block.title = block.title + '\n' + t`Is your default persona.`;
        }
    });

    /** @type {import('./popup.js').CustomPopupButton[]} */
    const customButtons = [];
    if (targetedChar) {
        customButtons.push({
            text: t`Remove All Connections`,
            result: 2,
            action: () => {
                for (const [personaId, record] of Object.entries(personaStore.getAll())) {
                    /** @type {PersonaConnection[]} */
                    const connections = record.connections;
                    if (connections?.length) {
                        personaStore.update(personaId, {
                            connections: connections.filter(c => !(targetedChar.type == c.type && targetedChar.id == c.id)),
                        });
                    }
                }

                saveSettingsDebounced('power_user.persona_data');
                updatePersonaConnectionsAvatarList();
                if (power_user.persona_show_notifications) {
                    const name = (targetedChar.type == 'character' ? charactersStore.get(targetedChar.id)?.name : groupsStore.get(targetedChar.id)?.name) ?? targetedChar.id;
                    toastr.info(t`All connections to ${name} have been removed.`, t`Personas Unlocked`);
                }
            },
        });
    }

    const popup = new Popup(content, POPUP_TYPE.TEXT, '', { okButton: okButton, customButtons: customButtons });
    const result = await popup.show();
    return Number(result) >= 100 ? personas[Number(result) - 100] : null;
}

/**
 * Edits the title of a persona based on the input from a popup.
 * @param {Popup} popup Popup instance
 * @param {string} avatarId Avatar ID of the persona to edit
 * @param {string} currentTitle Current title of the persona
 */
async function editPersonaTitle(popup, avatarId, currentTitle) {
    if (popup.result !== POPUP_RESULT.AFFIRMATIVE) {
        return;
    }

    if (!personaStore.has(avatarId)) {
        console.warn('Uninitialized persona descriptor for avatar:', avatarId);
        return;
    }

    const newTitle = String(popup.inputResults.get('persona_title') || '').trim();

    if (!newTitle && currentTitle) {
        console.log(`Removed persona title for ${avatarId}`);
        personaStore.update(avatarId, { title: '' });
        saveSettingsDebounced('power_user.persona_data');
        return;
    }

    if (newTitle !== currentTitle) {
        personaStore.update(avatarId, { title: newTitle });
        console.log(`Updated persona title for ${avatarId} to ${newTitle}`);
        saveSettingsDebounced('power_user.persona_data');
        return;
    }
}

/**
 * Renames the persona with the given avatar ID by showing a popup to enter a new name.
 * @param {string} avatarId - ID of the avatar to rename
 * @returns {Promise<boolean>} A promise that resolves to true if the persona was renamed, false otherwise
 */
async function renamePersona(avatarId) {
    const currentName = personaStore.get(avatarId)?.name;
    const currentTitle = personaStore.get(avatarId)?.title || '';
    const newName = await Popup.show.input(t`Rename Persona`, t`Enter a new name for this persona:`, currentName, {
        customInputs: [{
            id: 'persona_title',
            type: 'text',
            label: t`Persona Title (optional, display only)`,
            defaultState: currentTitle,
        }],
        onClose: (popup) => editPersonaTitle(popup, avatarId, currentTitle),
    });

    if (!newName || newName === currentName) {
        console.debug('User cancelled renaming persona or name is unchanged');
        return false;
    }

    personaStore.update(avatarId, { name: newName });
    console.log(`Renamed persona ${avatarId} to ${newName}`);

    if (avatarId === user_avatar) {
        setUserName(newName);
    }

    saveSettingsDebounced('power_user.persona_data');
    updatePersonaUIStates();
    setPersonaDescription();
    return true;
}

/**
 * Selects the persona with the currently set avatar ID by updating the user name and persona description, and updating the locked persona if the setting is enabled.
 * @param {object} [options={}] - Optional settings
 * @param {boolean} [options.toastPersonaNameChange=true] - Whether to show a toast when the persona name is changed
 * @returns {Promise<void>}
 */
async function selectCurrentPersona({ toastPersonaNameChange = true } = {}) {
    const personaName = personaStore.get(user_avatar)?.name;
    if (personaName) {
        const shouldAutoLock = power_user.persona_auto_lock && user_avatar !== chat_metadata.persona;

        if (personaName !== name1) {
            console.log(`Auto-updating user name to ${personaName}`);
            setUserName(personaName, { toastPersonaNameChange: !shouldAutoLock && toastPersonaNameChange });
        }

        setPersonaDescription();

        // Update the locked persona if setting is enabled
        if (shouldAutoLock) {
            chat_metadata.persona = user_avatar;
            console.log(`Auto locked persona to ${user_avatar}`);
            if (toastPersonaNameChange && power_user.persona_show_notifications) {
                toastr.success(t`Persona ${personaName} selected and auto-locked to current chat`, t`Persona Selected`);
            }
            saveMetadataDebounced();
            updatePersonaUIStates();
        }

        // As the last step, inform user if the persona is only temporarily chosen
        if (power_user.persona_show_notifications && !isPersonaPanelOpen()) {
            const temporary = getPersonaTemporaryLockInfo();
            if (temporary.isTemporary) {
                toastr.info(t`This persona is only temporarily chosen. Click for more info.`, t`Temporary Persona`, {
                    preventDuplicates: true,
                    onclick: () => {
                        toastr.info(escapeHtml(temporary.info).replaceAll('\n', '<br />'), t`Temporary Persona`, { escapeHtml: false });
                    },
                });
            }
        }
    }
}

/**
 * Checks if a connection is locked for the current character or group edit menu
 * @param {PersonaConnection} connection - Connection to check
 * @returns {boolean} Whether the connection is locked
 */
function isPersonaConnectionLocked(connection) {
    return (!selected_group && connection.type === 'character' && connection.id === getCurrentCharacter()?.avatar)
        || (selected_group && connection.type === 'group' && connection.id === selected_group);
}

/**
 * Checks if the persona is locked
 * @param {PersonaLockType} type - Lock type
 * @returns {boolean} Whether the persona is locked
 */
function isPersonaLocked(type = 'chat') {
    switch (type) {
        case 'default':
            return power_user.default_persona === user_avatar;
        case 'chat':
            return chat_metadata.persona == user_avatar;
        case 'character': {
            return !!personaStore.get(user_avatar)?.connections?.some(isPersonaConnectionLocked);
        }
        default: throw new Error(`Unknown persona lock type: ${type}`);
    }
}

/**
 * Toggle the persona lock state
 * @param {PersonaLockType} type - Lock type
 * @returns {Promise<boolean>} - Whether the persona was locked
 */
async function togglePersonaLock(type = 'chat') {
    if (isPersonaLocked(type)) {
        await unlockPersona(type);
        return false;
    } else {
        await lockPersona(type);
        return true;
    }
}

/**
 * Unlock the persona
 * @param {PersonaLockType} type - Lock type
 * @returns {Promise<void>}
 */
async function unlockPersona(type = 'chat') {
    switch (type) {
        case 'default': {
            // TODO: Make this toggle-able
            await toggleDefaultPersona(user_avatar, { quiet: true });
            break;
        }
        case 'chat': {
            if (chat_metadata.persona) {
                console.log(`Unlocking persona ${user_avatar} from this chat`);
                delete chat_metadata.persona;
                await saveMetadata();
                if (power_user.persona_show_notifications && !isPersonaPanelOpen()) {
                    toastr.info(t`Persona ${name1} is now unlocked from this chat.`, t`Persona Unlocked`);
                }
            }
            break;
        }
        case 'character': {
            /** @type {PersonaConnection[]} */
            const connections = personaStore.get(user_avatar)?.connections;
            if (connections) {
                console.log(`Unlocking persona ${user_avatar} from this character ${name2}`);
                personaStore.update(user_avatar, { connections: connections.filter(c => !isPersonaConnectionLocked(c)) });
                saveSettingsDebounced('power_user.persona_data');
                updatePersonaConnectionsAvatarList();
                if (power_user.persona_show_notifications && !isPersonaPanelOpen()) {
                    toastr.info(t`Persona ${name1} is now unlocked from character ${name2}.`, t`Persona Unlocked`);
                }
            }
            break;
        }
        default:
            throw new Error(`Unknown persona lock type: ${type}`);
    }

    updatePersonaUIStates();
}

/**
 * Lock the persona
 * @param {PersonaLockType} type - Lock type
 */
async function lockPersona(type = 'chat', { quiet = false } = {}) {
    // First make sure that user_avatar is actually a persona
    if (!personaStore.has(user_avatar)) {
        console.log(`Creating a new persona ${user_avatar}`);
        if (power_user.persona_show_notifications) {
            toastr.info(t`Creating a new persona for currently selected user name and avatar...`, t`Persona Not Found`);
        }
        personaStore.create(user_avatar, {
            name: name1,
            description: '',
            position: persona_description_positions.IN_PROMPT,
            depth: DEFAULT_DEPTH,
            role: DEFAULT_ROLE,
            lorebook: '',
            connections: [],
            title: '',
        });
    }

    switch (type) {
        case 'default': {
            await toggleDefaultPersona(user_avatar, { quiet: true });
            break;
        }
        case 'chat': {
            console.log(`Locking persona ${user_avatar} to this chat`);
            chat_metadata.persona = user_avatar;
            saveMetadataDebounced();
            if (!quiet && power_user.persona_show_notifications && !isPersonaPanelOpen()) {
                toastr.success(t`User persona ${name1} is locked to ${name2} in this chat`, t`Persona Locked`);
            }
            break;
        }
        case 'character': {
            const newConnection = getCurrentConnectionObj();
            /** @type {PersonaConnection[]} */
            const connections = personaStore.get(user_avatar).connections?.filter(c => !isPersonaConnectionLocked(c)) ?? [];
            if (newConnection && newConnection.id) {
                console.log(`Locking persona ${user_avatar} to this character ${name2}`);
                personaStore.update(user_avatar, { connections: [...connections, newConnection] });

                const unlinkedCharacters = [];
                if (!power_user.persona_allow_multi_connections) {
                    for (const [avatarId, record] of Object.entries(personaStore.getAll())) {
                        if (avatarId === user_avatar) continue;

                        const filteredConnections = record.connections?.filter(c => !(c.type === newConnection.type && c.id === newConnection.id)) ?? [];
                        if (filteredConnections.length !== record.connections?.length) {
                            personaStore.update(avatarId, { connections: filteredConnections });
                            unlinkedCharacters.push(record.name);
                        }
                    }
                }

                saveSettingsDebounced('power_user.persona_data');
                updatePersonaConnectionsAvatarList();
                if (power_user.persona_show_notifications) {
                    let additional = '';
                    if (unlinkedCharacters.length)
                        additional += `<br /><br />${t`Unlinked existing persona${unlinkedCharacters.length > 1 ? 's' : ''}: ${unlinkedCharacters.map(escapeHtml).join(', ')}`}`;
                    if (additional || !isPersonaPanelOpen()) {
                        toastr.success(t`User persona ${escapeHtml(name1)} is locked to character ${escapeHtml(name2)}${additional}`, t`Persona Locked`, { escapeHtml: false });
                    }
                }
            }
            break;
        }
        default:
            throw new Error(`Unknown persona lock type: ${type}`);
    }

    updatePersonaUIStates();
}


/**
 * Click handler for the delete persona button. Delegates to deletePersona with the current user avatar.
 */
async function deleteUserAvatar() {
    await deletePersona(user_avatar);
}

/**
 * Deletes a persona by avatar id.
 * @param {string} avatarId The persona's avatar id to delete
 * @returns {Promise<boolean>} True if the persona was deleted
 */
async function deletePersona(avatarId) {
    if (!avatarId) {
        console.warn('No avatar id found');
        return false;
    }

    const name = personaStore.get(avatarId)?.name || '';

    const confirm = await Popup.show.confirm(
        t`Delete Persona` + `: ${name}`,
        t`Are you sure you want to delete this avatar?` + '<br />' + t`All information associated with its linked persona will be lost.`);

    if (!confirm) {
        console.debug('User cancelled deleting avatar');
        return false;
    }

    const request = await fetch('/api/avatars/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            'avatar': avatarId,
        }),
    });

    if (request.ok) {
        console.log(`Deleted avatar ${avatarId}`);
        personaStore.remove(avatarId);

        if (avatarId === power_user.default_persona) {
            toastr.warning(t`The default persona was deleted. You will need to set a new default persona.`, t`Default Persona Deleted`);
            power_user.default_persona = null;
        }

        if (avatarId === chat_metadata.persona) {
            toastr.warning(t`The locked persona was deleted. You will need to set a new persona for this chat.`, t`Persona Deleted`);
            delete chat_metadata.persona;
            await saveMetadata();
        }

        saveSettingsDebounced('power_user.persona_data', 'power_user.default_persona');

        // Use the existing mechanism to re-render the persona list and choose the next persona here
        personaLastLoadedOpen = undefined;
        await loadPersonaForCurrentChat({ doRender: true });
        return true;
    }

    return false;
}

async function onPersonaDescriptionInput() {
    const description = String($('#persona_description').val());

    getOrCreatePersonaDescriptor();
    personaStore.update(user_avatar, { description });

    $(`.avatar-container[data-avatar-id="${user_avatar}"] .ch_description`)
        .text(description || $('#user_avatar_block').attr('no_desc_text'))
        .toggleClass('text_muted', !description);
    saveSettingsDebounced('power_user.persona_data');
}

async function onPersonaDescriptionDepthValueInput() {
    const depth = Number($('#persona_depth_value').val());

    getOrCreatePersonaDescriptor();
    personaStore.update(user_avatar, { depth });
    saveSettingsDebounced('power_user.persona_data');
}

async function onPersonaDescriptionDepthRoleInput() {
    const role = Number($('#persona_depth_role').find(':selected').val());

    getOrCreatePersonaDescriptor();
    personaStore.update(user_avatar, { role });
    saveSettingsDebounced('power_user.persona_data');
}

/**
 * Opens a popup to set the lorebook for the current persona.
 * @param {Pick<JQuery.ClickEvent, 'shiftKey' | 'altKey'>} event Click event
 */
async function onPersonaLoreButtonClick({ shiftKey, altKey }) {
    const personaName = personaStore.get(user_avatar)?.name;
    const selectedLorebook = getPersonaDescriptionLorebook();

    if (!personaName) {
        toastr.warning(t`You must bind a name to this persona before you can set a lorebook.`, t`Persona Name Not Set`);
        return;
    }

    if (selectedLorebook && !shiftKey && !altKey) {
        openWorld(selectedLorebook);
        return;
    }

    const template = $(await renderTemplateAsync('personaLorebook'));

    const worldSelect = template.find('select');
    drawName(template.find('.persona_name'), personaThing(user_avatar), personaName);

    for (const worldName of worldNames()) {
        const option = document.createElement('option');
        option.value = worldName;
        option.innerText = worldName;
        option.selected = selectedLorebook === worldName;
        worldSelect.append(option);
    }

    worldSelect.on('change', async function () {
        const lorebook = String($(this).val());

        getOrCreatePersonaDescriptor();
        personaStore.update(user_avatar, { lorebook });

        $('#persona_lore_button').toggleClass('world_set', !!lorebook);
        saveSettingsDebounced('power_user.persona_data');
    });

    await callGenericPopup(template, POPUP_TYPE.TEXT);
}

async function onPersonaDescriptionPositionInput() {
    const position = Number(
        $('#persona_description_position').find(':selected').val(),
    );

    getOrCreatePersonaDescriptor();
    personaStore.update(user_avatar, { position });
    saveSettingsDebounced('power_user.persona_data');
    $('#persona_depth_position_settings').toggle(position === persona_description_positions.AT_DEPTH);
}

export function getOrCreatePersonaDescriptor() {
    if (!personaStore.has(user_avatar)) {
        personaStore.create(user_avatar, defaultPersonaRecord());
    }
    return personaStore.get(user_avatar);
}

/**
 * Sets a persona as the default one to be used for all new chats and unlocked existing chats
 * @param {string} avatarId The avatar id of the persona to set as the default
 * @param {object} [options] Optional arguments
 * @param {boolean} [options.quiet=false] If true, no confirmation popups will be shown
 * @returns {Promise<void>}
 */
async function toggleDefaultPersona(avatarId, { quiet = false } = {}) {
    if (!avatarId) {
        console.warn('No avatar id found');
        return;
    }

    const currentDefault = power_user.default_persona;

    if (personaStore.get(avatarId)?.name === undefined) {
        console.warn(`No persona name found for avatar ${avatarId}`);
        toastr.warning(t`You must bind a name to this persona before you can set it as the default.`, t`Persona Name Not Set`);
        return;
    }


    if (avatarId === currentDefault) {
        if (!quiet) {
            const confirm = await Popup.show.confirm(t`Are you sure you want to remove the default persona?`, personaStore.get(avatarId)?.name);
            if (!confirm) {
                console.debug('User cancelled removing default persona');
                return;
            }
        }

        console.log(`Removing default persona ${avatarId}`);
        if (power_user.persona_show_notifications && !isPersonaPanelOpen()) {
            toastr.info(t`This persona will no longer be used by default when you open a new chat.`, t`Default Persona Removed`);
        }
        delete power_user.default_persona;
    } else {
        if (!quiet) {
            const confirm = await Popup.show.confirm(t`Set Default Persona`,
                t`Are you sure you want to set \"${personaStore.get(avatarId)?.name}\" as the default persona?`
                + '<br /><br />'
                + t`This name and avatar will be used for all new chats, as well as existing chats where the user persona is not locked.`);
            if (!confirm) {
                console.debug('User cancelled setting default persona');
                return;
            }
        }

        power_user.default_persona = avatarId;
        if (power_user.persona_show_notifications && !isPersonaPanelOpen()) {
            toastr.success(t`Set to ${personaStore.get(avatarId)?.name}.This persona will be used by default when you open a new chat.`, t`Default Persona`);
        }
    }

    saveSettingsDebounced('power_user.default_persona');
    await getUserAvatars(true, avatarId);
    updatePersonaUIStates();
}

/**
 * Returns an object with 3 properties that describe the state of the given persona
 *
 * - default: Whether this persona is the default one for all new chats
 * - locked: An object containing the lock states
 *   - chat: Whether the persona is locked to the currently open chat
 *   - character: Whether the persona is locked to the currently open character or group
 * @param {string} avatarId - The avatar id of the persona to get the state for
 * @returns {PersonaState} An object describing the state of the given persona
 */
function getPersonaStates(avatarId) {
    const isDefaultPersona = power_user.default_persona === avatarId;
    const hasChatLock = chat_metadata.persona == avatarId;

    /** @type {PersonaConnection[]} */
    const connections = personaStore.get(avatarId)?.connections;
    const hasCharLock = !!connections?.some(c =>
        (!selected_group && c.type === 'character' && c.id === getCurrentCharacter()?.avatar)
        || (selected_group && c.type === 'group' && c.id === selected_group));

    return {
        avatarId: avatarId,
        default: isDefaultPersona,
        locked: {
            chat: hasChatLock,
            character: hasCharLock,
        },
    };
}

/**
 * Updates the UI to reflect the current states of all personas and the selected user's persona.
 * This includes updating class states on avatar containers to indicate default status, chat lock,
 * and character lock, as well as updating icons and labels in the persona management panel to reflect
 * the current state of the user's persona.
 * Additionally, it manages the display of temporary persona lock information.
 * @param {Object} [options={}] - Optional settings
 * @param {boolean} [options.navigateToCurrent=false] - Whether to navigate to the current persona in the persona list
 */

function updatePersonaUIStates({ navigateToCurrent = false } = {}) {
    if (navigateToCurrent) {
        navigateToAvatar(user_avatar);
    }

    // Update the persona list
    $('#user_avatar_block .avatar-container').each(function () {
        const avatarId = $(this).attr('data-avatar-id');
        const states = getPersonaStates(avatarId);
        $(this).toggleClass('default_persona', states.default);
        $(this).toggleClass('locked_to_chat', states.locked.chat);
        $(this).toggleClass('locked_to_character', states.locked.character);
        $(this).toggleClass('selected', avatarId === user_avatar);
    });

    // Buttons for the persona panel on the right
    const personaStates = getPersonaStates(user_avatar);

    $('#lock_persona_default').toggleClass('locked', personaStates.default);

    $('#lock_user_name').toggleClass('locked', personaStates.locked.chat);
    $('#lock_user_name i.icon').toggleClass('fa-lock', personaStates.locked.chat);
    $('#lock_user_name i.icon').toggleClass('fa-unlock', !personaStates.locked.chat);

    $('#lock_persona_to_char').toggleClass('locked', personaStates.locked.character);
    $('#lock_persona_to_char i.icon').toggleClass('fa-lock', personaStates.locked.character);
    $('#lock_persona_to_char i.icon').toggleClass('fa-unlock', !personaStates.locked.character);

    // Persona panel info block
    const { isTemporary, info } = getPersonaTemporaryLockInfo();
    if (isTemporary) {
        const messageContainer = document.createElement('div');
        const messageSpan = document.createElement('span');
        messageSpan.textContent = t`Temporary persona in use.`;
        messageContainer.appendChild(messageSpan);
        messageContainer.classList.add('flex-container', 'alignItemsBaseline');

        const infoIcon = document.createElement('i');
        infoIcon.classList.add('fa-solid', 'fa-circle-info', 'opacity50p');
        infoIcon.title = info;
        messageContainer.appendChild(infoIcon);

        // Set the info block content
        setInfoBlock('#persona_connections_info_block', messageContainer, 'hint');
    } else {
        // Clear the info block if no condition applies
        clearInfoBlock('#persona_connections_info_block');
    }
}

/**
 * @typedef {Object} PersonaLockInfo
 * @property {boolean} isTemporary - Whether the selected persona is temporary based on current locks.
 * @property {boolean} hasDifferentChatLock - True if the chat persona is set and differs from the user avatar.
 * @property {boolean} hasDifferentDefaultLock - True if the default persona is set and differs from the user avatar.
 * @property {string} info - Detailed information about the current, chat, and default personas.
 */

/**
 * Computes temporary lock information for the current persona.
 *
 * This function checks whether the currently selected persona is temporary by comparing
 * the chat persona and the default persona to the user avatar. If either is different,
 * the currently selected persona is considered temporary and a detailed message is generated.
 *
 * @returns {PersonaLockInfo} An object containing flags and a message describing the persona lock status.
 */
function getPersonaTemporaryLockInfo() {
    const hasDifferentChatLock = !!chat_metadata.persona && chat_metadata.persona !== user_avatar;
    const hasDifferentDefaultLock = power_user.default_persona && power_user.default_persona !== user_avatar;
    const isTemporary = hasDifferentChatLock || (!chat_metadata.persona && hasDifferentDefaultLock);
    const info = isTemporary ? t`A different persona is locked to this chat, or you have a different default persona set. The currently selected persona will only be temporary, and resets on reload. Consider locking this persona to the chat if you want to permanently use it.`
        + '\n\n'
        + t`Current Persona: ${personaStore.get(user_avatar)?.name}`
        + (hasDifferentChatLock ? '\n' + t`Chat persona: ${personaStore.get(chat_metadata.persona)?.name}` : '')
        + (hasDifferentDefaultLock ? '\n' + t`Default persona: ${personaStore.get(power_user.default_persona)?.name}` : '') : '';

    return {
        isTemporary: isTemporary,
        hasDifferentChatLock: hasDifferentChatLock,
        hasDifferentDefaultLock: hasDifferentDefaultLock,
        info: info,
    };
}

/**
 * Loads the appropriate persona for the current chat session based on locks (chat lock, char lock, default persona)
 *
 * @param {Object} [options={}] - Optional arguments
 * @param {boolean} [options.doRender=false] - Whether to render the persona immediately
 * @returns {Promise<boolean>} - A promise that resolves to a boolean indicating whether a persona was selected
 */
async function loadPersonaForCurrentChat({ doRender = false } = {}) {
    const open = getSelectionState().type === 'none' ? null : chatOpenCount();
    if (open === personaLastLoadedOpen) return;
    personaLastLoadedOpen = open;

    // Cache persona list to check if they exist
    const userAvatars = await getUserAvatars(doRender, '', takeChatOpenPart('personas'));

    // Check if the user avatar is set and exists in the list of user avatars
    if (userAvatars.length && !userAvatars.includes(user_avatar)) {
        console.log(`User avatar ${user_avatar} not found in user avatars list, pick the first available one`);
        await setUserAvatar(userAvatars[0], { toastPersonaNameChange: false, navigateToCurrent: true });
    }

    // Define a persona for this chat
    let chatPersona = '';

    /** @type {'chat' | 'character' | 'default' | null} */
    let connectType = null;

    // If persona is locked in chat metadata, select it
    if (chat_metadata.persona) {
        console.log(`Using locked persona ${chat_metadata.persona}`);
        chatPersona = chat_metadata.persona;

        // Verify it exists
        if (!userAvatars.includes(chatPersona)) {
            console.warn('Chat-locked persona avatar not found, unlocking persona');
            delete chat_metadata.persona;
            chatPersona = '';
        }
        if (chatPersona) connectType = 'chat';
    }

    // If the persona panel is open when the chat changes, this is likely because a character was selected from that panel.
    // In that case, we are not automatically switching persona - but need to make changes if there is any chat-bound connection
    /*
    if (isPersonaPanelOpen()) {
        if (chatPersona) {
            // If the chat-bound persona is the currently selected one, we can simply exit out
            if (chatPersona === user_avatar) {
                return false;
            }
            // Otherwise ask if we want to switch
            const autoLock = power_user.persona_auto_lock;
            const result = await Popup.show.confirm(t`Switch Persona?`,
                t`You have a connected persona for the current chat (${personaStore.get(chatPersona)?.name}). Do you want to stick to the current persona (${personaStore.get(user_avatar)?.name}) ${(autoLock ? t`and lock that to the chat` : '')}, or switch to ${personaStore.get(chatPersona)?.name} instead?`,
                { okButton: autoLock ? t`Keep and Lock` : t`Keep`, cancelButton: t`Switch` });
            if (result === POPUP_RESULT.AFFIRMATIVE) {
                if (autoLock) {
                    lockPersona('chat');
                }
                return false;
            }
        } else {
            // If we don't have a chat-bound persona, we simply return and keep the current one we have
            return false;
        }
    }
    */

    // Check if we have any persona connected to the current character
    if (!chatPersona) {
        const connectedPersonas = getConnectedPersonas();

        if (connectedPersonas.length > 0) {
            if (connectedPersonas.length === 1) {
                chatPersona = connectedPersonas[0];
            } else if (!power_user.persona_allow_multi_connections) {
                console.warn('More than one persona is connected to this character.Using the first available persona for this chat.');
                chatPersona = connectedPersonas[0];
            } else {
                chatPersona = await askForPersonaSelection(t`Select Persona`,
                    t`Multiple personas are connected to this character.\nSelect a persona to use for this chat.`,
                    connectedPersonas, { highlightPersonas: true, targetedChar: getCurrentConnectionObj() });
            }
        }

        if (chatPersona) connectType = 'character';
    }

    // Last check if default persona is set, select it
    if (!chatPersona && power_user.default_persona) {
        console.log(`Using default persona ${power_user.default_persona}`);
        chatPersona = power_user.default_persona;

        if (chatPersona) connectType = 'default';
    }

    // Whatever way we selected a persona, if it doesn't exist, unlock this chat
    if (chat_metadata.persona && !userAvatars.includes(chat_metadata.persona)) {
        console.warn('Persona avatar not found, unlocking persona');
        delete chat_metadata.persona;
    }

    // Default persona missing
    if (power_user.default_persona && !userAvatars.includes(power_user.default_persona)) {
        console.warn('Default persona avatar not found, clearing default persona');
        power_user.default_persona = null;
        saveSettingsDebounced('power_user.default_persona');
    }

    // Persona avatar found, select it
    if (chatPersona && user_avatar !== chatPersona) {
        const willAutoLock = power_user.persona_auto_lock && user_avatar !== chat_metadata.persona;
        await setUserAvatar(chatPersona, { toastPersonaNameChange: false, navigateToCurrent: true });

        if (power_user.persona_show_notifications) {
            let message = t`Auto-selected persona based on ${connectType} connection.<br />Your messages will now be sent as ${personaStore.get(chatPersona)?.name}.`;
            if (willAutoLock) {
                message += '<br /><br />' + t`Auto-locked this persona to current chat.`;
            }
            toastr.success(message, t`Persona Auto Selected`, { escapeHtml: false });
        }
    } else if (chatPersona && power_user.persona_auto_lock && !chat_metadata.persona) {
        await lockPersona('chat', { quiet: true });
    }

    updatePersonaUIStates();

    return !!chatPersona;
}

/**
 * Returns an array of persona keys that are connected to the given character key.
 * If the character key is not provided, it defaults to the currently selected group or character.
 * @param {string} [characterKey] - The character key to query
 * @returns {string[]} - An array of persona keys that are connected to the given character key
 */
function getConnectedPersonas(characterKey = undefined) {
    characterKey ??= selected_group || getCurrentCharacter()?.avatar;
    const connectedPersonas = Object.entries(personaStore.getAll())
        .filter(([_, { connections }]) => connections?.some(conn => conn.id === characterKey))
        .map(([key, _]) => key);
    return connectedPersonas;
}


/**
 * Shows a popup with all personas connected to the currently selected character or group.
 * In the popup, the user can select a persona to load for the current character or group, or shift-click to remove the connection.
 * @return {Promise<void>}
 */
async function showCharConnections() {
    let isRemoving = false;

    const connections = getConnectedPersonas();
    const message = t`The following personas are connected to the current character.\n\nClick on a persona to select it for the current character.\nShift + Click to unlink the persona from the character.`;
    const selectedPersona = await askForPersonaSelection(t`Persona Connections`, message, connections, {
        okButton: t`Ok`,
        highlightPersonas: true,
        targetedChar: getCurrentConnectionObj(),
        shiftClickHandler: (element, ev) => {
            const personaId = $(element).attr('data-pid');

            /** @type {PersonaConnection[]} */
            const connections = personaStore.get(personaId)?.connections;
            if (connections) {
                console.log(`Unlocking persona ${personaId} from current character ${name2}`);
                personaStore.update(personaId, {
                    connections: connections.filter(c => {
                        if (menu_type == 'group_edit' && c.type == 'group' && c.id == selected_group) return false;
                        else if (c.type == 'character' && c.id == getCurrentCharacter()?.avatar) return false;
                        return true;
                    }),
                });
                saveSettingsDebounced('power_user.persona_data');
                updatePersonaConnectionsAvatarList();
                if (power_user.persona_show_notifications) {
                    toastr.info(t`User persona ${personaStore.get(personaId)?.name} is now unlocked from the current character ${name2}.`, t`Persona unlocked`);
                }

                isRemoving = true;
                $('#char_connections_button').trigger('click');
            }
        },
    });

    // One of the persona was selected. So load it.
    if (!isRemoving && selectedPersona) {
        await setUserAvatar(selectedPersona, { toastPersonaNameChange: false });
        if (power_user.persona_show_notifications) {
            toastr.success(t`Selected persona ${personaStore.get(selectedPersona)?.name} for current chat.`, t`Connected Persona Selected`);
        }
    }
}

/**
 * Retrieves the current connection object based on whether the current chat is with a char or a group.
 *
 * @returns {PersonaConnection} An object representing the current connection
 */
function getCurrentConnectionObj() {
    if (selected_group)
        return { type: 'group', id: selected_group };
    if (getCurrentCharacter()?.avatar)
        return { type: 'character', id: getCurrentCharacter()?.avatar };
    return null;
}

function onBackupPersonas() {
    const timestamp = new Date().toISOString().split('T')[0].replace(/-/g, '');
    const filename = `personas_${timestamp}.json`;
    const data = JSON.stringify({
        'personas': power_user.personas,
        'persona_descriptions': power_user.persona_descriptions,
        'default_persona': power_user.default_persona,
    }, null, 2);

    const blob = new Blob([data], { type: 'application/json' });
    download(blob, filename, 'application/json');
}

async function onPersonasRestoreInput(e) {
    const file = e.target.files[0];

    if (!file) {
        console.debug('No file selected');
        return;
    }

    const data = await parseJsonFile(file);

    if (!data) {
        toastr.warning(t`Invalid file selected`, t`Persona Management`);
        console.debug('Invalid file selected');
        return;
    }

    if (!data.personas || !data.persona_descriptions || typeof data.personas !== 'object' || typeof data.persona_descriptions !== 'object') {
        toastr.warning(t`Invalid file format`, t`Persona Management`);
        console.debug('Invalid file selected');
        return;
    }

    const avatarsList = await getUserAvatars(false);
    const warnings = [];

    const alreadyExisted = new Set(Object.keys(personaStore.getAll()));

    for (const [key, name] of Object.entries(data.personas)) {
        if (alreadyExisted.has(key)) {
            warnings.push(`Persona "${key}" (${name}) already exists, skipping`);
            continue;
        }

        const description = data.persona_descriptions[key];
        personaStore.create(key, {
            name,
            description: description?.description ?? '',
            position: description?.position ?? persona_description_positions.IN_PROMPT,
            depth: description?.depth ?? DEFAULT_DEPTH,
            role: description?.role ?? DEFAULT_ROLE,
            lorebook: description?.lorebook ?? '',
            title: description?.title ?? '',
            connections: description?.connections ?? [],
        });

        // If the avatar is missing, upload it
        if (!avatarsList.includes(key)) {
            warnings.push(`Persona image "${key}" (${name}) is missing, uploading default avatar`);
            await uploadUserAvatar(default_user_avatar, key);
        }
    }

    for (const key of Object.keys(data.persona_descriptions)) {
        if (!(key in data.personas)) {
            warnings.push(`Persona for "${key}" does not exist, skipping`);
        }
    }

    if (data.default_persona) {
        if (personaStore.has(data.default_persona)) {
            power_user.default_persona = data.default_persona;
        } else {
            warnings.push(`Default persona "${data.default_persona}" does not exist, skipping`);
        }
    }

    if (warnings.length) {
        toastr.success(t`Personas restored with warnings. Check console for details.`, t`Persona Management`);
        console.warn(`PERSONA RESTORE REPORT\n====================\n${warnings.join('\n')}`);
    }

    await getUserAvatars();
    setPersonaDescription();
    saveSettingsDebounced('power_user.persona_data', 'power_user.default_persona');
    $('#personas_restore_input').val('');
}

/**
 * Synchronizes user-sent messages in the chat to the current persona.
 * @returns {Promise<void>}
 */
async function syncUserNameToPersona() {
    const confirmation = await Popup.show.confirm(t`Are you sure?`, t`All user-sent messages in this chat will be attributed to ${name1}.`);
    if (!confirmation) {
        return;
    }

    const changed = [];
    for (let i = 0; i <= chat.length - 1; i++) {
        const mes = chat[i];
        if (mes?.is_user) {
            updateMessage(i, { name: name1, ...personaAvatar(user_avatar) });
            changed.push(i);
        }
    }

    await chatOpEditMany(changed).catch(error =>
        console.error('Could not attribute those messages to this persona:', error));
    await reloadCurrentChat();
}

/**
 * Duplicates a persona.
 * @param {string} avatarId Source persona avatar id
 * @returns {Promise<string>} The avatar id of the new persona, or empty string on failure/cancellation
 */
async function duplicatePersona(avatarId) {
    const personaName = personaStore.get(avatarId)?.name;

    if (!personaName) {
        toastr.warning(t`Chosen avatar is not a persona`, t`Persona Management`);
        return '';
    }

    const confirm = await Popup.show.confirm(t`Are you sure you want to duplicate this persona?`, personaName);

    if (!confirm) {
        console.debug('User cancelled duplicating persona');
        return '';
    }

    const descriptor = personaStore.get(avatarId);
    const newAvatarId = await uploadUserAvatar(getUserAvatar(avatarId));

    personaStore.create(newAvatarId, {
        name: personaName,
        description: descriptor?.description ?? '',
        position: descriptor?.position ?? persona_description_positions.IN_PROMPT,
        depth: descriptor?.depth ?? DEFAULT_DEPTH,
        role: descriptor?.role ?? DEFAULT_ROLE,
        lorebook: descriptor?.lorebook ?? '',
        title: descriptor?.title ?? '',
        connections: [],
    });

    await getUserAvatars(true, newAvatarId);
    saveSettingsDebounced('power_user.persona_data');

    return newAvatarId;
}

/**
 * If a current user avatar is not bound to persona, bind it.
 */
async function migrateNonPersonaUser() {
    if (personaStore.has(user_avatar)) {
        return;
    }

    await initPersona(user_avatar, name1, '', '');
    setPersonaDescription();
    await getUserAvatars(true, user_avatar);
}

/**
 * Initializes the persona management and all its functionality.
 * This is called during the initialization of the page.
 */
export async function initPersonas() {
    registerPersonaListRedraw();
    $('#persona-management-button .drawer-toggle').one('click', () => {
        migrateNonPersonaUser().catch(err => console.error('Failed to migrate non-persona user on persona panel open:', err));
    });
    $('#persona_delete_button').on('click', deleteUserAvatar);
    $('#lock_persona_default').on('click', () => togglePersonaLock('default'));
    $('#lock_user_name').on('click', () => togglePersonaLock('chat'));
    $('#lock_persona_to_char').on('click', () => togglePersonaLock('character'));
    $('#create_dummy_persona').on('click', createDummyPersona);
    $('#persona_description').on('input', onPersonaDescriptionInput);
    $('#persona_description_position').on('input', onPersonaDescriptionPositionInput);
    $('#persona_depth_value').on('input', onPersonaDescriptionDepthValueInput);
    $('#persona_depth_role').on('input', onPersonaDescriptionDepthRoleInput);
    $('#persona_lore_button').on('click', onPersonaLoreButtonClick);
    addLongPressEvent('#persona_lore_button', function () {
        onPersonaLoreButtonClick({ shiftKey: true, altKey: false });
    });
    $('#persona-management-dropdown').on('change', async function () {
        const target = $(this).find(':selected').attr('id');
        $(this).prop('selectedIndex', 0);
        switch (target) {
            case 'persona_lorebook_link':
                await onPersonaLoreButtonClick({ shiftKey: true, altKey: false });
                break;
        }
    });
    $('#personas_backup').on('click', onBackupPersonas);
    $('#personas_restore').on('click', () => $('#personas_restore_input').trigger('click'));
    $('#personas_restore_input').on('change', onPersonasRestoreInput);
    $('#persona_sort_order').val(power_user.persona_sort_order).on('input', function () {
        const value = String($(this).val());
        // Save sort order, but do not save search sorting, as this is a temporary sorting option
        if (value !== 'search') power_user.persona_sort_order = value;
        getUserAvatars(true, user_avatar);
        saveSettingsDebounced('power_user.persona_sort_order');
    });
    $('#persona_grid_toggle').on('click', () => {
        const state = viewStorage.getItem(GRID_STORAGE_KEY) === 'true';
        viewStorage.setItem(GRID_STORAGE_KEY, String(!state));
        switchPersonaGridView();
    });

    const debouncedPersonaSearch = debounce((searchQuery) => {
        personasFilter.setFilterData(FILTER_TYPES.PERSONA_SEARCH, searchQuery);
    });

    $('#persona_search_bar').on('input', function () {
        const searchQuery = String($(this).val());
        debouncedPersonaSearch(searchQuery);
    });

    $('#sync_name_button').on('click', async () => await syncUserNameToPersona());
    $('#avatar_upload_file').on('change', changeUserAvatar);

    $(document).on('click', '#user_avatar_block .avatar-container', async function () {
        const imgfile = $(this).attr('data-avatar-id');
        await setUserAvatar(imgfile);
    });

    $('#persona_rename_button').on('click', () => renamePersona(user_avatar));

    $(document).on('click', '#user_avatar_block .avatar_upload', function () {
        $('#avatar_upload_overwrite').val('');
        $('#avatar_upload_file').trigger('click');
    });

    $('#persona_duplicate_button').on('click', () => duplicatePersona(user_avatar));

    $('#persona_crop_button').on('click', () => adjustPersonaCrop(user_avatar));

    $('#persona_set_image_button').on('click', function () {
        if (!user_avatar) {
            console.log('no imgfile');
            return;
        }

        $('#avatar_upload_overwrite').val(user_avatar);
        $('#avatar_upload_file').trigger('click');
    });

    $('#char_connections_button').on('click', showCharConnections);

    eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, (target) => {
        if (target === 'convert_to_persona') {
            convertCharacterToPersona();
        }
    });
    eventSource.on(event_types.CHAT_CHANGED, updatePersonaUIStates);
    eventSource.on(event_types.CHAT_CHANGED, loadPersonaForCurrentChat);
    switchPersonaGridView();
}
