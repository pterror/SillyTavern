import { viewHandle } from './view-state.js';
import { loadChatEditor } from './chat-text/editors.js';
import { cardTextSetup, ownStyleScope } from './message-text.js';
import { MacroValues } from './macro-values.js';
import { withFilledAbout } from './macro-pill.js';
import { POPUP_TYPE, Popup, adjustCrop, callGenericPopup } from './popup.js';
import { newUi } from './new-ui-page.js';
import {
    adjustCharacterCrop, characterFieldBaseline, characterThumbnail, createNewCharacter, default_avatar, deleteCharacter,
    duplicateCharacter, importCharacterTags, openCharacterSource, removeCharacterAvatar, renameCharacter, replaceCharacter,
    saveCharacterField, selectCharacterByAvatar, uploadCharacterAvatar,
} from '../script.js';
import { characterSaved, getCharacterSource, getOneCharacter } from './character-list.js';
import { cacheCharacter, charactersStore, retainCachedCharacters } from './character-store.js';
import { convertCharacterToPersona } from './personas.js';
import { openGlobalStylesPreferenceDialog } from './chats.js';
import { characterTagsOf, newCharacterTagsOf } from './tags.js';
import { extraBooksOf, openCharacterBook, openWorld, sendAuxBooksOp, worldNames } from './world-links.js';
import { getBase64Async, getCharaFilename, isValidUrl } from './utils.js';
import { main_api, max_context } from './generation-params.js';
import { oai_settings } from './chat-completion-settings.js';
import { getTokenizerState } from './tokenizers.js';
import { getRequestHeaders } from './request-headers.js';
import { renderTemplateAsync } from './templates.js';
import { t } from './i18n.js';

