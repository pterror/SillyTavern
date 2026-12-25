import { viewHandle } from './view-state.js';
import { adjustCrop } from './popup.js';
import { newUi } from './new-ui-page.js';
import {
    adjustCharacterCrop, characterFieldBaseline, characterThumbnail, createNewCharacter, default_avatar, deleteCharacters,
    duplicateCharacter, openCharacterSource, removeCharacterAvatar, renameCharacter, replaceCharacter,
    saveCharacterField, uploadCharacterAvatar,
} from '../script.js';
import { characterSaved, getCharacterSource, getOneCharacter } from './character-list.js';
import { characterBasename } from './character-filename.js';
import { cacheCharacter, charactersStore, retainCachedCharacters } from './character-store.js';
import { convertCharacterToPersona } from './personas.js';
import { openGlobalStylesPreferenceDialog } from './chats.js';
import { applyTagsOnCharacterSelect, characterTagsOf, newCharacterTagsOf } from './tags.js';
import { extraBooksOf, openWorld, sendAuxBooksOp, worldNames } from './world-links.js';
import { getBase64Async, isValidUrl } from './utils.js';
import { main_api, max_context } from './generation-params.js';
import { oai_settings } from './chat-completion-settings.js';
import { getTokenizerState } from './tokenizers.js';
import { getRequestHeaders } from './request-headers.js';
import { t } from './i18n.js';

// Legacy-page implementation of StartOptions['characterEditor'] for packages/features/character-editor: per-session
// field tab state and the actions on a character, which the Personas page uses too. Characters are named by id.

/** @typedef {import('/ui/entry.js').StartOptions['characterEditor']} CharacterEditorOldPage */

/**
 * Field tab listeners by session. Needed alongside view.watch('tab'), which only fires for server-resolved values,
 * because the tab is also set locally (e.g. `open` on a greeting).
 * @type {Map<string, Set<(tab: unknown) => void>>}
 */
const fieldTabWatchers = new Map();

