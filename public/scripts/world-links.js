import { getCurrentChatDetails } from '../script.js';
import { chat_metadata } from './chat-state.js';
import { characterBasename } from './character-filename.js';
import { t } from './i18n.js';
import { saveMetadata } from './metadata-store.js';
import { newUi, newUiStarted } from './new-ui-page.js';
import { callGenericPopup, POPUP_TYPE } from './popup.js';
import { getRequestHeaders } from './request-headers.js';
import { renderTemplateAsync } from './templates.js';
import { normalizeArray } from './utils.js';

/**
 * Character, chat and persona world links for the old page. The world list and world editing belong to the
 * worldbuilding page (`newUi().worldbuilding`); `openWorld` shows a world there.
 */

const METADATA_KEY = 'world_info';

/** @type {{ name: string, extraBooks: string[] }[]} */
let charLore = [];

/**
 * @returns {import('/ui/entry.js').NewUi['worldbuilding'] | null}
 */
function page() {
    return newUiStarted() ? newUi().worldbuilding : null;
}

/**
 * Null until the worldbuilding page has loaded the list.
 * @returns {{ id: string, name: string, entries: number, isGlobal: boolean }[] | null}
 */
export function worlds() {
    return page()?.worlds() ?? null;
}

/**
 * @returns {string[]}
 */
export function worldNames() {
    return worlds()?.map(world => world.name) ?? [];
}

/**
 * True for any name until the list loads, so nothing is marked missing prematurely.
 * @param {string} name
 * @returns {boolean}
 */
function worldKnown(name) {
    const known = worlds();
    return known === null || known.some(world => world.name === name);
}

/**
 * @param {string} name
 */
export function openWorld(name) {
    page()?.openWorld(name);
}

/**
 * @param {string} thing The character's entity id.
 */
export function openCharacterBook(thing) {
    page()?.openCharacterBook(thing);
}

/**
 * @param {File} file
 */
export function importWorld(file) {
    page()?.importWorld(file);
}

/**
 * @param {Record<string, any>} settings `world_info_settings` from the settings response.
 */
export function takeCharLore(settings) {
    const storedCharLore = settings?.world_info?.charLore;
    charLore = Array.isArray(storedCharLore) ? storedCharLore.filter(e => typeof e?.name === 'string' && Array.isArray(e.extraBooks)) : [];
}

/**
 * @param {string | undefined} fileName The character's file name, without its extension.
 * @returns {string[]}
 */
export function extraBooksOf(fileName) {
    return charLore.find(e => e.name === fileName)?.extraBooks ?? [];
}

/**
 * Caches a character's additional books from a server response.
 * @param {string} fileName The character's file name, without its extension.
 * @param {string[]} extraBooks
 */
export function takeAuxBooks(fileName, extraBooks) {
    charLore = charLore.filter(e => e.name !== fileName);
    if (extraBooks.length) charLore.push({ name: fileName, extraBooks });
}

/**
 * @param {{ id: string, avatar: string }} character
 * @param {'add'|'set'|'remove'} op
 * @param {string[]} books
 * @returns {Promise<boolean>}
 */
export async function sendAuxBooksOp({ id, avatar }, op, books) {
    try {
        const response = await fetch('/api/worldinfo/additional-books', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ character: id, op, books }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            toastr.error(data?.error || t`Failed to update additional lorebooks`);
            return false;
        }
        const { extraBooks } = await response.json();
        takeAuxBooks(characterBasename(avatar), extraBooks);
        return true;
    } catch (error) {
        console.error('Failed to update additional lorebooks', error);
        toastr.error(t`Failed to update additional lorebooks`);
        return false;
    }
}


/**
 * @param {string} name A world's name, or '' for none.
 */
export async function setChatWorld(name) {
    if (name) chat_metadata[METADATA_KEY] = name;
    else delete chat_metadata[METADATA_KEY];
    await saveMetadata();
}

/**
 * Opens the world linked to the open chat, or, with Shift/Alt or when none is linked, a popup to pick one. A pick is
 * discarded if the chat changed after the popup opened.
 * @param {{ shiftKey?: boolean, altKey?: boolean }} [modifiers]
 */
export async function openChatLore({ shiftKey = false, altKey = false } = {}) {
    const metadata = chat_metadata;
    const selectedName = metadata[METADATA_KEY];
    if (selectedName && worldKnown(selectedName) && !shiftKey && !altKey) {
        openWorld(selectedName);
        return;
    }
    const template = $(await renderTemplateAsync('chatLorebook'));
    if (chat_metadata !== metadata) return;
    const worldSelect = template.find('select');
    template.find('.chat_name').text(getCurrentChatDetails().characterName);
    for (const worldName of worldNames()) {
        worldSelect.append(new Option(worldName, worldName, false, selectedName === worldName));
    }
    worldSelect.on('change', function () {
        if (chat_metadata !== metadata) {
            toastr.warning(t`The chat this lore was picked for is no longer open; it wasn't linked.`);
            return;
        }
        void setChatWorld(String($(this).val() ?? ''));
    });
    await callGenericPopup(template, POPUP_TYPE.TEXT);
}

/**
 * Applies a world rename or deletion to the links held client-side; the server has already updated the stored ones.
 * @param {string} from
 * @param {string} to '' when the world was deleted.
 */
function followWorld(from, to) {
    const renamed = (/** @type {string[]} */ books) => normalizeArray(books.map(book => (book === from ? to : book)).filter(Boolean));
    if (chat_metadata[METADATA_KEY] === from) {
        if (to) chat_metadata[METADATA_KEY] = to;
        else delete chat_metadata[METADATA_KEY];
    }
    charLore = charLore.map(e => ({ ...e, extraBooks: renamed(e.extraBooks) })).filter(e => e.extraBooks.length);
}

/** @type {Map<string, string> | null} */
let namesById = null;

function takeWorlds() {
    const known = worlds();
    if (known === null) return;
    const now = new Map(known.map(world => [world.id, world.name]));
    for (const [id, name] of namesById ?? []) {
        const next = now.get(id) ?? '';
        if (next !== name) followWorld(name, next);
    }
    namesById = now;
}

export function initWorldLinks() {
    page()?.watchWorlds(takeWorlds);
    takeWorlds();
}
