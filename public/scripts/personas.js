import { displayedThumbnail } from './displayed-thumbnail.js';
import { default_user_avatar, getCurrentCharacter, replaceDisplayedImage } from '../script.js';
import { default_user_name, name1, setName1Raw } from './app-selection-state.js';
import { getRequestHeaders } from './request-headers.js';
import { characterRepository } from './character-repository.js';
import { eventSource, event_types } from './events.js';
import { escapeHtml } from './utils.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup.js';
import { t } from './i18n.js';
import { newUi, onceStarted } from './new-ui-page.js';
import { personaInUseChanged } from './macro-values.js';

/** Id of the character the user plays in this tab (`personas.inUse`), '' for none; user messages are sent as it. */
export let user_avatar = '';

/** @type {Character | undefined} the row of `user_avatar`, once read */
let played;

/**
 * @param {string | null | undefined} id
 * @returns {string | undefined} what its name style is stored under
 */
export const personaThing = id => id || undefined;

/**
 * @param {string | undefined | null} id
 * @returns {string} the default picture for anyone but the character the user plays
 */
export function personaThumbnail(id) {
    const own = id && played?.id === id ? displayedThumbnail(played.thumbnail, played.thumbnail_still) : undefined;
    return own ?? default_user_avatar;
}

/**
 * @param {string | undefined | null} id
 * @returns {{ force_avatar: string, force_avatar_url: string | undefined }}
 */
export function personaAvatar(id) {
    const own = id && played?.id === id ? played.thumbnail : undefined;
    return { force_avatar: default_user_avatar, force_avatar_url: own ?? undefined };
}

/** @param {string} id */
export const isPersona = id => id !== '' && id === user_avatar;

/**
 * Applies a change of `personas.inUse` to `user_avatar` and `name1`.
 * @param {{ character: string | null, name: string | null, missing: boolean }} inUse
 */
async function takeInUse(inUse) {
    const id = inUse.missing ? '' : inUse.character ?? '';
    const name = inUse.name ?? default_user_name;
    if (id !== user_avatar || name !== name1) {
        user_avatar = id;
        setName1Raw(name);
        personaInUseChanged();
    }
    const before = personaThumbnail(id);
    const row = id === '' ? undefined : await characterRepository.get(id);
    if (user_avatar !== id) return;
    played = row;
    replaceDisplayedImage(before, personaThumbnail(id));
}

/**
 * @param {string} path
 * @param {object} body
 */
async function post(path, body) {
    const response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${path} responded ${response.status}`);
    return response;
}

/** @param {string} description */
const swapNames = description => description.replace(/{{(char|user)}}/gi, (_, name) => (name.toLowerCase() === 'char' ? '{{user}}' : '{{char}}'));

/** @param {string} description */
const hasNameMacros = description => /{{(char|user)}}/i.test(description);

/**
 * Puts a character in the Personas list too, or, as it is written to be talked to, a copy with its names swapped.
 * @param {Character} character
 * @param {boolean} swap whether to list a copy whose description has `{{char}}` and `{{user}}` swapped
 * @returns {Promise<string | null>} why it isn't there, or null
 */
async function putInPersonas(character, swap) {
    if (!swap) return newUi().listCharacter(character.id, [...new Set([...character.lists, 'personas'])]);
    const { character: copy } = await (await post('/api/characters/duplicate', { character: character.id })).json();
    const description = swapNames(String(character.description ?? ''));
    await post('/api/characters/merge-attributes', { character: copy, description, data: { description } });
    return newUi().listCharacter(copy, ['personas']);
}

/**
 * @param {string} title
 * @param {string} text
 * @param {[string, number][]} answers
 * @returns {Promise<number>} the chosen answer's result, or another if it was closed
 */
async function askForOne(title, text, answers) {
    const content = `<h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>`;
    return callGenericPopup(content, POPUP_TYPE.TEXT, '', {
        okButton: false,
        cancelButton: t`Cancel`,
        customButtons: answers.map(([label, result]) => ({ text: label, result })),
    });
}

const COPY = POPUP_RESULT.CUSTOM1, AS_IS = POPUP_RESULT.CUSTOM2, COPY_ALL = POPUP_RESULT.CUSTOM3, ALL_AS_IS = POPUP_RESULT.CUSTOM4;

/**
 * Puts characters in the Personas list, asking what to do with those whose description names {{char}} or {{user}}.
 * @param {AsyncIterable<string[]> | Iterable<string[]>} batches of ids
 * @param {{ many?: boolean, onProgress?: (seen: number) => void }} [options] `many`: offer answers for all that follow
 * @returns {Promise<{ listed: number, already: number, failed: string[], cancelled: boolean }>} `failed`: names
 */
export async function listAsPersonas(batches, { many = true, onProgress } = {}) {
    /** @type {boolean | null} */
    let swapAll = null;
    let listed = 0;
    let already = 0;
    let seen = 0;
    /** @type {string[]} */
    const failed = [];
    for await (const ids of batches) {
        const found = await characterRepository.readFull(ids);
        for (const id of ids) {
            seen++;
            const character = found.get(id);
            if (!character || character.damaged) {
                failed.push(character?.name ?? id);
                continue;
            }
            if (character.lists.includes('personas')) {
                already++;
                continue;
            }
            let swap = false;
            if (hasNameMacros(String(character.description ?? ''))) {
                if (swapAll === null) {
                    const answer = await askForOne(t`Put ${character.name} in Personas`,
                        t`The description says {{char}} or {{user}}. When you play ${character.name}, {{user}} is ${character.name} and {{char}} is whom you talk to.`,
                        [[t`Put in a copy with the two swapped`, COPY], [t`Put it in as it is`, AS_IS],
                            ...(many ? /** @type {[string, number][]} */ ([[t`Copies for all`, COPY_ALL], [t`All as they are`, ALL_AS_IS]]) : [])]);
                    if (![COPY, AS_IS, COPY_ALL, ALL_AS_IS].includes(answer)) return { listed, already, failed, cancelled: true };
                    if (answer === COPY_ALL) swapAll = true;
                    if (answer === ALL_AS_IS) swapAll = false;
                    swap = answer === COPY || answer === COPY_ALL;
                } else swap = swapAll;
            }
            const failure = await putInPersonas(character, swap).catch(String);
            if (failure === null) listed++;
            else failed.push(character.name);
        }
        onProgress?.(seen);
    }
    return { listed, already, failed, cancelled: false };
}

/**
 * @param {string | undefined} [id] default: the selected character
 */
export async function convertCharacterToPersona(id = getCurrentCharacter()?.id) {
    if (!id) return;
    const { listed, already, failed } = await listAsPersonas([[id]], { many: false });
    if (listed > 0) toastr.success(t`You can pick it on the Personas page.`, t`It is in Personas now`);
    if (already > 0) toastr.info(t`It is in Personas already.`);
    if (failed.length > 0) toastr.error(t`It could not be put in Personas.`);
}

export function initPersonas() {
    onceStarted(page => page.personas.followInUse(inUse => void takeInUse(inUse)));
    eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, (target) => {
        if (target === 'convert_to_persona') void convertCharacterToPersona();
    });
}