/** @type {CharacterEditorOldPage} */
export const characterEditorPage = {
    fieldTab(session) {
        const view = viewHandle('char_info', { session });
        const local = fieldTabWatchers.get(session) ?? new Set();
        fieldTabWatchers.set(session, local);
        return {
            get: () => view.get('tab'),
            set(tab) {
                view.set('tab', tab);
                for (const take of local) take(tab);
            },
            watch(take) {
                local.add(take);
                const stop = view.watch('tab', take);
                return () => {
                    local.delete(take);
                    stop();
                    if (local.size === 0) fieldTabWatchers.delete(session);
                };
            },
            refresh: () => view.refresh(),
        };
    },
    openGreetings: (character, name) => newUi().swipes.openGreetings(character, name),
    hold(character, ready) {
        const release = hold(character);
        void loaded(character).then(() => {
            applyTagsOnCharacterSelect();
            ready();
        });
        return release;
    },
    tags(character, show) {
        const list = characterTagsOf(character, show);
        return { ...list, input: { ...list.input, choose: name => held(character, () => list.input.choose(name)) } };
    },
    newTags: newCharacterTagsOf,
    contextSize: () => (main_api === 'openai' ? oai_settings.openai_max_context : max_context),
    async cardCounts(character) {
        const body = JSON.stringify({ state: getTokenizerState(), displayed_card: character });
        const response = await fetch('/api/tokenizers/current/tokenizer', { method: 'POST', headers: getRequestHeaders(), body });
        if (!response.ok) return null;
        const counted = (await response.json()).card_token_counts;
        return counted?.character === character && Array.isArray(counted.counts) ? counted.counts : null;
    },
    actions: {
        async favorite(id, fav) {
            const response = await fetch('/api/characters/fav', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ id, fav }) });
            if (!response.ok) {
                toastr.error(t`The favorite was not saved.`);
                return;
            }
            const character = await loaded(id);
            if (!character) return;
            character.fav = fav;
            if (character.data?.extensions) character.data.extensions.fav = fav;
            await characterSaved(character);
        },
        rename: (id, name) => held(id, async () => {
            await renameCharacter(name, { character: id });
        }),
        remove: character => deleteCharacters([character]),
        async exportCard(id, format) {
            const response = await fetch('/api/characters/export', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ format, character: id }) });
            if (!response.ok) {
                toastr.error(t`The character was not exported.`);
                return;
            }
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement('a');
            link.href = url;
            link.download = `${(await loaded(id))?.name || t`character`}.${format}`;
            link.click();
            URL.revokeObjectURL(url);
        },
        async duplicate(character) {
            await duplicateCharacter({ character, silent: true });
        },
        toPersona: convertCharacterToPersona,
        openSource: async id => openCharacterSource(await loaded(id)),
        async hasSource(id) {
            const source = getCharacterSource(await loaded(id));
            return Boolean(source) && isValidUrl(source);
        },
        replace: id => held(id, () => replaceCharacter(id)),
        globalStyles: id => held(id, () => openGlobalStylesPreferenceDialog(id)),
        async nameStyle(id) {
            void newUi().nameStyles.open(id).then(error => { if (error !== null) toastr.warning(error); });
        },
        async uploadAvatar(id) {
            const file = await pickImage();
            if (!file) return;
            await held(id, async () => {
                if (await uploadCharacterAvatar(id, file)) await adjustCharacterCrop(id);
            });
        },
        cropAvatar: id => held(id, () => adjustCharacterCrop(id)),
        removeAvatar: id => held(id, () => removeCharacterAvatar(id)),
        picture: id => ({ images: [{ url: characterThumbnail(id), still: null }], collage: false }),
        worldNames,
        extraBooks: id => extraBooksOf(characterBasename(charactersStore.get(id)?.avatar ?? '')),
        linkWorld: (id, name) => held(id, async () => {
            if (!await getOneCharacter(id)) return;
            await saveCharacterField(id, '#character_world', name ?? '', characterFieldBaseline(charactersStore.get(id), '#character_world'));
        }),
        linkExtraBooks: (id, books) => held(id, async (character) => {
            await sendAuxBooksOp(character, 'set', books);
        }),
        openWorld,
    },
    newCharacter: {
        async pickImage() {
            const file = await pickImage();
            return file ? getBase64Async(file) : null;
        },
        crop: (image, crop) => adjustCrop(image, crop),
        // Getter because of the circular import with script.js: default_avatar is undefined at module init.
        get defaultImage() { return default_avatar; },
        create: made => createNewCharacter(made),
        async talk(character) {
            const failure = await newUi().characterActions('character.newChat', character);
            if (failure !== null) toastr.error(failure);
        },
    },
};

/** @type {Map<string, number>} Character id -> its open editor pages and running actions, which use the cached copy. */
const holds = new Map();
retainCachedCharacters(() => holds.keys());

/**
 * Keeps a character cached.
 * @param {string} id
 * @returns {() => void} lets it go
 */
function hold(id) {
    holds.set(id, (holds.get(id) ?? 0) + 1);
    return () => {
        const count = (holds.get(id) ?? 1) - 1;
        if (count > 0) holds.set(id, count);
        else holds.delete(id);
    };
}

/**
 * Runs `act` while the character is cached.
 * @param {string} id
 * @param {(character: Character) => Promise<void>} act
 */
async function held(id, act) {
    const release = hold(id);
    try {
        const character = await loaded(id);
        if (character) await act(character);
        else toastr.error(t`That character is gone.`);
    } finally {
        release();
    }
}

/**
 * Returns the full character from charactersStore, fetching and caching it if absent.
 * @param {string} id
 * @returns {Promise<Character | undefined>}
 */
async function loaded(id) {
    const cached = charactersStore.get(id);
    if (cached) return cached;
    const body = JSON.stringify({ character: id });
    const response = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body });
    if (!response.ok) return undefined;
    const character = await response.json();
    character.chat = character.chat ? String(character.chat) : '';
    character.shallow = false;
    return charactersStore.get(id) ?? cacheCharacter(character);
}
/**
 * Opens a file picker for an image.
 * @returns {Promise<File | null>} null if cancelled
 */
function pickImage() {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
        input.addEventListener('cancel', () => resolve(null), { once: true });
        input.click();
    });
}
