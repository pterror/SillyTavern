import { displayedThumbnail } from './displayed-thumbnail.js';
import {
    default_user_avatar,
    getCurrentCharacter,
    replaceDisplayedImage,
    reloadCurrentChat,
    updateMessage,
    chatOpEditMany,
} from '../script.js';
import { default_user_name, name1, setName1Raw } from './app-selection-state.js';
import { chat } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { characterRepository } from './character-repository.js';
import { eventSource, event_types } from './events.js';
import { escapeHtml } from './utils.js';
import { POPUP_RESULT, POPUP_TYPE, Popup, callGenericPopup } from './popup.js';
import { t } from './i18n.js';
import { setNameStyles } from './names.js';
import { PERSONA_NAME_STYLES } from './name-scopes.js';
import { newUi, newUiStarted, onceStarted } from './new-ui-page.js';
import { personaInUseChanged } from './macro-values.js';

const USER_AVATAR_PATH = 'User Avatars/';

/** The persona the chat tab's settings put in use (`personas.inUse`), which its messages are sent as. */
export let user_avatar = '';

/**
 * Returns the URL of the avatar for the given user avatar Id.
 * @param {string} avatarImg User avatar Id
 * @returns {string} User avatar URL
 */
export function getUserAvatar(avatarImg) {
    return `${USER_AVATAR_PATH}${avatarImg}`;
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
 * Whether `avatar` is a persona's.
 * @param {string} avatar
 */
export const isPersona = avatar => newUiStarted() && newUi().personas.isPersona(avatar);

/**
 * Reads the personas' images, which the chat's messages are drawn with.
 * @returns {Promise<void>}
 */
async function loadPersonaImages() {
    const response = await fetch('/api/avatars/get', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
    });
    if (!response.ok) throw new Error(`Failed to read the personas' images: ${response.statusText}`);
    /** @type {{ thumbnails?: Record<string, string>, thumbnails_still?: Record<string, string>, refs?: Record<string, string>, things?: Record<string, string>, nameStyles?: import('@st/protocol/name-styles').NameStyles }} */
    const data = await response.json();
    for (const [avatar, thumbnail] of Object.entries(data.thumbnails ?? {})) {
        rememberPersonaThumbnail(avatar, thumbnail, data.thumbnails_still?.[avatar]);
    }
    for (const [avatar, ref] of Object.entries(data.refs ?? {})) personaRefs.set(avatar, ref);
    personaThings.clear();
    for (const [avatar, thing] of Object.entries(data.things ?? {})) personaThings.set(avatar, thing);
    if (data.nameStyles) setNameStyles(PERSONA_NAME_STYLES, data.nameStyles);
}

/**
 * Takes personas another tab or this one changed, as the library's change feed reported them: their images.
 * @param {Set<string>} upserted
 * @param {Set<string>} deleted
 */
export async function takePersonaChanges(upserted, deleted) {
    if (upserted.size === 0 && deleted.size === 0) return;
    await loadPersonaImages();
    reloadUserAvatar();
}

/**
 * Takes the persona the chat tab's settings put in use.
 * @param {{ avatar: string | null, name: string | null } | undefined} inUse
 */
function takeInUse(inUse) {
    if (!inUse) return;
    const avatar = inUse.avatar ?? '';
    const name = inUse.name ?? default_user_name;
    if (avatar === user_avatar && name === name1) return;
    user_avatar = avatar;
    setName1Raw(name);
    reloadUserAvatar();
    if (avatar !== '' && !personaThumbnails.has(avatar)) {
        loadPersonaImages().then(reloadUserAvatar, error => console.error('Could not read the personas\' images:', error));
    }
    $('.zoomed_avatar[forchar]').remove();
    personaInUseChanged();
}

/**
 * Attributes every user message of the open chat to the persona in use.
 * @returns {Promise<void>}
 */
export async function attributeMessagesToPersona() {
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
 * Makes a persona of a character's: its image and name, with its description, swapping its `{{char}}` and `{{user}}`
 * macros if `swap` says to.
 * @param {string} avatar the character's
 * @param {string} description
 * @param {boolean} swap
 * @returns {Promise<string | null>} why it couldn't, or null
 */
async function personaOfCharacter(avatar, description, swap) {
    const swapped = swap
        ? description.replace(/{{char}}/gi, '{{personaChar}}').replace(/{{user}}/gi, '{{personaUser}}')
            .replace(/{{personaUser}}/gi, '{{char}}').replace(/{{personaChar}}/gi, '{{user}}')
        : description;
    const made = await newUi().personas.fromCharacter(avatar, swapped);
    return made.ok ? null : made.error;
}

/** @param {string} description */
const hasNameMacros = description => description.includes('{{char}}') || description.includes('{{user}}');

/**
 * @param {string | undefined} [avatar] the character's
 * @returns {Promise<boolean>}
 */
export async function convertCharacterToPersona(avatar = getCurrentCharacter()?.avatar) {
    const character = avatar ? await characterRepository.full(avatar) : undefined;
    if (!avatar || !character) {
        console.log('No avatar found for this character');
        return false;
    }

    const name = character.name;
    const description = String(character.description ?? '');

    if (isPersona(`${name} (Persona).png`)) {
        const confirm = await Popup.show.confirm(t`Overwrite Existing Persona`, t`This character exists as a persona already. Do you want to overwrite it?`);
        if (!confirm) {
            console.log('User cancelled the overwrite of the persona');
            return false;
        }
    }

    const swap = hasNameMacros(description)
        && Boolean(await Popup.show.confirm(t`Persona Description Macros`, t`This character has a description that uses <code>{{char}}</code> or <code>{{user}}</code> macros. Do you want to swap them in the persona description?`));

    const rejected = await personaOfCharacter(avatar, description, swap);
    if (rejected !== null) {
        toastr.error(rejected);
        return false;
    }
    toastr.success(t`You can now pick ${name} as a persona in the Persona Management menu.`, t`Persona Created`);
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
 * Makes personas of the characters, in batches, asking before overwriting one made before or swapping name macros.
 * @param {AsyncIterable<string[]> | Iterable<string[]>} avatarBatches
 * @param {(seen: number) => void} [onProgress]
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
    const finish = (/** @type {boolean} */ cancelled) => ({ converted, skipped, failed, cancelled });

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
            const description = String(character.description ?? '');

            if (isPersona(`${name} (Persona).png`)) {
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

            let swap = false;
            if (hasNameMacros(description)) {
                swap = swapAll ?? false;
                if (swapAll === null) {
                    const answer = await askForOneOfMany(t`Persona Description Macros`,
                        t`${name}'s description uses {{char}} or {{user}}. Swap them in the persona description?`,
                        t`Swap`, t`Keep as is`, t`Swap all`, t`Keep all as is`);
                    if (answer === 'cancel') return finish(true);
                    if (answer === 'yesAll') swapAll = true;
                    if (answer === 'noAll') swapAll = false;
                    swap = answer === 'yes' || answer === 'yesAll';
                }
            }

            if (await personaOfCharacter(avatar, description, swap) !== null) {
                failed.push(name);
                continue;
            }
            converted++;
        }
        onProgress?.(seen);
    }
    return finish(false);
}

/**
 * Follows the persona the chat tab's settings put in use, and reads the personas' images.
 * @returns {Promise<void>}
 */
export async function initPersonas() {
    onceStarted(page => page.personas.followInUse(takeInUse));
    eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, (target) => {
        if (target === 'convert_to_persona') {
            convertCharacterToPersona();
        }
    });
    await loadPersonaImages();
}