// Legacy-page implementation of StartOptions['characterEditor'] for packages/features/character-editor: per-session
// field tab state and the shared field editor.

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
    editor(host, { avatar, kind, label, placeholder, find, text, edited, undo, redo }) {
        const values = new MacroValues(() => ({ avatar_url: avatar }));
        const scope = ownStyleScope();
        /** @type {import('./chat-text/editor.js').ChatEditor | null} */
        let made = null;
        let stopped = false;
        void (async () => {
            const initial = text.get().text;
            const valuesLearned = values.requestMacrosIn(initial);
            const { chatEditor, editorPage } = await loadChatEditor();
            if (stopped) return;
            const page = editorPage();
            /** @param {string} name */
            const person = name => page.person(name, '');
            made = chatEditor({
                parent: host,
                setup: cardTextSetup(kind, { values, person, scope }),
                macroValue: values.valueOf,
                macroValues: values,
                speaker: '',
                person: name => withFilledAbout(person(name), name, values.aboutOf),
                initial,
                text,
                edit: () => edited(),
                find,
                tools: [
                    { id: 'undo', label: page.t`Undo`, run: () => (undo(), true) },
                    { id: 'redo', label: page.t`Redo`, run: () => (redo(), true) },
                ],
                className: 'field_editor character-editor-text macro_preview_content mes_text',
                label,
                placeholder,
            });
            if (await valuesLearned && !stopped) made.redraw();
        })().catch((error) => {
            console.error('[character editor] failed to load field editor:', error);
            toastr.error(String(error?.message ?? error));
        });
        return {
            unincluded: () => made?.unincluded() ?? { text: '', changes: [] },
            shown: () => made?.view.state.doc.toString() ?? '',
            latest: () => made?.latest(),
            stop() {
                stopped = true;
                made?.stop();
            },
        };
    },
    failed: message => toastr.warning(message),
    confirm: async message => Boolean(await callGenericPopup(message, POPUP_TYPE.CONFIRM)),
    openGreetings: (avatar, name) => newUi().swipes.openGreetings(avatar, name),
    hold(avatar) {
        held.set(avatar, (held.get(avatar) ?? 0) + 1);
        void loaded(avatar);
        return () => {
            const count = (held.get(avatar) ?? 1) - 1;
            if (count > 0) held.set(avatar, count);
            else held.delete(avatar);
        };
    },
    tags: characterTagsOf,
    newTags: newCharacterTagsOf,
    contextSize: () => (main_api === 'openai' ? oai_settings.openai_max_context : max_context),
    async cardCounts(avatar) {
        const body = JSON.stringify({ state: getTokenizerState(), displayed_card: avatar });
        const response = await fetch('/api/tokenizers/current/tokenizer', { method: 'POST', headers: getRequestHeaders(), body });
        if (!response.ok) return null;
        const counted = (await response.json()).card_token_counts;
        return counted?.avatar === avatar && Array.isArray(counted.counts) ? counted.counts : null;
    },
    actions: {
        async favorite(avatar, fav) {
            const response = await fetch('/api/characters/fav', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar, fav }) });
            if (!response.ok) {
                toastr.error(t`The favorite was not saved.`);
                return;
            }
            const character = await loaded(avatar);
            if (!character) return;
            character.fav = fav;
            if (character.data?.extensions) character.data.extensions.fav = fav;
            await characterSaved(character);
        },
        async rename(avatar, name) {
            await renameCharacter(name, { avatar });
        },
        async remove(avatar) {
            let deleteChats = false;
            const confirmed = await Popup.show.confirm(t`Delete the character?`, await renderTemplateAsync('deleteConfirm'), {
                onClose: () => { deleteChats = !!$('#del_char_checkbox').prop('checked'); },
            });
            if (confirmed) await deleteCharacter(avatar, { deleteChats });
        },
        async exportCard(avatar, format) {
            const response = await fetch('/api/characters/export', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ format, avatar_url: avatar }) });
            if (!response.ok) {
                toastr.error(t`The character was not exported.`);
                return;
            }
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement('a');
            link.href = url;
            link.download = `${getCharaFilename(avatar)}.${format}`;
            link.click();
            URL.revokeObjectURL(url);
        },
        async duplicate(avatar) {
            await duplicateCharacter({ avatar });
        },
        async toPersona(avatar) {
            await convertCharacterToPersona(avatar);
        },
        openSource: async avatar => openCharacterSource(await loaded(avatar)),
        async hasSource(avatar) {
            const source = getCharacterSource(await loaded(avatar));
            return Boolean(source) && isValidUrl(source);
        },
        replace: avatar => replaceCharacter(avatar),
        async importTags(avatar) {
            await importCharacterTags(await loaded(avatar));
        },
        globalStyles: avatar => openGlobalStylesPreferenceDialog(avatar),
        async nameStyle(avatar) {
            const thing = (await loaded(avatar))?.thing;
            if (!thing) return;
            void newUi().nameStyles.open(thing).then(error => { if (error !== null) toastr.warning(error); });
        },
        async uploadAvatar(avatar) {
            const file = await pickImage();
            if (!file || !await uploadCharacterAvatar(avatar, file)) return;
            await adjustCharacterCrop(avatar);
        },
        cropAvatar: avatar => adjustCharacterCrop(avatar),
        removeAvatar: avatar => removeCharacterAvatar(avatar),
        thumbnail: avatar => characterThumbnail(avatar),
        worldNames,
        extraBooks: avatar => extraBooksOf(getCharaFilename(avatar)),
        async linkWorld(avatar, name) {
            if (!await loaded(avatar) || !await getOneCharacter(avatar)) return;
            const character = charactersStore.get(avatar);
            if (!character) return;
            await saveCharacterField(avatar, '#character_world', name ?? '', characterFieldBaseline(character, '#character_world'));
        },
        async linkExtraBooks(avatar, books) {
            await sendAuxBooksOp(getCharaFilename(avatar), 'set', books);
        },
        openWorld,
        async openBook(avatar) {
            const thing = (await loaded(avatar))?.thing;
            if (thing) openCharacterBook(thing);
        },
        failed: message => toastr.warning(message),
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
        async openChat(avatar) {
            await selectCharacterByAvatar(avatar);
        },
    },
};

// Avatar -> number of open editor pages. Retained in the character cache because page actions use the cached copy.
/** @type {Map<string, number>} */
const held = new Map();
retainCachedCharacters(() => held.keys());

/**
 * Returns the full character from charactersStore, fetching and caching it if absent.
 * @param {string} avatar
 * @returns {Promise<Character | undefined>}
 */
async function loaded(avatar) {
    const cached = charactersStore.get(avatar);
    if (cached) return cached;
    const body = JSON.stringify({ avatar_url: avatar });
    const response = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body });
    if (!response.ok) return undefined;
    const character = await response.json();
    character.chat = character.chat ? String(character.chat) : '';
    character.shallow = false;
    return charactersStore.get(avatar) ?? cacheCharacter(character);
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
