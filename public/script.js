import { characterBasename } from './scripts/character-filename.js';
import { registerPageCommands } from './scripts/page-commands.js';
import { isMobile, initRossMods } from './scripts/RossAscends-mods.js';
import { characters, charactersStore, cacheCharacter, retainCachedCharacters } from './scripts/character-store.js';
import {
    getOneCharacter, getCharacterSource, startLibraryChangesAt, getCharacters, showCharacterSyncFailedToast,
    characterSaved,
    removeCharacterListRow, refreshCharacterListPages, onCharacterListsMaybeVisible, characterLists,
} from './scripts/character-list.js';
import { onSavedViewsChanged } from './scripts/saved-views.js';
import {
    kai_settings,
    loadKoboldSettings,
    koboldFromServer,
    initKoboldSettings,
} from './scripts/kai-settings.js';

import {
    textgenerationwebui_settings as textgen_settings,
    loadTextGenSettings,
    textgen_types,
    initTextGenSettings,
    bindTextGenSettings,
    textGenFromServer,
    applyTextgenStatus,
} from './scripts/textgen-settings.js';

import {
    initWorldLinks,
    sendAuxBooksOp,
    takeAuxBooks,
    takeCharLore,
} from './scripts/world-links.js';


import {
    loadPowerUserSettings,
    power_user,
    switchMaxContextSize,
    registerDebugFunction,
    resetMovableStyles,
    applyPowerUserSettings,
    mediaAutoplay,
    streamFadesIn,
    markdownHotkeys,
    editorToolbar,
    invalidateCharactersFuseIndex,
    contextFromServer,
    externalMediaForbidden,
    themeFromServer,
} from './scripts/power-user.js';

import {
    loadOpenAISettings,
    oai_settings,
    initOpenAI,
    bindChatCompletionSettings,
    chatCompletionFromServer,
    testApiConnection,
    applyChatCompletionStatus,
} from './scripts/chat-completion-settings.js';

import {
    loadNovelSettings,
    nai_settings,
    loadNovelPreset,
    initNovelAISettings,
} from './scripts/nai-settings.js';

import {
    horde_settings,
    loadHordeSettings,
} from './scripts/horde.js';

import {
    debounce,
    delay,
    getBase64Async,
    isValidUrl,
    ensureImageFormatSupported,
    copyText,
    escapeHtml,
    importFromExternalUrl,
    getStringHash,
    cancelDebounce,
} from './scripts/utils.js';
import { getAtPath, seedKeyHashes, setAtPath, settingsWithoutCharLore, normalizeFav } from './scripts/hash-utils.js';
import { debounce_timeout, UNSET_VALUE } from './scripts/constants.js';

import { extension_settings } from './scripts/extension-settings.js';
import {
    loadTagsFromServer,
    reindexTagAssignments,
    tagsStore,
    assignOpenFolderTags,
    mergeServerTagDefinitions,
    initTags,
    onTagsChanged,
    onEntityTagsChanged,
    onTagUsesChanged,
    tagManagerUi,
    onViewTagsListClick,
} from './scripts/tags.js';
import { authorizeOpenRouter, checkOpenRouterAuth, readSecretState } from './scripts/secrets.js';
import { browseFeatherlessModels } from './scripts/connection-extras/featherless-browser.js';
import { downloadOllamaModel } from './scripts/connection-extras/ollama-download.js';
import { downloadTabbyModel } from './scripts/connection-extras/tabby-download.js';
import { instructFromServer } from './scripts/instruct-mode.js';
import { initLocales, t } from './scripts/i18n.js';
import { countWithConnection, followTokenizerConnection, initTokenizers } from './scripts/tokenizers.js';
import { user_avatar, initPersonas, personaThumbnail } from './scripts/personas.js';
import { displayedThumbnail } from './scripts/displayed-thumbnail.js';
import { startNewUi, newUi, newUiStarted } from './scripts/new-ui.js';
import {
    charactersPageList,
    revealInCharactersPage,
    setCharactersPageActions,
    takeCharactersPageStart,
} from './scripts/characters-page.js';
import { SERVER_OWNED, attachActions, onceStarted } from './scripts/new-ui-page.js';
import { loader } from './scripts/action-loader.js';
import { BulkEditOverlay } from './scripts/BulkEditOverlay.js';
import { isExternalMediaAllowedWith, warnExternalMediaBlocked, initChatUtilities, addDOMPurifyHooks, initMessageMediaVolume } from './scripts/chats.js';
import { messageDrawing } from './scripts/chat-text/message-drawing.js';
import { initChatEditors } from './scripts/chat-text/editors.js';
import { initTextBoxes, promptTextPorts } from './scripts/text-box-editor.js';
import { textSettingsChanged } from './scripts/chat-text/surface.js';
import { initPresetManager } from './scripts/preset-manager.js';
import { initMacroTooltips } from './scripts/macro-tooltip.js';
import { setCharacterAvatarUrl } from './scripts/macro-pill.js';
import { substituteNames as substituteNameMacros } from './scripts/name-macros.js';
import { currentUser, setUserControls } from './scripts/user.js';
import { POPUP_RESULT, POPUP_TYPE, Popup, adjustCrop, callGenericPopup, fixToastrForDialogs, raiseToasts } from './scripts/popup.js';
import { initMacroColorsEditor } from './scripts/macro-colors-editor.js';
import { applyMacroColors, macroColorsOf } from './scripts/macro-colors.js';
import { renderTemplateAsync } from './scripts/templates.js';
import { assetUrl, fetchAsset } from './scripts/asset-url.js';
import { DragAndDropHandler } from './scripts/dragdrop.js';
import { INTERACTABLE_CONTROL_CLASS, initKeyboard } from './scripts/keyboard.js';
import { initDynamicStyles } from './scripts/dynamic-styles.js';
import { autosizeTextareas, initAutosizeTextareas } from './scripts/autosize-textareas.js';
import { initWidgetPopovers } from './scripts/widget-popovers.js';
import { initOverlayClip } from './scripts/overlay-clip.js';
import { initSystemPrompts, sysPromptFromServer } from './scripts/sysprompt.js';
import { applyBrowserFixes } from './scripts/browser-fixes.js';
import { initSettingsSearch } from './scripts/setting-search.js';
import { initReasoning, reasoningFromServer } from './scripts/reasoning.js';
import { accountStorage } from './scripts/util/AccountStorage.js';
import { takeViewState } from './scripts/view-state.js';
import { PAGE_SETTINGS } from './scripts/page-setting-names.js';
import { initDevices } from './scripts/devices.js';
import { event_types, eventSource } from './scripts/events.js';
import { token, setToken, getRequestHeaders, setMacroContextHeader } from './scripts/request-headers.js';
import { onConnection, onNotices, prepareTabSession } from './scripts/tab-session.js';
import { watchTabUse } from './scripts/tab-use.js';
import { sendGeneration, wholeReplyOf } from './scripts/generation-request.js';
import { active_character, active_group, name1, setActiveCharacterAndGroupFromSettings } from './scripts/app-selection-state.js';
import { amount_gen, max_context, main_api, setAmountGen, setMaxContext, setMainApi } from './scripts/generation-params.js';
export { getRequestHeaders, name1 };
import { initAccessibility } from './scripts/a11y.js';
import { initDomHandlers } from './scripts/dom-handlers.js';
import { initMessageText, displayedMessageMacros } from './scripts/message-text.js';
import { onMacroValuesChanged, replaceMacroValues, setSettingsCarrier } from './scripts/macro-values.js';
import { takeTextCounts } from './scripts/text-counts.js';
import { compressRequest, setRequestCompressionConfig } from './scripts/request-compression.js';
import { initEntryLinks } from './scripts/activations.js';
import { initItemizedPrompts } from './scripts/itemized-prompts.js';

export { nai_settings };

await new Promise((resolve) => {
    if (document.readyState === 'complete') {
        resolve();
    } else {
        window.addEventListener('load', resolve);
    }
});

toastr.options = {
    positionClass: 'toast-top-center',
    closeButton: false,
    progressBar: false,
    showDuration: 250,
    hideDuration: 250,
    timeOut: 4000,
    extendedTimeOut: 10000,
    showEasing: 'linear',
    hideEasing: 'linear',
    showMethod: 'fadeIn',
    hideMethod: 'fadeOut',
    escapeHtml: true,
    onHidden: function () {
        fixToastrForDialogs();
    },
};

toastr.subscribe(function (args) {
    if (args.state !== 'visible') {
        return;
    }
    raiseToasts();

    const $container = toastr.getContainer(args.options, false);
    if (!$container || !$container.length) {
        return;
    }

    // toastr has already inserted the element at this point
    const $toast = args.options.newestOnTop
        ? $container.children().first()
        : $container.children().last();

    // Meaning of "clickable":
    // Interactable unless tapToDismiss was explicitly false
    const isInteractable = args.options.tapToDismiss !== false;
    $toast.toggleClass('interactable', isInteractable);
    if (isInteractable) {
        $toast.attr('title', t`Tap to close`);
    } else {
        $toast.removeAttr('title');
        $toast.addClass('toast-non-interactable');
    }
});

/**
 * @param {import('./scripts/character-list.js').CharacterList} list
 * @returns {BulkEditOverlay}
 */
export function bulkSelectionFor(list) {
    return new BulkEditOverlay(list);
}

// array for prompt token calculations

let importFlashTimeout;
let firstRun = false;
let settingsReady = false;
export let displayVersion = 'SillyTavern';

charactersStore.onChange(() => invalidateCharactersFuseIndex());
export const default_avatar = 'img/ai4.png';
export const comment_avatar = 'img/quill.png';
export const default_user_avatar = 'img/user-default.png';
let dialogueResolve = null;
let dialogueCloseStop = false;

/** @type {Object<string, {v1?: string, v2: string, transform?: string}>} */
const FORM_TO_CARD = {
    '#character_name_pole': { v1: 'name', v2: 'data.name' },
    '#description_textarea': { v1: 'description', v2: 'data.description' },
    '#personality_textarea': { v1: 'personality', v2: 'data.personality' },
    '#scenario_pole': { v1: 'scenario', v2: 'data.scenario' },
    '#mes_example_textarea': { v1: 'mes_example', v2: 'data.mes_example' },
    '#creator_notes_textarea': { v1: 'creatorcomment', v2: 'data.creator_notes' },
    '#system_prompt_textarea': { v2: 'data.system_prompt' },
    '#post_history_instructions_textarea': { v2: 'data.post_history_instructions' },
    '#creator_textarea': { v2: 'data.creator' },
    '#character_version_textarea': { v2: 'data.character_version' },
    '#talkativeness_slider': { v1: 'talkativeness', v2: 'data.extensions.talkativeness', transform: 'number' },
    '#depth_prompt_prompt': { v2: 'data.extensions.depth_prompt.prompt' },
    '#depth_prompt_depth': { v2: 'data.extensions.depth_prompt.depth', transform: 'int' },
    '#depth_prompt_role': { v2: 'data.extensions.depth_prompt.role' },
    '#character_world': { v2: 'data.extensions.world' },
    '#character_book_json': { v2: 'data.character_book', transform: 'json' },
};


/**
 * @param {object} character
 * @param {string} v2Path
 * @returns {number}
 */
function hashCharacterFieldValue(character, v2Path) {
    const value = getAtPath(character, v2Path);
    return getStringHash(JSON.stringify(value !== undefined ? value : null));
}


/**
 * @param {object} character
 * @param {string} formId
 * @returns {{hash: number|undefined}}
 */
export function characterFieldBaseline(character, formId) {
    const mapping = FORM_TO_CARD[formId];
    if (!mapping) {
        throw new Error(`characterFieldBaseline: ${formId} is not a character card field`);
    }
    return { hash: hashCharacterFieldValue(character, mapping.v2) };
}

/**
 * @param {string} formId
 * @param {{transform?: string}} mapping
 * @param {string} value
 * @returns {{ok: true, value: any}|{ok: false}}
 */
function characterFieldValueToCardValue(formId, mapping, value) {
    if (mapping.transform === 'number') {
        return { ok: true, value: Number(value) || 0 };
    }
    if (mapping.transform === 'int') {
        const n = Number(value);
        return { ok: true, value: !isNaN(n) ? n : 4 };
    }
    if (mapping.transform === 'json') {
        if (!value) {
            return { ok: true, value: UNSET_VALUE };
        }
        try {
            return { ok: true, value: JSON.parse(value) };
        } catch (err) {
            console.error(`saveCharacterField: failed to parse JSON for ${formId}, not saving it`, err);
            return { ok: false };
        }
    }
    return { ok: true, value };
}


/** @type {Map<string, {tail: Promise<boolean>, hash: number|undefined}>} */
const characterFieldSaveChains = new Map();

/**
 * @param {string} id
 * @param {string} formId
 */
function characterFieldSaveKey(id, formId) {
    return `${id}\n${formId}`;
}

retainCachedCharacters(() => {
    const ids = [...characterFieldSaveChains.keys()].map(key => key.split('\n')[0]);
    return ids;
});

/**
 * @param {string} id the character's
 * @param {string} formId
 * @param {string} value
 * @param {{hash: number|undefined}} baseline
 * @returns {Promise<boolean>}
 */
export function saveCharacterField(id, formId, value, baseline) {
    const mapping = FORM_TO_CARD[formId];
    if (!mapping) {
        throw new Error(`saveCharacterField: ${formId} is not a character card field`);
    }
    if (!id) {
        throw new Error(`saveCharacterField: no character to save ${formId} to`);
    }

    const key = characterFieldSaveKey(id, formId);
    let chain = characterFieldSaveChains.get(key);
    if (!chain) {
        chain = { tail: Promise.resolve(true), hash: baseline.hash };
        characterFieldSaveChains.set(key, chain);
    }

    const run = async () => {
        const converted = characterFieldValueToCardValue(formId, mapping, value);
        if (!converted.ok) {
            return false;
        }

        const mergeData = { character: id };
        if (mapping.v1) setAtPath(mergeData, mapping.v1, converted.value);
        setAtPath(mergeData, mapping.v2, converted.value);
        mergeData._loadedFieldHashes = { [mapping.v2]: chain.hash };
        const displayedMacros = displayedMessageMacros();
        if (displayedMacros) mergeData.displayed_macros = displayedMacros;

        try {
            const fetchResult = await fetch('/api/characters/merge-attributes', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify(mergeData),
            });

            let savedHash;

            if (fetchResult.status === 409) {
                let errorData;
                try { errorData = await fetchResult.json(); } catch { /* ignore parse errors */ }
                if (errorData?.error !== 'conflict') {
                    throw new Error('Field save refused');
                }
                const fieldName = mapping.v2.replace(/^data\.extensions\.depth_prompt\./, 'Depth Prompt ')
                    .replace(/^data\.extensions\./, '')
                    .replace(/^data\./, '')
                    .replace(/_/g, ' ');
                const characterName = escapeHtml(String(charactersStore.get(id)?.name ?? id));

                const confirmOverwrite = await callGenericPopup(
                    t`<h3>Character edited in another session</h3>
                      <p>The following fields of <strong>${characterName}</strong> were changed by another session:</p>
                      <p><strong>${fieldName}</strong></p>
                      <p>Overwrite with your version, or discard your changes?</p>`,
                    POPUP_TYPE.CONFIRM,
                    '',
                    { okButton: t`Overwrite with mine`, cancelButton: t`Discard my changes` },
                );
                if (confirmOverwrite !== POPUP_RESULT.AFFIRMATIVE) {
                    window.location.reload();
                    return false;
                }
                delete mergeData._loadedFieldHashes;
                const retryResult = await fetch('/api/characters/merge-attributes', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify(mergeData),
                });
                if (!retryResult.ok) {
                    throw new Error('Force save after conflict failed');
                }
            } else if (!fetchResult.ok) {
                throw new Error('Fetch result is not ok');
            } else {
                try {
                    const payload = await fetchResult.json();
                    savedHash = payload?.hashes?.[mapping.v2];
                    if (displayedMacros) replaceMacroValues(payload?.macro_values);
                } catch { /* non-JSON body: chain.hash falls back to hashCharacterFieldValue */ }
            }

            await getOneCharacter(id);
            const character = charactersStore.get(id);

            chain.hash = Number.isFinite(savedHash) ? savedHash : hashCharacterFieldValue(character, mapping.v2);
            baseline.hash = chain.hash;

            await characterSaved(character);
            return true;
        } catch (error) {
            console.error(`Failed to save ${formId} for ${id}`, error);
            const fieldName = mapping.v2.replace(/^data\.extensions\.depth_prompt\./, 'Depth Prompt ')
                .replace(/^data\.extensions\./, '')
                .replace(/^data\./, '')
                .replace(/_/g, ' ');
            const characterName = String(charactersStore.get(id)?.name ?? id);
            toastr.error(t`${fieldName} of ${characterName} was not saved. What you typed is still in the field, and is kept if you reload.`, t`Not saved`, { timeOut: 0, extendedTimeOut: 0 });
            return false;
        }
    };

    const tail = chain.tail.then(run);
    chain.tail = tail;
    tail.finally(() => {
        if (characterFieldSaveChains.get(key)?.tail === tail) {
            characterFieldSaveChains.delete(key);
        }
    });
    return tail;
}


export let abortStatusCheck = new AbortController();
/** @type {debounce_timeout} The debounce timeout used for chat/settings save. debounce_timeout.long: 1.000 ms */
const DEFAULT_SAVE_EDIT_TIMEOUT = debounce_timeout.relaxed;

const _debouncedSaveImpl = debounce(() => {
    const { full } = _settingsSaveWindow;
    _settingsSaveWindow = { full: false };
    return runSettingsSave({ full });
}, DEFAULT_SAVE_EDIT_TIMEOUT);

/**
 * Coalesces into the debounced save: one `full` request in the debounce window makes the whole run full.
 * @param {{ full: boolean }} save
 */
function scheduleSettingsSave({ full }) {
    _settingsSaveWindow = { full: _settingsSaveWindow.full || full };
    _debouncedSaveImpl();
}

/**
 * @param {...string} keys Changed settings keys; none means a full save.
 */
export function saveSettingsDebounced(...keys) {
    scheduleSettingsSave(noteSettingsKeys(keys));
}

/**
 * Each list's `fetchMark()` at the last character change message.
 * @type {Map<import('./scripts/character-list.js').CharacterList, number>}
 */
let listMarksAtChange = new Map();

/** Skips printing a list that fetched since the change message: that fetch already includes the change. */
const getCharactersDebounced = debounce(() => getCharacters({ keepListPosition: true,
    printIf: list => listMarksAtChange.has(list) && !list.fetchedSince(listMarksAtChange.get(list)) }), 2000);

/**
 * Warning text for a `tag-move-failed` change message.
 * @param {{ tagId: string, tagName: string | null, anchorId: string | null, anchorName: string | null, rejectedId: string, reason: string }} message
 */
function tagMoveFailedText({ tagId, tagName, anchorId, anchorName, rejectedId, reason }) {
    const tag = tagName ?? tagId;
    if (anchorId === null) return `Couldn't set the order of tag "${tag}": its stored data couldn't be read.`;
    const anchor = anchorName ?? anchorId;
    const prefix = `Couldn't move tag "${tag}" next to "${anchor}": `;
    switch (reason) {
        case 'deleted': return `${prefix}"${anchor}" was deleted.`;
        case 'unreadable': return `${prefix}the stored data of "${rejectedId === tagId ? tag : rejectedId === anchorId ? anchor : rejectedId}" couldn't be read.`;
        case 'unordered': return `${prefix}"${anchor}" is too far into the tags with no order.`;
        case 'no-room': return `${prefix}there was no room left in the order.`;
    }
}

const DISCONNECTED_NOTICE_AFTER_MS = 10000;

function onCharacterChangeMessage() {
    listMarksAtChange = new Map(characterLists().map(list => [list, list.fetchMark()]));
    getCharactersDebounced();
}

/** @param {import('./scripts/tab-session.js').Refusal} reason */
function refusalText(reason) {
    switch (reason) {
        case 'login': return t`You're logged out. Reload the page to log in.`;
        case 'upgrade': return t`The proxy in front of the server blocks WebSocket connections. Set it to pass on the "Upgrade" header (see docs/proxy.md).`;
        case 'host': return t`The proxy in front of the server changes the page's address. Set it to pass on the "Host" header (see docs/proxy.md).`;
    }
}

function showConnectionState() {
    /** @type {{ toast: any, text: string } | null} */
    let notice = null;
    let noticeTimer = null;
    const clearNotice = () => {
        clearTimeout(noticeTimer);
        noticeTimer = null;
        if (notice) toastr.clear(notice.toast);
        notice = null;
    };
    const show = (/** @type {'warning' | 'error'} */ level, /** @type {string} */ text) => {
        if (notice?.text === text) return;
        clearNotice();
        notice = { toast: toastr[level](text, '', { timeOut: 0, extendedTimeOut: 0 }), text };
    };
    const startNoticeTimer = () => {
        if (noticeTimer !== null || notice) return;
        noticeTimer = setTimeout(() => show('warning', t`Not connected to the server. Retrying...`), DISCONNECTED_NOTICE_AFTER_MS);
    };

    startNoticeTimer();
    onConnection({
        open: clearNotice,
        lost: startNoticeTimer,
        refused: reason => show('error', refusalText(reason)),
    });
}

function takeNotices() {
    onNotices({
        message: (message) => {
            if (message?.type === 'tag-move-failed') {
                toastr.warning(tagMoveFailedText(message));
                return;
            }
            if (message?.type === 'tags-changed' || message?.type === 'tag-order-settled') {
                onTagsChanged();
                return;
            }
            if (message?.type === 'tag-assignments-changed') {
                onEntityTagsChanged();
                return;
            }
            if (message?.type === 'tag-uses') {
                if (Array.isArray(message.ids)) onTagUsesChanged(message.ids.filter(id => typeof id === 'string'));
                return;
            }
            if (message?.type === 'views-changed') {
                void onSavedViewsChanged();
                return;
            }
            if (message !== null && typeof message === 'object' && message.type === undefined) onCharacterChangeMessage();
        },
        missed: () => {
            onCharacterChangeMessage();
            onEntityTagsChanged();
            onTagsChanged();
            onTagUsesChanged(null);
        },
    });
}

/**
 * @enum {number} Extension prompt types
 */
export const extension_prompt_types = {
    NONE: -1,
    IN_PROMPT: 0,
    IN_CHAT: 1,
    BEFORE_PROMPT: 2,
};

async function getClientVersion() {
    try {
        const response = await fetch('/version');
        const data = await response.json();
        displayVersion = `SillyTavern ${data.pkgVersion}`;

        if (data.gitRevision && data.gitBranch) {
            displayVersion += ` '${data.gitBranch}' (${data.gitRevision})`;
        }

        $('#version_display').text(displayVersion);
    } catch (err) {
        console.error('Couldn\'t get client version', err);
    }
}

export const talkativeness_default = 0.5;
const depth_prompt_depth_default = 4;
const depth_prompt_role_default = 'system';
export const per_page_default = 50;
//animation right menu
export const ANIMATION_DURATION_DEFAULT = 125;
let animation_duration = ANIMATION_DURATION_DEFAULT;
let animation_easing = 'ease-in-out';
let popup_type = '';
export let online_status = 'no_connection';

//settings
let settings;
/**
 * Settings as last loaded or fully saved, in `savedForm()` shape.
 * @type {Record<string, any>|null}
 */
let lastSavedSettings = null;
/** @type {number|null} */
let knownServerSettingsHash = null;
const pendingSettingsKeys = new Set();
/** @type {Record<string, number>} */
const serverKeyHashes = {};

/**
 * @param {unknown} value
 * @param {string} [key]
 */
function seedSettingsHashes(value, key = '') {
    const { value: hashed, skip } = settingsWithoutCharLore(key, value);
    if (!skip) seedKeyHashes(serverKeyHashes, hashed, key);
}

/**
 * Records `value` as the server's stored value at `key`, for a change the server made itself and the page mirrored.
 * @param {string} key
 * @param {unknown} value
 */
export function settingsValueStored(key, value) {
    seedSettingsHashes(value, key);
    holdSavedValues({ [key]: value });
}

/**
 * A server-owned surface changed these settings. Acknowledge only its paths, and the hashes `hashes` has of their
 * ancestors, so unrelated pending edits keep their original conflict checks.
 * @param {Record<string, number>} hashes
 * @param {string[]} paths
 */
export function settingsHashesStored(hashes, paths) {
    const owned = key => paths.some(path => key === path || key.startsWith(`${path}.`));
    const ancestor = key => paths.some(path => path.startsWith(`${key}.`));
    for (const key of Object.keys(serverKeyHashes)) if (owned(key)) delete serverKeyHashes[key];
    for (const [key, hash] of Object.entries(hashes)) if (owned(key) || ancestor(key)) serverKeyHashes[key] = hash;
}

/**
 * Whether any of `paths` has unsent changes.
 * @param {string[]} paths
 */
export function settingsPending(paths) {
    if (_settingsSaveWindow.full) return true;
    return [...pendingSettingsKeys].some(key => paths.some(path => key === path || key.startsWith(`${path}.`) || path.startsWith(`${key}.`)));
}

/**
 * @param {Record<string, number> | undefined} keyHashes
 * @param {string[] | null} tops
 * @returns {boolean}
 */
function takeServerKeyHashes(keyHashes, tops) {
    if (!keyHashes || typeof keyHashes !== 'object') return false;
    for (const key of Object.keys(serverKeyHashes)) {
        if (!tops || tops.some(top => key === top || key.startsWith(`${top}.`))) delete serverKeyHashes[key];
    }
    Object.assign(serverKeyHashes, keyHashes);
    return true;
}
/** @type {{ full: boolean }} */
let _settingsSaveWindow = { full: false };
let _saveQueue = Promise.resolve();
$.ajaxPrefilter((options, originalOptions, xhr) => {
    xhr.setRequestHeader('X-CSRF-Token', token);
});

//MARK: firstLoadInit
async function firstLoadInit() {
    watchTabUse();
    const renew = async () => {
        const response = await fetch('/csrf-token');
        const { token: csrfToken, ticket = null } = await response.json();
        setToken(csrfToken);
        return ticket;
    };
    let ticket;
    try {
        ticket = await renew();
    } catch {
        toastr.error(t`Couldn't get CSRF token. Please refresh the page.`, t`Error`, { timeOut: 0, extendedTimeOut: 0, preventDuplicates: true });
        throw new Error('Initialization failed');
    }
    showConnectionState();
    try {
        await prepareTabSession(getRequestHeaders, { ticket, renew });
    } catch {
        toastr.error(t`Couldn't open this tab's session. Please refresh the page.`, t`Error`, { timeOut: 0, extendedTimeOut: 0, preventDuplicates: true });
        throw new Error('Initialization failed');
    }

    const initLoaderOverlay = loader.createOverlay();
    initLoaderOverlay.classList.add('splash-screen');

    const splashLogo = document.createElement('img');
    splashLogo.src = assetUrl('/img/logo.png');
    splashLogo.alt = 'SillyTavern';
    splashLogo.className = 'splash-logo';
    splashLogo.ariaLabel = t`SillyTavern Logo`;

    const splashMessage = document.createElement('h2');
    splashMessage.className = 'splash-message';

    const splashLabel = document.createElement('span');
    splashLabel.className = 'splash-label';
    splashLabel.textContent = t`Initializing…`;

    const splashElapsed = document.createElement('span');
    splashElapsed.className = 'splash-elapsed';

    splashMessage.appendChild(splashLabel);
    splashMessage.appendChild(splashElapsed);

    const splashStagesLog = document.createElement('div');
    splashStagesLog.className = 'splash-stages-log';

    initLoaderOverlay.prepend(splashLogo);
    initLoaderOverlay.appendChild(splashMessage);
    initLoaderOverlay.appendChild(splashStagesLog);

    const bootStart = performance.now();
    /** @type {{stage: string, ms: number}[]} */
    const stageTimings = [];
    let stageStart = bootStart;
    let currentStageLabel = 'Init';

    function setStage(label) {
        const now = performance.now();
        const elapsed = now - stageStart;
        stageTimings.push({ stage: currentStageLabel, ms: elapsed });

        const entry = document.createElement('div');
        entry.className = 'splash-stage-entry';
        entry.textContent = `${currentStageLabel} — ${(elapsed / 1000).toFixed(1)}s`;
        splashStagesLog.appendChild(entry);

        currentStageLabel = label;
        stageStart = now;
        splashLabel.textContent = `${label}…`;
        splashElapsed.textContent = '';
    }

    const elapsedInterval = setInterval(() => {
        const secs = (performance.now() - stageStart) / 1000;
        splashElapsed.textContent = secs >= 0.5 ? ` ${secs.toFixed(1)}s` : '';
    }, 100);

    const initLoaderHandle = loader.show({
        slug: 'app-init',
        toastMode: loader.ToastMode.NONE,
        overlayContent: initLoaderOverlay,
    });

    initDomHandlers();
    initStandaloneMode();
    addDOMPurifyHooks();
    setMacroContextHeader(() => ({ persona: user_avatar }));
    onMacroValuesChanged(textSettingsChanged);
    initMessageText({
        settings: () => power_user,
        macroPerson,
        substituteNames: text => substituteNames(text),
        mediaAllowed: () => !externalMediaForbidden(),
        mediaBlocked: warnExternalMediaBlocked,
        autoplay: mediaAutoplay,
        t,
    });
    initMessageMediaVolume();
    applyBrowserFixes();

    setStage('Loading client info');
    await getClientVersion();

    setStage('Loading secrets');
    await readSecretState();

    setStage('Loading locales');
    await initLocales();
    initChatUtilities();
    setSettingsCarrier({
        take: takePendingSettingsChanges,
        saved: noteSettingsChangesSaved,
        conflicted: settingsChangesConflicted,
        returned: returnPendingSettingsChanges,
    });
    initChatEditors({
        hotkeys: markdownHotkeys,
        toolbarChoice: editorToolbar,
        uploadImage: uploadEditorImage,
        person: (macroName, speaker) => macroPerson(macroName, { name: speaker }),
        t,
    });
    initTextBoxes({
        macroPerson: macroName => macroPerson(macroName, {}),
        t,
        countTokens: countDraft,
    });
    initMacroColorsEditor({
        getColors: () => macroColorsOf(power_user.macro_colors),
        setColors: (colors) => {
            power_user.macro_colors = colors;
            applyMacroColors(colors);
            saveSettingsDebounced('power_user.macro_colors');
        },
        t,
        showPopup: content => callGenericPopup(content, POPUP_TYPE.TEXT, '', { wide: true, allowVerticalScrolling: true }),
    }, document.getElementById('macro_colors_button'));
    initOpenAI();
    initTextGenSettings();
    initKoboldSettings();
    initNovelAISettings();
    initSystemPrompts();

    setStage('Loading presets');
    await initPresetManager();

    setStage('Loading settings');
    await getSettings(initLoaderHandle, setStage);

    setStage('Loading user data');
    startNewUi({
        messages: messageDrawing({
            settings: () => power_user,
            substituteNames: text => substituteNames(text),
            mediaAllowed: isExternalMediaAllowedWith,
            autoplay: mediaAutoplay,
            streamFadesIn,
            failed: error => console.error('The message editor could not be loaded:', error),
            inlineName: (thing, picture) => newUi().names.inline(thing, picture),
            t,
        }),
        tagManager: tagManagerUi(),
        settingsStored,
        worldbuilding: {
            notify: worldbuildingNotice,
            text: (overlays, label) => promptTextPorts({ overlays, label, editorClass: '' }),
        },
    });
    followConnectionStatus();
    newUi().settings.followHeld(held => {
        heldFromServer(held).catch(error => console.error('heldFromServer failed:', error));
    });
    newUi().commands.keepBindingsIn({
        load: () => (power_user.keybindings && typeof power_user.keybindings === 'object' ? power_user.keybindings : {}),
        save: (bindings) => {
            power_user.keybindings = bindings;
            saveSettingsDebounced('power_user.keybindings');
        },
    });
    registerPageCommands({
        testMessage: testApiConnection,
        authorizeOpenRouter,
        browseFeatherlessModels,
        downloadOllamaModel,
        downloadTabbyModel,
    });
    const keyBindings = document.getElementById('key_bindings');
    if (!keyBindings) throw new Error('firstLoadInit: #key_bindings is missing');
    newUi().commands.keySettings(keyBindings);
    await checkOpenRouterAuth();
    initKeyboard();
    initDynamicStyles();
    initTags();

    let residencySettled = false;
    const characterResidencyPromise = (async () => {
        await getCharacters();
        await reindexTagAssignments();
    })();
    characterResidencyPromise.then(() => { residencySettled = true; }, () => { residencySettled = true; });

    takeNotices();

    setStage('Loading assets');
    bindChatCompletionSettings(newUi().settings);
    bindTextGenSettings(newUi().settings);
    followTokenizerConnection(newUi().settings);
    bindSharedSettings(newUi().settings);
    await initTokenizers();
    await initPersonas();
    initWorldLinks();
    initRossMods();
    initAutosizeTextareas();
    initSettingsSearch();
    initReasoning();

    setStage('Starting up');
    initDevices();
    initAccessibility();
    initEntryLinks();
    initItemizedPrompts();
    addDebugFunctions();

    stageTimings.push({ stage: currentStageLabel, ms: performance.now() - stageStart });
    clearInterval(elapsedInterval);

    const totalMs = performance.now() - bootStart;
    console.groupCollapsed(`[Boot] Completed in ${(totalMs / 1000).toFixed(2)}s`);
    console.table(stageTimings.map(s => ({ Stage: s.stage, Duration: `${(s.ms / 1000).toFixed(2)}s` })));
    console.groupEnd();

    await initLoaderHandle.hide();
    await fixViewport();
    try {
        if (!residencySettled) {
            const residencyWaitStart = performance.now();
            await characterResidencyPromise;
            console.log(`[Boot] Character residency resolved ${((performance.now() - residencyWaitStart) / 1000).toFixed(2)}s after splash`);
        } else {
            await characterResidencyPromise;
        }
    } catch (error) {
        console.error('[Boot] Character residency failed:', error);
        showCharacterSyncFailedToast();
    }
    await eventSource.emit(event_types.APP_READY);
}

async function fixViewport() {
    document.body.style.position = 'absolute';
    await delay(1);
    document.body.style.position = '';
}

function initStandaloneMode() {
    const isPwaMode = window.matchMedia('(display-mode: standalone)').matches;
    if (isPwaMode) {
        $('body').addClass('PWA');
    }
}

/**
 * Checks the connection again past every cache, as the user asked; its status arrives through
 * `followConnectionStatus`.
 */
export function recheckConnection() {
    newUi().settings.refreshConnection().catch(error => console.error('recheckConnection failed:', error));
}

/**
 * Keeps `online_status` at the server's connection status
 * (`settings.live`), and gives the scripts of `main_api` what the status route answered.
 */
function followConnectionStatus() {
    newUi().settings.followConnection(status => {
        if (status === undefined || status.state === 'checking') return;
        if (status.state === 'skipped') setOnlineStatus(t`Status check bypassed`);
        else if (status.state === 'failed') {
            console.warn('Not connected:', status.error);
            setOnlineStatus('no_connection');
        } else {
            const reply = /** @type {{ body: any, headers: Record<string, string> } | null} */ (status.answer);
            if (reply !== null) {
                if (main_api === 'openai') applyChatCompletionStatus(reply.body);
                if (main_api === 'textgenerationwebui') applyTextgenStatus(reply);
            }
            setOnlineStatus(status.model ?? t`Connected`);
        }
    });
}

/**
 * Sets the duration of JS animations.
 * @param {number} ms Duration in milliseconds. Resets to default if null.
 */
export function setAnimationDuration(ms = null) {
    animation_duration = ms ?? ANIMATION_DURATION_DEFAULT;
    // Set CSS variable to document
    document.documentElement.style.setProperty('--animation-duration', `${animation_duration}ms`);
}

/** @type {Map<string, Promise<SVGSVGElement|null>>} */
const modelIconSvgs = new Map();

/**
 * @param {string} apiName
 * @returns {Promise<SVGSVGElement|null>}
 */
function modelIconSvg(apiName) {
    let svg = modelIconSvgs.get(apiName);
    if (!svg) {
        svg = fetchAsset(`/img/${apiName}.svg`)
            .then(response => (response.ok ? response.text() : null))
            .then(text => {
                const root = text ? new DOMParser().parseFromString(text, 'image/svg+xml').documentElement : null;
                return root instanceof SVGSVGElement ? root : null;
            })
            .catch(() => null);
        modelIconSvgs.set(apiName, svg);
    }
    return svg;
}

/**
 * Counts tokens of unsaved text with the selected connection's tokenizer.
 * @param {string} text
 */
async function countDraft(text) {
    const { counts: [count], tokenizer, key } = await countWithConnection([text]);
    return { count, tokenizer, key };
}

/**
 * Substitutes `{{user}}`, `{{char}}` and `{{group}}`.
 * @param {string} content
 * @returns {string}
 */
function substituteNames(content) {
    if (!content) return '';
    return substituteNameMacros(String(content), { user: name1 ?? '', char: '', group: '' });
}

/**
 * Parses an examples string.
 * @param {string} examplesStr
 * @returns {string[]} blocks, each starting with `<START>`
 */
export function parseMesExamples(examplesStr) {
    if (!examplesStr || examplesStr.length === 0 || examplesStr === '<START>') {
        return [];
    }

    if (!examplesStr.startsWith('<START>')) {
        examplesStr = '<START>\n' + examplesStr.trim();
    }

    return examplesStr.split(/<START>/gi).slice(1).map(block => `<START>\n${block.trim()}\n`);
}

/**
 * Generates from `prompt` alone; the server formats it for the selected connection.
 * @param {string} prompt
 * @returns {Promise<string>}
 */
export async function generateRaw(prompt) {
    await settingsStored();
    const { stream, data } = await sendGeneration({ prompt, system_prompt: '', prefill: '', instruct: true, quiet_to_loud: false }, '/api/generation/raw');
    const message = (stream ? await wholeReplyOf(stream) : data).generated?.text ?? '';
    if (!message) throw new Error('No message generated');
    return message;
}

/**
 * @typedef {object} JsonSchema
 * @property {string} name Name of the schema.
 * @property {object} value JSON schema value.
 * @property {string} [description] Description of the schema.
 * @property {boolean} [strict] If true, the schema will be used in strict mode, meaning that only the fields defined in the schema will be allowed.
 * @property {boolean} [returnInvalid] If true, a string that can't be parsed as a JSON will be returned as is, instead of an empty object.
 *
 * @typedef {object} GenerateOptions
 * @property {boolean} [force_name2] Text Completion: end the prompt with the character's name even when the template omits it.
 * @property {string} [quiet_prompt] A system instruction to use for the quiet prompt.
 * @property {boolean} [quietToLoud] Whether the system instruction should be sent in background (quiet) or a foreground (loud) mode.
 * @property {boolean} [skipWIAN] Skip adding World Info and Author's Note to the prompt.
 * @property {string} [force_avatar] Force character (by avatar) to use for the generation. Only works in groups.
 * @property {AbortSignal} [signal] Abort signal to cancel the generation. If not provided, will create a new AbortController.
 * @property {string} [quietImage] Image URL to use for the quiet prompt (defaults to empty string)
 * @property {string} [quietName] Name to use for the quiet prompt (defaults to "System:")
 * @property {number} [depth] Recursion depth for the generation. Used to prevent infinite loops in tool calls.
 * @property {JsonSchema} [jsonSchema] JSON schema to use for the structured generation. Usually requires a special instruction.
 * @property {boolean} [removeReasoning] Quiet generation returns the server's final text with the reasoning block removed.
 */

/**
 * Removes all {{macros}} from a string.
 * @param {string} str String to remove macros from.
 * @returns {string} String with macros removed.
 */
export function removeMacros(str) {
    return (str ?? '').replace(/\{\{[\s\S]*?\}\}/gm, '').trim();
}

/**
 * Gets the maximum context token limit (the full context window size before subtracting response length).
 * @returns {number} The maximum context token limit for the current API.
 */
export function getMaxContextTokens() {
    if (main_api == 'kobold' || main_api == 'koboldhorde' || main_api == 'textgenerationwebui') {
        return max_context;
    }
    if (main_api == 'novel') {
        let this_max_context = Number(max_context);
        if (nai_settings.model_novel.includes('clio')) {
            this_max_context = Math.min(max_context, 8192);
        }
        // The subscription tier's limit bounds max_context itself (contextCapOf in @st/settings/model-limits).
        if (nai_settings.model_novel.includes('kayra')) {
            this_max_context = Math.min(max_context, 8192);
        }
        if (nai_settings.model_novel.includes('erato')) {
            // subscriber limits coming soon
            this_max_context = Math.min(max_context, 8192);

            // Added special tokens and whatnot
            this_max_context -= 10;
        }
        return this_max_context;
    }
    if (main_api == 'openai') {
        return oai_settings.openai_max_context;
    }
    return 1487;
}

/**
 * Gets the maximum response token limit (the max generation/reply length).
 * @returns {number} The maximum response token limit for the current API.
 */
export function getMaxResponseTokens() {
    return responseLengthFor(main_api);
}

/**
 * @param {string} api
 * @returns {number}
 */
function responseLengthFor(api) {
    if (api == 'kobold' || api == 'koboldhorde' || api == 'textgenerationwebui' || api == 'novel') {
        return amount_gen;
    }
    if (api == 'openai') {
        return oai_settings.openai_max_tokens;
    }
    return 0;
}

/**
 * Gets the maximum usable prompt size for the current API.
 * @param {number|null} overrideResponseLength Optional override for the response length.
 * @returns {number} Maximum usable prompt size.
 */
export function getMaxPromptTokens(overrideResponseLength = null) {
    if (typeof overrideResponseLength !== 'number' || overrideResponseLength <= 0 || isNaN(overrideResponseLength)) {
        overrideResponseLength = null;
    }

    return getMaxContextTokens() - (overrideResponseLength || getMaxResponseTokens());
}

/**
 * Duplicates a character.
 * @param {object} options
 * @param {string} options.character - Id of the character to duplicate.
 * @param {boolean} [options.silent=false] - Whether to skip the confirmation popup
 * @returns {Promise<string>} The id of the duplicate, or empty string if cancelled/failed
 */
export async function duplicateCharacter({ character, silent = false }) {
    // Show confirmation unless silent
    if (!silent) {
        const confirmMessage = $(await renderTemplateAsync('duplicateConfirm'));
        const confirm = await callGenericPopup(confirmMessage, POPUP_TYPE.CONFIRM);

        if (!confirm) {
            console.log('User cancelled duplication');
            return '';
        }
    }

    const response = await fetch('/api/characters/duplicate', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ character }),
    });

    if (!response.ok) {
        toastr.error(t`Failed to duplicate character`);
        return '';
    }

    toastr.success(t`Character Duplicated`);
    const data = await response.json();
    await getCharacters({ silent: true, skipPrint: true });
    charactersStore.reportCreated(data.character);
    await refreshCharacterListPages();

    return data.character;
}

/**
 * @typedef {object} AdditionalRequestOptions
 * @property {JsonSchema} [jsonSchema]
 */

function getGeneratingApi() {
    switch (main_api) {
        case 'openai':
            return oai_settings.chat_completion_source || 'openai';
        case 'textgenerationwebui':
            return textgen_settings.type === textgen_types.OOBA ? 'textgenerationwebui' : textgen_settings.type;
        default:
            return main_api;
    }
}

/**
 * Sets the API connection status of the application
 * @param {string|'no_connection'} value Connection status value
 */
export function setOnlineStatus(value) {
    const previousStatus = online_status;
    online_status = value;
    if (online_status !== 'no_connection') void modelIconSvg(getGeneratingApi());
    if (previousStatus !== online_status) {
        eventSource.emitAndWait(event_types.ONLINE_STATUS_CHANGED, online_status);
    }
}

/**
 * @param {Character | undefined} character
 */
export async function openCharacterSource(character) {
    const source = getCharacterSource(character);
    if (!source || !isValidUrl(source)) {
        toastr.info('This character doesn\'t seem to have a source.');
        return;
    }
    const url = new URL(source);
    const confirm = await Popup.show.confirm('Open Source', `<span>Do you want to open the link to ${url.hostname} in a new tab?</span><var>${url}</var>`);
    if (confirm) window.open(source, '_blank');
}

/**
 * Replaces the character's card from a file or URL.
 * @param {string} character its id
 */
export async function replaceCharacter(character) {
    let onlineUrl = getCharacterSource(charactersStore.get(character));

    const POPUP_RESULT_URL = POPUP_RESULT.CUSTOM1, POPUP_RESULT_FILE = POPUP_RESULT.CUSTOM2;
    const result = await Popup.show.confirm(t`Replace Character`,
        `<p>${t`Choose a new character card to replace this character with.`}</p>` +
        `<p>${t`You can also replace this character with the one from the online source.`}${onlineUrl ? `<br />This character was downloaded from: <var>${onlineUrl}</var>` : ''}</p>` +
        `<p>${t`All chats, assets and group memberships will be preserved, but local changes to the character data will be lost.`}<br />${t`Proceed?`}</p>`,
        {
            okButton: false,
            customButtons: [{
                text: t`Replace with URL`,
                result: POPUP_RESULT_URL,
                classes: ['popup-button-ok'],
            }, {
                text: t`Replace with File`,
                result: POPUP_RESULT_FILE,
                classes: ['popup-button-ok'],
            }],
            defaultResult: onlineUrl ? POPUP_RESULT_URL : POPUP_RESULT_FILE,
        });

    switch (result) {
        case POPUP_RESULT_FILE: {
            async function uploadReplacementCard(e) {
                const file = e.target.files[0];
                if (!file) {
                    return;
                }

                try {
                    await processDroppedFiles([file], { over: new Map([[file, character]]) });
                } catch {
                    toastr.error('Failed to replace the character card.', 'Something went wrong');
                }
            }
            $('#character_replace_file').off('change').on('change', uploadReplacementCard).trigger('click');
            break;
        }
        case POPUP_RESULT_URL: {
            const inputUrl = await Popup.show.input(t`Replace Character from URL`,
                `<p>${t`Enter the URL of the character card to replace this character with.`}</p>` +
                (onlineUrl ? `<p>${t`This character was downloaded from: <var>${onlineUrl}</var>`}</p>` : ''),
                onlineUrl);
            if (!inputUrl) {
                break;
            }
            onlineUrl = inputUrl;
            await importFromExternalUrl(onlineUrl, { over: character });
            break;
        }
    }
}

/**
 * Renames the character via `/api/characters/rename`. Sprites need no change: their folder is keyed by avatar, which
 * a rename keeps.
 *
 * If no name is provided, a popup prompts for a new name. If the new name matches the current name,
 * the renaming process is aborted.
 *
 * @param {string?} name - The new name for the character. If not provided, a popup will prompt for it.
 * @param {object} options
 * @param {boolean} [options.silent=false] - If true, suppresses popups and warnings.
 * @param {boolean?} [options.renameChats=null] - false keeps the old name on existing messages.
 * @param {string} options.character - Id of a cached character.
 * @returns {Promise<boolean>} - Returns true if the character was successfully renamed, false otherwise.
 */

export async function renameCharacter(name, { silent = false, renameChats = null, character: id }) {
    if (!name && silent) {
        toastr.warning(t`No character name provided.`, t`Rename Character`);
        return false;
    }
    const oldName = charactersStore.get(id)?.name ?? '';
    const newValue = name || await callGenericPopup('<h3>' + t`New name:` + '</h3>', POPUP_TYPE.INPUT, oldName);

    if (!newValue) {
        toastr.warning(t`No character name provided.`, t`Rename Character`);
        return false;
    }
    if (newValue === oldName) {
        return false;
    }

    const renamePastChats = renameChats ?? true;
    const body = JSON.stringify({ character: id, new_name: newValue, rename_past_chats: renamePastChats });
    const response = await fetch('/api/characters/rename', {
        method: 'POST',
        headers: getRequestHeaders(),
        body,
    });

    try {
        if (!response.ok) throw new Error('Could not rename the character');
        if (!await getOneCharacter(id)) throw new Error('renameCharacter: getOneCharacter failed');
        const character = charactersStore.get(id);
        if (!character) throw new Error('Newly renamed character was lost?');
        await characterSaved(character);
    } catch (error) {
        // Reloading to prevent data corruption
        if (!silent) await Popup.show.text(t`Rename Character`, t`Something went wrong. The page will be reloaded.`);
        else toastr.error(t`Something went wrong. The page will be reloaded.`, t`Rename Character`);

        console.log('Renaming character error:', error);
        location.reload();
        return false;
    }

    return true;
}


/**
 * Saves `file` as the avatar, uncropped, and swaps every `<img>` showing the old thumbnail.
 * @param {string} id of a cached character
 * @param {File} file
 * @returns {Promise<boolean>} whether it was saved
 */
export async function uploadCharacterAvatar(id, file) {
    const before = characterThumbnail(id);
    if (!await saveCharacterAvatar(id, file)) return false;
    await fetch(characterImage(id), { method: 'GET', cache: 'reload' });
    replaceDisplayedImage(before, characterThumbnail(id));
    return true;
}

/** @param {string} id of a cached character */
const characterImage = id => `/characters/${encodeURIComponent(charactersStore.get(id)?.avatar ?? '')}`;

/**
 * @param {string} id of a cached character
 */
export async function removeCharacterAvatar(id) {
    if (!charactersStore.get(id)?.thumbnail) return;
    const confirmed = await Popup.show.confirm(t`Remove the character's avatar?`, t`It will show the default image until you upload a new one.`);
    if (!confirmed) return;
    const before = characterThumbnail(id);
    const response = await fetch('/api/characters/remove-avatar', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ character: id }),
    });
    if (!response.ok) {
        toastr.error(t`The avatar was not removed.`);
        return;
    }
    await getOneCharacter(id);
    await characterSaved(charactersStore.get(id));
    await fetch(characterImage(id), { method: 'GET', cache: 'reload' });
    replaceDisplayedImage(before, characterThumbnail(id));
}

/**
 * @param {string} id of a cached character
 */
export async function adjustCharacterCrop(id) {
    const character = charactersStore.get(id);
    if (!character) return;
    const chosen = await adjustCrop(characterImage(id), character.data?.extensions?.avatar_crop ?? null);
    if (!chosen) return;
    const before = characterThumbnail(id);
    const response = await fetch('/api/characters/crop', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ character: id, crop: chosen.crop }),
    });
    if (!response.ok) {
        toastr.error(t`The crop was not saved.`);
        return;
    }
    await getOneCharacter(id);
    replaceDisplayedImage(before, characterThumbnail(id));
}

/**
 * @param {string} before
 * @param {string} after
 */
export function replaceDisplayedImage(before, after) {
    if (before === after) return;
    for (const img of document.querySelectorAll('img')) {
        if (img.getAttribute('src') === before) img.setAttribute('src', after);
    }
}

/**
 * @param {string | { id?: string, thumbnail?: string | null, thumbnail_still?: string | null } | undefined | null} character itself or its id
 * @returns {{ thumbnail: string, thumbnail_still: string | undefined }}
 */
function characterThumbnails(character) {
    const id = typeof character === 'string' ? character : character?.id;
    const own = typeof character === 'object' && character?.thumbnail ? character : id ? charactersStore.get(id) : undefined;
    return { thumbnail: own?.thumbnail ?? default_avatar, thumbnail_still: own?.thumbnail ? own?.thumbnail_still ?? undefined : undefined };
}

/**
 * @param {string | { id?: string, thumbnail?: string | null, thumbnail_still?: string | null } | undefined | null} character itself or its id
 * @returns {string}
 */
export function characterThumbnail(character) {
    const { thumbnail, thumbnail_still } = characterThumbnails(character);
    return displayedThumbnail(thumbnail, thumbnail_still) ?? default_avatar;
}

/**
 * @param {string} macroName
 * @param {{ avatar?: string, name?: string }} character
 * @returns {import('./scripts/macro-pill.js').MacroPerson | null}
 */
function macroPerson(macroName, { avatar, name } = {}) {
    const which = macroName.toLowerCase();
    if (which === 'user') {
        return { name: name1, avatarUrl: personaThumbnail(user_avatar), about: '' };
    }
    if (which !== 'char') return null;
    const found = (avatar ? charactersStore.get(avatar) : undefined)
        ?? (name ? characters.find(c => c?.name === name) : undefined);
    if (!found) return null;
    return { name: name || found.name, avatarUrl: characterThumbnail(found), about: '' };
}

export function buildAvatarList(block, entities, { templateId = 'inline_avatar_template', empty = true, interactable = false, highlightFavs = true } = {}) {
    if (empty) {
        block.empty();
    }

    for (const entity of entities) {
        const id = entity.id;

        // Populate the template
        const avatarTemplate = $(`#${templateId} .avatar`).clone();

        const this_avatar = characterThumbnail(entity.item);

        avatarTemplate.attr('data-type', entity.type);
        if (entity.type === 'character') {
            avatarTemplate.attr('data-avatar', id);
        }
        avatarTemplate.find('img').attr('src', this_avatar).attr('loading', 'lazy').attr('alt', entity.item.name);
        avatarTemplate.attr('title', `${entity.item.name}\nFile: ${entity.item.avatar}`);
        if (highlightFavs) {
            const isFav = normalizeFav(entity.item.fav);
            avatarTemplate.toggleClass('is_fav', isFav);
            avatarTemplate.find('.ch_fav').val(String(isFav));
        }

        if (entity.type === 'persona') {
            avatarTemplate.attr({ 'data-pid': id });
            avatarTemplate.find('img').attr('src', personaThumbnail(entity.item.avatar));
            avatarTemplate.attr('title', `${entity.item.name}\nFile: ${entity.item.avatar}`);
        }

        if (interactable) {
            avatarTemplate.addClass(INTERACTABLE_CONTROL_CLASS);
            avatarTemplate.toggleClass('character_select', entity.type === 'character');
        }

        block.append(avatarTemplate);
    }
}

////////// OPTIMZED MAIN API CHANGE FUNCTION ////////////

function changeMainAPI(api = main_api) {
    const selectedVal = api;
    //console.log(selectedVal);
    const apiElements = {
        'koboldhorde': {
            apiStreaming: $('#NULL_SELECTOR'),
            apiSettings: $('#kobold_api-settings'),
            apiRanges: $('#range_block'),
            maxContextElem: $('#max_context_block'),
            amountGenElem: $('#amount_gen_block'),
        },
        'kobold': {
            apiStreaming: $('#streaming_kobold_block'),
            apiSettings: $('#kobold_api-settings'),
            apiRanges: $('#range_block'),
            maxContextElem: $('#max_context_block'),
            amountGenElem: $('#amount_gen_block'),
        },
        'textgenerationwebui': {
            apiStreaming: $('#streaming_textgenerationwebui_block'),
            apiSettings: $('#textgenerationwebui_api-settings'),
            apiRanges: $('#range_block_textgenerationwebui'),
            maxContextElem: $('#max_context_block'),
            amountGenElem: $('#amount_gen_block'),
        },
        'novel': {
            apiStreaming: $('#streaming_novel_block'),
            apiSettings: $('#novel_api-settings'),
            apiRanges: $('#range_block_novel'),
            maxContextElem: $('#max_context_block'),
            amountGenElem: $('#amount_gen_block'),
        },
        'openai': {
            apiStreaming: $('#NULL_SELECTOR'),
            apiSettings: $('#openai_settings'),
            apiRanges: $('#range_block_openai'),
            maxContextElem: $('#max_context_block'),
            amountGenElem: $('#amount_gen_block'),
        },
    };
    //console.log('--- apiElements--- ');
    //console.log(apiElements);

    //first, disable everything so the old elements stop showing
    for (const apiName in apiElements) {
        const apiObj = apiElements[apiName];
        //do not hide items to then proceed to immediately show them.
        if (selectedVal === apiName) {
            continue;
        }
        apiObj.apiSettings.css('display', 'none');
        apiObj.apiRanges.css('display', 'none');
        apiObj.apiStreaming.css('display', 'none');
    }

    //then, find and enable the active item.
    //This is split out of the loop so that different apis can share settings divs
    let activeItem = apiElements[selectedVal];

    activeItem.apiStreaming.css('display', 'block');
    activeItem.apiSettings.css('display', 'block');
    activeItem.apiRanges.css('display', 'block');

    //custom because streaming has been moved up under response tokens, which exists inside common settings block
    if (selectedVal === 'novel') {
        $('#ai_module_block_novel').css('display', 'block');
    } else {
        $('#ai_module_block_novel').css('display', 'none');
    }

    $('#prompt_cost_block').toggle(selectedVal === 'textgenerationwebui' && textgen_settings.type === textgen_types.OPENROUTER);

    // Hide common settings for OpenAI
    console.debug('value?', selectedVal);
    if (selectedVal == 'openai') {
        console.debug('hiding settings?');
        $('#common-gen-settings-block').css('display', 'none');
    } else {
        $('#common-gen-settings-block').css('display', 'block');
    }

    $('body').toggleClass('chat-completion-selected', selectedVal === 'openai');

    setMainApi(selectedVal);
}

async function doOnboarding() {
    const template = $('#onboarding_template .onboarding');
    let userName = await callGenericPopup(template, POPUP_TYPE.INPUT, currentUser?.name || name1, { wider: true, cancelButton: false });

    if (userName) {
        userName = String(userName).replace('\n', ' ');
        onceStarted(page => void page.personas.nameInUse(userName).then(named => {
            if (!named.ok) toastr.error(named.error);
        }));
    }
}

function reloadLoop() {
    const MAX_RELOADS = 5;
    let reloads = Number(sessionStorage.getItem('reloads') || 0);
    if (reloads < MAX_RELOADS) {
        reloads++;
        sessionStorage.setItem('reloads', String(reloads));
        window.location.reload();
    }
}

/** @type {{data: any}|null} */
let rawSettingsCache = null;
/** @type {Promise<any>|null} */
let rawSettingsFetchPromise = null;

/**
 * @param {object} [options]
 * @param {boolean} [options.force=false]
 * @returns {Promise<any>}
 */
function fetchRawSettings({ force = false } = {}) {
    if (force) {
        rawSettingsCache = null;
    }

    if (rawSettingsCache) {
        return Promise.resolve(rawSettingsCache.data);
    }

    if (rawSettingsFetchPromise) {
        return rawSettingsFetchPromise;
    }

    rawSettingsFetchPromise = (async () => {
        try {
            const response = await fetch('/api/settings/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({}),
                cache: 'no-cache',
            });

            if (!response.ok) {
                throw new Error('Error getting settings');
            }

            const data = await response.json();
            rawSettingsCache = { data };
            return data;
        } finally {
            rawSettingsFetchPromise = null;
        }
    })();

    return rawSettingsFetchPromise;
}

//MARK: getSettings()
///////////////////////////////////////////
async function getSettings(initLoaderHandle = null, onStageChange = null, { force = false } = {}) {
    let data;
    try {
        data = await fetchRawSettings({ force });
        startLibraryChangesAt(Number(data?.libraryChangesSeq));
    } catch (error) {
        reloadLoop();
        toastr.error(t`Settings could not be loaded after multiple attempts. Please try again later.`);
        throw error;
    }
    return await applySettings(data, initLoaderHandle, onStageChange);
}

async function applySettings(data, initLoaderHandle = null, onStageChange = null) {
    let onboarded = false;
    if (data.result != 'file not find' && data.settings) {
        knownServerSettingsHash = data.settingsHash;
        settings = JSON.parse(data.settings);
        Object.assign(serverKeyHashes, data.keyHashes);
        takeTextCounts(data.text_counts);

        accountStorage.init(settings?.accountStorage);
        takeViewState(data.view);
        await setUserControls(data.enable_accounts);
        setRequestCompressionConfig(data.request_compression);

        // Allow subscribers to mutate settings
        await eventSource.emit(event_types.SETTINGS_LOADED_BEFORE, settings);

        if (!newUiStarted()) {
            setAmountGen(settings.amount_gen);
            if (settings.max_context !== undefined)
                setMaxContext(parseInt(settings.max_context));
        }

        // Kobold
        loadKoboldSettings(settings.kai_settings ?? settings, settings);

        // Novel
        loadNovelSettings(settings.nai_settings ?? settings);

        // TextGen
        await loadTextGenSettings(settings);

        // OpenAI
        loadOpenAISettings(settings.oai_settings ?? settings);

        // Horde
        loadHordeSettings(settings);

        // Load power user settings
        await loadPowerUserSettings(settings);

        // Apply theme toggles from power user settings
        applyPowerUserSettings();

        // Load character tags
        await loadTagsFromServer();

        // Allow subscribers to mutate settings

        //Load which API we are using
        if (settings.main_api == undefined) {
            settings.main_api = 'kobold';
        }

        if (settings.main_api == 'poe') {
            settings.main_api = 'openai';
        }

        setMainApi(settings.main_api);
        changeMainAPI();

        //Load User's Name and Avatar

        //Load the active character and group
        setActiveCharacterAndGroupFromSettings(settings.active_character, settings.active_group);

        takeCharLore(settings.world_info_settings ?? settings);

        initMacroTooltips();
        setCharacterAvatarUrl(avatar => characterThumbnail(avatar));

        Object.assign(extension_settings, settings.extension_settings ?? {});

        firstRun = !!settings.firstRun;

        if (firstRun) {
            await initLoaderHandle?.hide();
            await doOnboarding();
            firstRun = false;
            saveSettingsDebounced('firstRun');
            onboarded = true;
        }
    }

    if (!onboarded) {
        lastSavedSettings = savedForm(settingsPayload());
    }

    settingsReady = true;
    await eventSource.emit(event_types.SETTINGS_LOADED);
}

//MARK: saveSettings()
/**
 * @param {...string} keys Changed settings keys; none means a full save.
 */
export async function saveSettings(...keys) {
    const save = noteSettingsKeys(keys);
    if (!save.full && !_settingsSaveWindow.full) {
        cancelDebounce(_debouncedSaveImpl);
        _settingsSaveWindow = { full: false };
    }
    return runSettingsSave(save);
}

/** Resolves once the server has the settings changed so far, or the user was told why not. */
export async function settingsStored() {
    const { full } = _settingsSaveWindow;
    if (!full && pendingSettingsKeys.size === 0) return _saveQueue;
    cancelDebounce(_debouncedSaveImpl);
    _settingsSaveWindow = { full: false };
    return runSettingsSave({ full });
}

/**
 * @param {string[]} keys
 * @returns {{ full: boolean }}
 */
function noteSettingsKeys(keys) {
    for (const key of keys) pendingSettingsKeys.add(key);
    return { full: keys.length === 0 };
}

/**
 * @param {{ full: boolean }} save
 */
async function runSettingsSave({ full }) {
    if (!settingsReady) {
        console.warn('Settings not ready, scheduling another save');
        scheduleSettingsSave({ full });
        return;
    }

    const run = () => performSave({ full });
    const queued = _saveQueue.then(run, run);
    _saveQueue = queued.catch(() => {});
    return queued;
}

/**
 * @returns {Record<string, any>}
 */
function settingsPayload() {
    return {
        firstRun: firstRun,
        active_character: active_character,
        active_group: active_group,
        amount_gen: amount_gen,
        max_context: max_context,
        main_api: main_api,
        textgenerationwebui_settings: textgen_settings,
        horde_settings: horde_settings,
        power_user: power_user,
        extension_settings: extension_settings,
        nai_settings: nai_settings,
        kai_settings: kai_settings,
        oai_settings: oai_settings,
    };
}

/**
 * `payload` without `SERVER_OWNED` and `PAGE_SETTINGS` paths, which a full save doesn't write: the page reads them
 * from the server.
 * @param {Record<string, any>} payload
 * @returns {Record<string, any>}
 */
function savedForm(payload) {
    const saved = JSON.parse(JSON.stringify(payload));
    for (const path of [...SERVER_OWNED, ...PAGE_SETTINGS]) {
        const dot = path.lastIndexOf('.');
        const parent = getAtPath(saved, path.slice(0, dot));
        if (parent !== null && typeof parent === 'object') delete parent[path.slice(dot + 1)];
    }
    return saved;
}

/**
 * Whether `form` equals `lastSavedSettings`, ignoring key order.
 * @param {Record<string, any>} form
 * @returns {boolean}
 */
function savesNothing(form) {
    return lastSavedSettings !== null && JSON.stringify(sortedKeys(form)) === JSON.stringify(sortedKeys(lastSavedSettings));
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function sortedKeys(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(sortedKeys);
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedKeys(value[key])]));
}

/**
 * Writes server-confirmed values into `lastSavedSettings`.
 * @param {Record<string, any>} values by settings key or dotted path
 */
function holdSavedValues(values) {
    if (lastSavedSettings === null) return;
    for (const [path, value] of Object.entries(values)) {
        const held = {};
        setAtPath(held, path, value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
        const kept = getAtPath(savedForm(held), path);
        if (kept !== undefined) {
            setAtPath(lastSavedSettings, path, kept);
            continue;
        }
        const dot = path.lastIndexOf('.');
        const parent = dot === -1 ? lastSavedSettings : getAtPath(lastSavedSettings, path.slice(0, dot));
        if (parent !== null && typeof parent === 'object') delete parent[path.slice(dot + 1)];
    }
}

/**
 * Marks the page's current values at `paths` as server-confirmed, after taking them from the server.
 * @param {string[]} paths
 */
export function settingsTaken(paths) {
    const payload = settingsPayload();
    holdSavedValues(Object.fromEntries(paths.map(path => [path, getAtPath(payload, path)])));
}

/** Last applied JSON of each `HeldSettings` part, by part name. */
const heldShown = new Map();

/**
 * Applies `HeldSettings` the server resolved for this window's range. Parts with unsent local changes are skipped
 * until a later push.
 * @param {{ connection: Record<string, unknown>, templates: Record<string, Record<string, any>>, apis: Record<string, Record<string, any>>, completions: Record<'oai_settings' | 'textgenerationwebui_settings', Record<string, unknown>>, theme: Record<string, unknown>, hashes: Record<string, number> }} held
 */
async function heldFromServer(held) {
    const taken = connectionFromServer(held.connection, held.hashes);
    /** @type {Record<string, [string[], (values: Record<string, any>) => unknown]>} */
    const parts = {
        instruct: [['power_user.instruct'], instructFromServer],
        context: [['power_user.context'], contextFromServer],
        sysprompt: [['power_user.sysprompt'], sysPromptFromServer],
        reasoning: [['power_user.reasoning'], reasoningFromServer],
        nai_settings: [['nai_settings'], loadNovelPreset],
        kai_settings: [['kai_settings'], koboldFromServer],
    };
    for (const [part, values] of [...Object.entries(held.templates), ...Object.entries(held.apis)]) {
        const [paths, show] = parts[part];
        const json = JSON.stringify(values);
        if (heldShown.get(part) === json || settingsPending(paths)) continue;
        heldShown.set(part, json);
        settingsHashesStored(held.hashes, paths);
        await show(values);
        taken.push(...paths);
    }
    // Completion settings and theme are applied per key, skipping keys that already match or have unsent changes.
    const payload = settingsPayload();
    /** @type {[string, Record<string, unknown>, (values: Record<string, any>) => unknown][]} */
    const keyed = [
        ['oai_settings', held.completions.oai_settings, chatCompletionFromServer],
        ['textgenerationwebui_settings', held.completions.textgenerationwebui_settings, textGenFromServer],
        ['power_user', held.theme, themeFromServer],
    ];
    for (const [object, values, show] of keyed) {
        const keys = Object.keys(values).filter(key => JSON.stringify(getAtPath(payload, `${object}.${key}`)) !== JSON.stringify(values[key]) && !settingsPending([`${object}.${key}`]));
        if (keys.length === 0) continue;
        const paths = keys.map(key => `${object}.${key}`);
        settingsHashesStored(held.hashes, paths);
        await show(Object.fromEntries(keys.map(key => [key, structuredClone(values[key])])));
        taken.push(...paths);
    }
    settingsTaken(taken);
}

/**
 * Applies the server-resolved connection settings, skipping paths with unsent local changes.
 * @param {Record<string, unknown>} values by settings path
 * @param {Record<string, number>} hashes server key hashes
 * @returns {string[]} the paths applied
 */
function connectionFromServer(values, hashes) {
    const payload = settingsPayload();
    const taken = Object.keys(values).filter(path => JSON.stringify(getAtPath(payload, path)) !== JSON.stringify(values[path]) && !settingsPending([path]));
    if (taken.length === 0) return taken;
    const typeBefore = textgen_settings.type;
    for (const path of taken) {
        const value = structuredClone(values[path]);
        if (path === 'main_api') setMainApi(value);
        else setAtPath(payload, path, value);
    }
    if (taken.includes('main_api') || textgen_settings.type !== typeBefore) changeMainAPI();
    settingsHashesStored(hashes, taken);
    return taken;
}

/**
 * Builds a `/api/settings/save-partial` body: values at `dirtyKeys` plus their `serverKeyHashes`.
 * @param {Record<string, any>} payload
 * @param {string[]} dirtyKeys
 * @returns {{ keys: Record<string, any>, expectedHashes: Record<string, number> }|null}
 */
function partialChangesOf(payload, dirtyKeys) {
    /** @type {Record<string, any>} */
    const partialPayload = {};
    for (const key of dirtyKeys) {
        if (key.includes('.')) {
            const topLevel = key.split('.')[0];
            if (topLevel in payload) {
                const value = getAtPath(payload, key);
                if (value !== undefined) {
                    partialPayload[key] = value;
                }
            }
        } else if (key in payload && payload[key] !== undefined) {
            partialPayload[key] = payload[key];
        }
    }
    if (Object.keys(partialPayload).length === 0) {
        return null;
    }
    /** @type {Record<string, number>} */
    const expectedHashes = {};
    for (const key of Object.keys(partialPayload)) {
        if (key in serverKeyHashes) {
            expectedHashes[key] = serverKeyHashes[key];
        }
    }
    return { keys: partialPayload, expectedHashes };
}

/**
 * Removes unsent settings changes from the pending save so a request can carry them; the server applies them before
 * handling the request.
 * @returns {{ keys: Record<string, any>, expectedHashes: Record<string, number>, displayedMacros?: ReturnType<typeof displayedMessageMacros> }|undefined}
 *   `displayedMacros` asks the response to include those macros' new values
 */
function takePendingSettingsChanges() {
    if (!settingsReady) return undefined;
    const { full } = _settingsSaveWindow;
    _settingsSaveWindow = { full: false };
    const payload = settingsPayload();
    const dirtyKeys = full ? Object.keys(payload) : [...pendingSettingsKeys];
    pendingSettingsKeys.clear();
    const changes = partialChangesOf(payload, dirtyKeys);
    return changes ? { ...changes, displayedMacros: displayedMessageMacros() } : undefined;
}

/**
 * Requeues changes from takePendingSettingsChanges() whose request failed.
 * @param {{ keys: Record<string, any> }} changes
 */
function returnPendingSettingsChanges(changes) {
    scheduleSettingsSave(noteSettingsKeys(Object.keys(changes.keys)));
}

/**
 * Handles the receipt for applied settings changes, from a save or a request that carried them.
 * @param {{ keyHashes?: Record<string, number>, settingsHash?: number, text_counts?: any, card_token_counts?: any, macro_values?: any }} saveReceipt
 * @param {Record<string, any>} sent by key, as sent
 */
async function noteSettingsChangesSaved(saveReceipt, sent) {
    holdSavedValues(sent);
    if ('macro_values' in saveReceipt) replaceMacroValues(saveReceipt.macro_values);
    if (!takeServerKeyHashes(saveReceipt.keyHashes, Object.keys(sent).map(key => key.split('.')[0]))) {
        for (const [key, value] of Object.entries(sent)) {
            seedSettingsHashes(value, key);
        }
    }
    if (saveReceipt.settingsHash != null) {
        knownServerSettingsHash = saveReceipt.settingsHash;
    }
    takeTextCounts(saveReceipt.text_counts);
    await eventSource.emit(event_types.SETTINGS_UPDATED);
}

/**
 * Handles a 409 on settings changes: another tab or device changed the same keys. Reloads settings.
 * @param {string[]} [conflictingKeys]
 */
async function settingsChangesConflicted(conflictingKeys) {
    console.warn('Partial settings save rejected, conflicting keys:', conflictingKeys);
    toastr.warning(t`Settings were changed in another tab or device. Refreshing - please reapply your change.`, t`Settings save rejected`);
    await getSettings(null, null, { force: true });
}


/**
 * @param {{ full: boolean }} save
 */
async function performSave({ full }) {
    const dirtyKeys = full ? null : [...pendingSettingsKeys];
    pendingSettingsKeys.clear();
    if (dirtyKeys && dirtyKeys.length === 0) {
        return;
    }

    const payload = settingsPayload();
    const payloadString = JSON.stringify(payload);

    if (dirtyKeys) {
        const changes = partialChangesOf(payload, dirtyKeys);
        if (!changes) {
            return;
        }
        const { keys: partialPayload, expectedHashes } = changes;

        try {
            const result = await fetch('/api/settings/save-partial', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ keys: partialPayload, expectedHashes, displayed_macros: displayedMessageMacros() }),
                cache: 'no-cache',
            });

            if (result.status === 409) {
                const rejected = await result.json().catch(() => ({}));
                await settingsChangesConflicted(rejected.conflictingKeys);
                return;
            }

            if (!result.ok) {
                throw new Error(`Failed to save partial settings: ${result.statusText}`);
            }

            await noteSettingsChangesSaved(await result.json().catch(() => ({})), partialPayload);
        } catch (error) {
            console.error('Error saving settings:', error);
            toastr.error(t`Check the server connection and reload the page to prevent data loss.`, t`Settings could not be saved`);
        }
    } else {
        const form = savedForm(JSON.parse(payloadString));
        if (savesNothing(form)) {
            return;
        }
        try {
            const headers = getRequestHeaders();
            if (knownServerSettingsHash !== null) {
                headers['X-Settings-Hash'] = String(knownServerSettingsHash);
            }
            const saveSettingsRequest = await compressRequest({
                method: 'POST',
                headers: headers,
                body: payloadString,
                cache: 'no-cache',
            });
            const result = await fetch('/api/settings/save', saveSettingsRequest);

            if (result.status === 409) {
                console.warn('Settings save rejected: local view of settings was stale, refreshing from server.');
                toastr.warning(t`Settings were changed in another tab or device. Refreshing - please reapply your change.`, t`Settings save rejected`);
                await getSettings(null, null, { force: true });
                return;
            }

            if (!result.ok) {
                throw new Error(`Failed to save settings: ${result.statusText}`);
            }

            lastSavedSettings = form;
            const saveResponse = await result.json().catch(() => ({}));
            if (!takeServerKeyHashes(saveResponse.keyHashes, null)) seedSettingsHashes(payload);
            if (saveResponse.settingsHash != null) {
                knownServerSettingsHash = saveResponse.settingsHash;
            }
            takeTextCounts(saveResponse.text_counts);
            await eventSource.emit(event_types.SETTINGS_UPDATED);
        } catch (error) {
            console.error('Error saving settings:', error);
            toastr.error(t`Check the server connection and reload the page to prevent data loss.`, t`Settings could not be saved`);
        }
    }
}

/**
 * Upstream API used by extensions. Both values are server-owned: `fitContext` unlocks the context past the locked
 * limit when needed. Resolves once the server has stored them.
 * @param {{ genamt?: number, max_length?: number }} preset Preset object
 * @returns {Promise<void>}
 */
export function setGenerationParamsFromPreset(preset) {
    return (async () => {
        if (preset.max_length !== undefined) await newUi().settings.fitContext(Number(preset.max_length));
        if (preset.genamt !== undefined) await newUi().settings.setValue('amount_gen', Number(preset.genamt));
    })();
}

/**
 * @param {import('/ui/entry.js').NewUi['settings']} settings
 */
function bindSharedSettings(settings) {
    settings.bind(power_user, 'power_user');
    settings.bind(kai_settings, 'kai_settings');
    settings.bind(nai_settings, 'nai_settings');
    settings.mirror('amount_gen', value => setAmountGen(Number(value)));
    settings.mirror('max_context', value => setMaxContext(Number(value)));
    settings.watch(['power_user.max_context_unlocked'], () => switchMaxContextSize());
}

/**
 * @param {File} file
 * @returns {Promise<string>}
 */
async function uploadEditorImage(file) {
    const extension = /\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? '';
    const response = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ name: `${Date.now()}_${getStringHash(file.name)}${extension}`, data: (await getBase64Async(file)).split(',')[1] }),
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).path;
}

function onDrawersChanged() {
    onDrawerVisibilityChanged();
}

function onDrawerVisibilityChanged() {
    onCharacterListsMaybeVisible();
}

/**
 * @param {string} contentId
 */
export function frontDrawer(contentId) {
    onDrawersChanged();
    autosizeTextareas(document.getElementById(contentId) ?? document);
}


function closeDrawerContent(content) {
    content.classList.replace('openDrawer', 'closedDrawer');
    onDrawersChanged();
}

function closeDrawers() {
    const open = document.querySelectorAll('.openDrawer');
    if (open.length === 0) return;
    document.querySelectorAll('.openIcon').forEach(el => el.classList.replace('openIcon', 'closedIcon'));
    open.forEach(closeDrawerContent);
}

/**
 * Uncovers `#sheld` after a tab is shown: closes auto popovers and drawers. Modal dialogs are left alone;
 * `parkTabDialogs` hides them per tab.
 */
export function uncoverSheld() {
    for (const popover of document.querySelectorAll('[popover="auto"]:popover-open')) {
        /** @type {HTMLElement} */ (popover).hidePopover();
    }
    for (const content of document.querySelectorAll('.openDrawer')) {
        getDrawerIcon(content)?.classList.replace('openIcon', 'closedIcon');
        closeDrawerContent(content);
    }
}

/**
 * @param {Element} content
 * @returns {Element|null}
 */
function getDrawerIcon(content) {
    return content.parentElement?.querySelector(':scope > .drawer-toggle .drawer-icon') ?? null;
}

/**
 * @param {Element} content
 * @returns {number}
 */
function closeOtherDrawers(content) {
    const ownIcon = getDrawerIcon(content);
    document.querySelectorAll('.openIcon').forEach(el => {
        if (el !== ownIcon) el.classList.replace('openIcon', 'closedIcon');
    });
    let closed = 0;
    document.querySelectorAll('.openDrawer').forEach(el => {
        if (el === content) return;
        closeDrawerContent(el);
        closed++;
    });
    return closed;
}

const GREETING_DEFAULT_POSITION_KEY = 'greeting_default_position';


/**
 * @param {import('../src/greeting-list.js').GreetingsModel} model
 * @returns {{firstMes: string, alternateGreetings: string[], greetingDefaultPosition: number|null}}
 */
function greetingsModelToCardFields({ greetings, defaultIndex }) {
    if (defaultIndex === null || defaultIndex === undefined) {
        return { firstMes: '', alternateGreetings: greetings.slice(), greetingDefaultPosition: null };
    }
    const clampedIndex = Math.max(0, Math.min(defaultIndex, greetings.length - 1));
    const firstMes = greetings[clampedIndex] ?? '';
    const alternateGreetings = greetings.filter((_, i) => i !== clampedIndex);
    return { firstMes, alternateGreetings, greetingDefaultPosition: clampedIndex };
}

/**
 * @param {object} character
 * @param {import('../src/greeting-list.js').GreetingsModel} model
 */
function applyGreetingsModelToCharacter(character, model) {
    const fields = greetingsModelToCardFields(model);
    const alternateGreetings = stripEmptyAlternateGreetings(fields.alternateGreetings, 'greeting op sync');
    character.first_mes = fields.firstMes;
    character.data = character.data ?? {};
    character.data.first_mes = fields.firstMes;
    character.data.alternate_greetings = alternateGreetings;
    character.data.extensions = character.data.extensions ?? {};
    if (fields.greetingDefaultPosition === null) {
        delete character.data.extensions[GREETING_DEFAULT_POSITION_KEY];
    } else {
        character.data.extensions[GREETING_DEFAULT_POSITION_KEY] = fields.greetingDefaultPosition;
    }
}

/**
 * @typedef {object} GreetingOpResult
 * @property {true} ok
 * @property {string[]} greetings
 * @property {number[]} ids `ids[k]` is the id of `greetings[k]`
 * @property {number[]} hashes
 * @property {number|null} defaultPosition
 * @property {number} [id] id of the greeting the operation added or changed
 * @property {string} [baseRevision]
 * @property {string} [revision]
 * @property {{ id: number, text: string, hash: number }} [edit]
 * @property {any} firstMessage the response; carries the tree's first-message state when the server sent it
 */

/**
 * @typedef {object} GreetingSaveRun
 * @property {object|null} character
 */

/**
 * @param {string[]} alternateGreetings
 * @param {string} context
 */
function stripEmptyAlternateGreetings(alternateGreetings, context) {
    const filtered = alternateGreetings.filter(greeting => greeting !== '');
    const dropped = alternateGreetings.length - filtered.length;
    if (dropped > 0) {
        console.warn(`stripEmptyAlternateGreetings: dropped ${dropped} empty entr${dropped === 1 ? 'y' : 'ies'} (${context}); callers should never pass empty greetings`);
    }
    return filtered;
}


/**
 * @param {string} avatar
 * @param {{ greetings: string[], ids: number[], hashes: number[], defaultPosition: number|null }} card
 */
export function applyServerGreetings(avatar, card) {
    const character = charactersStore.get(avatar);
    if (!character) return;
    applyGreetingsModelToCharacter(character, { greetings: card.greetings, defaultIndex: card.defaultPosition });
    character.card_greetings = { ids: card.ids.slice(), texts: card.greetings.slice(), default_index: card.defaultPosition, hashes: card.hashes.slice() };
    charactersStore.update(character.avatar, character);
    void characterSaved(character);
}


/**
 * @param {string|null} header
 */
function warnUnassignedCreateTags(header) {
    if (!header) return;
    let ids = [];
    try {
        ids = JSON.parse(header);
    } catch {
        return;
    }
    if (!Array.isArray(ids) || ids.length === 0) return;
    const names = ids.map(id => tagsStore.get(id)?.name ?? id);
    toastr.warning(t`The character was created without these tags:` + ` ${names.join(', ')}`, t`Tags not added`);
}


/**
 * @param {Event} [event] Ctrl, Alt, Cmd or middle click opens the editor in a new tab
 */
export async function openNewCharacter(event) {
    const error = await newUi().characterEditor.create(event);
    if (error !== null) toastr.warning(error);
}

/**
 * Creates a character from the editor page's `MadeCharacter` (packages/features/character-editor/page/ports.ts) and
 * links its extra books. Toasts on failure and on tags the server couldn't assign.
 * @param {import('@st/character-editor/page').MadeCharacter} made
 * @returns {Promise<string | null>} its id; null on failure
 */
export async function createNewCharacter(made) {
    if (!settingsReady) {
        console.warn('Settings not ready, aborting character creation.');
        return null;
    }
    const name = made.name.trim();
    if (name.length === 0) {
        toastr.error(t`Name is required`);
        return null;
    }
    const { firstMes, alternateGreetings, greetingDefaultPosition } = greetingsModelToCardFields({ greetings: made.greetings, defaultIndex: made.defaultAt });
    const formData = new FormData();
    formData.set('ch_name', name);
    for (const [field, value] of Object.entries(made.text)) {
        formData.set(field === 'depth_prompt' ? 'depth_prompt_prompt' : field, value);
    }
    formData.set('first_mes', firstMes);
    for (const value of alternateGreetings) formData.append('alternate_greetings', value);
    for (const tagId of made.tags) formData.append('tag_ids', tagId);
    formData.set('tag_uses', JSON.stringify(Object.fromEntries(Object.entries(made.tagUses).filter(([id]) => made.tags.includes(id)))));
    formData.set('talkativeness', String(made.values.talkativeness ?? talkativeness_default));
    formData.set('depth_prompt_depth', String(made.values.depth_prompt_depth ?? depth_prompt_depth_default));
    formData.set('depth_prompt_role', String(made.values.depth_prompt_role ?? depth_prompt_role_default));
    formData.set('world', made.world ?? '');
    formData.set('fav', String(made.fav));
    formData.set('extensions', JSON.stringify(greetingDefaultPosition === null ? {} : { [GREETING_DEFAULT_POSITION_KEY]: greetingDefaultPosition }));
    if (made.image !== null) {
        const blob = await (await fetch(made.image)).blob();
        const file = new File([blob], `avatar.${blob.type.split('/')[1] || 'png'}`, { type: blob.type });
        formData.set('avatar', await ensureImageFormatSupported(file));
    }
    const crop = made.image !== null && made.crop ? `?crop=${encodeURIComponent(JSON.stringify(made.crop))}` : '';
    try {
        const response = await fetch(`/api/characters/create${crop}`, {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: formData,
            cache: 'no-cache',
        });
        if (!response.ok) throw new Error(`/api/characters/create responded ${response.status}`);
        const { character, avatar } = await response.json();
        if (made.extraBooks.length > 0) await sendAuxBooksOp({ id: character, avatar }, 'set', made.extraBooks);
        warnUnassignedCreateTags(response.headers.get('X-Unassigned-Tag-Ids'));
        return character;
    } catch (error) {
        console.error('Error creating character', error);
        toastr.error(t`Failed to create character`);
        return null;
    }
}

/**
 * @param {string} id the character's
 * @param {File} file
 * @returns {Promise<boolean>}
 */
async function saveCharacterAvatar(id, file) {
    try {
        const avatarFormData = new FormData();
        avatarFormData.append('avatar', await ensureImageFormatSupported(file));
        avatarFormData.append('character', id);

        const avatarFetchResult = await fetch('/api/characters/edit-avatar', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: avatarFormData,
            cache: 'no-cache',
        });

        if (!avatarFetchResult.ok) {
            toastr.error(t`Failed to upload the new avatar image.`, t`Avatar not saved`);
            return false;
        }

        $('#add_avatar_button').replaceWith(
            $('#add_avatar_button').val('').clone(true),
        );

        await getOneCharacter(id);
        await characterSaved(charactersStore.get(id));
        return true;
    } catch (error) {
        console.error('Failed to save the avatar image', error);
        toastr.error(t`Something went wrong while saving the avatar, or the image file provided was in an invalid format. Double check that the image is not a webp.`);
        return false;
    }
}

const IMPORTS_IN_FLIGHT = 4;
const characterImportExtensions = new Set(['json', 'png', 'webp', 'jpg', 'jpeg', 'yaml', 'yml', 'charx', 'byaf']);

/**
 * Imports supported files dropped into the app window. Up to `IMPORTS_IN_FLIGHT` uploads run at once in batch mode;
 * results are applied to charactersStore in file order; the server brings each card's tags in.
 * @param {File[]} files Array of files to process
 * @param {object} [options]
 * @param {Map<File, string>} [options.over] id of the character a file's card replaces the card of
 * @param {Map<File, string>} [options.sourceUrls] source URL or id per file, included in import errors
 */
export async function processDroppedFiles(files, { over = new Map(), sourceUrls = new Map() } = {}) {
    const importable = files.filter(file => {
        const extension = file.name.split('.').pop().toLowerCase();
        if (characterImportExtensions.has(extension)) {
            return true;
        }
        toastr.warning(t`Unsupported file type: ` + file.name);
        return false;
    });

    if (importable.length === 0) {
        return;
    }

    const useBatchImportMode = importable.length > 1;
    if (useBatchImportMode) {
        await beginMetadataBatchImport();
    }

    /** @type {string | null} */
    let lastImported = null;
    let duplicateCount = 0;
    let droppedGreetings = 0;
    let cardsWithDroppedGreetings = 0;

    const ahead = useBatchImportMode ? IMPORTS_IN_FLIGHT : 1;
    /** @type {ReturnType<typeof importCharacter>[]} */
    const started = [];
    const start = (/** @type {number} */ i) => {
        if (i >= importable.length) return;
        const file = importable[i];
        started[i] = importCharacter(file, { over: over.get(file), sourceUrl: sourceUrls.get(file) });
        started[i].catch(() => {});
    };

    try {
        for (let i = 0; i < ahead; i++) start(i);
        for (let i = 0; i < importable.length; i++) {
            const result = await started[i];
            start(i + ahead);

            if (!result) {
                continue;
            }

            if (result.duplicate) {
                duplicateCount++;
                continue;
            }

            applyImportedCharacter(result.card);
            lastImported = result.character;
            if (result.droppedGreetings > 0) {
                droppedGreetings += result.droppedGreetings;
                cardsWithDroppedGreetings++;
            }

            mergeServerTagDefinitions(result.tagDefinitions, result.tagNameStyles);
            await assignOpenFolderTags(result.character, charactersPageList()?.filter);
            const tagsAdded = Array.isArray(result.card.tag_ids) && result.card.tag_ids.length > 0;

            const charName = result.card.name || characterBasename(result.card.avatar);
            const toastMessage = over.has(importable[i])
                ? (tagsAdded ? t`Replaced character '${charName}' (tags imported)` : t`Replaced character '${charName}'`)
                : (tagsAdded ? t`Imported character '${charName}' (tags imported)` : t`Imported character '${charName}'`);
            toastr.success(toastMessage);
        }
    } finally {
        if (useBatchImportMode) {
            await endMetadataBatchImport();
        }
    }

    if (lastImported !== null) {
        const session = takeCharactersPageStart();
        const revealed = lastImported;
        // Set a timeout so multiple flashes don't overlap
        clearTimeout(importFlashTimeout);
        importFlashTimeout = setTimeout(() => void revealInCharactersPage(revealed, { session }), 250);
    }

    if (droppedGreetings > 0) {
        toastr.info(cardsWithDroppedGreetings > 1
            ? t`${cardsWithDroppedGreetings} cards had duplicate greetings (${droppedGreetings} in all); kept one of each.`
            : droppedGreetings === 1
                ? t`This card had a duplicate greeting; kept the first.`
                : t`This card had ${droppedGreetings} duplicate greetings; kept one of each.`, t`Import`);
    }

    if (duplicateCount > 0) {
        toastr.info(t`Skipped ${duplicateCount} duplicate character(s) already in your library.`, t`Import`);
    }
}

async function beginMetadataBatchImport() {
    try {
        const result = await fetch('/api/characters/metadata/batch-import/begin', {
            method: 'POST',
            headers: getRequestHeaders(),
        });
        if (!result.ok) {
            throw new Error(`Failed to begin batch-import mode: ${result.statusText}`);
        }
    } catch (error) {
        console.error('Error beginning metadata batch-import mode', error);
    }
}

async function endMetadataBatchImport() {
    try {
        const result = await fetch('/api/characters/metadata/batch-import/end', {
            method: 'POST',
            headers: getRequestHeaders(),
        });
        if (!result.ok) {
            throw new Error(`Failed to end batch-import mode: ${result.statusText}`);
        }
    } catch (error) {
        console.error('Error ending metadata batch-import mode', error);
    }
}

function applyImportedCharacter(character) {
    character.shallow = false;
    if (charactersStore.has(character.id)) {
        charactersStore.update(character.id, character);
    } else {
        cacheCharacter(character);
    }
}

/**
 * @param {File} file File to import
 * @param {object} [options] - Options
 * @param {string} [options.over] id of the character whose card it replaces
 * @param {string} [options.sourceUrl] source URL or id, included in import errors
 * @returns {Promise<{ duplicate?: false, character: string, card: Record<string, any>, droppedGreetings: number, tagDefinitions: object[], tagNameStyles: any } | { duplicate: true } | undefined>} undefined for an unsupported extension or a hard failure (already toasted); `{ duplicate: true }` for exact byte-identical dedup.
 */
async function importCharacter(file, { over = '', sourceUrl = '' } = {}) {
    const ext = file.name.match(/\.(\w+)$/);
    if (!ext || !characterImportExtensions.has(ext[1].toLowerCase())) {
        return;
    }

    const formData = new FormData();
    formData.append('avatar', file);
    formData.append('file_type', ext[1].toLowerCase());
    formData.append('user_name', name1);
    if (over) formData.append('over', over);
    if (sourceUrl) formData.append('source_url', sourceUrl);

    try {
        const result = await fetch('/api/characters/import', {
            method: 'POST',
            body: formData,
            headers: getRequestHeaders({ omitContentType: true }),
            cache: 'no-cache',
        });

        const data = await result.json().catch(() => ({}));

        if (!result.ok || data.error) {
            const message = typeof data.error === 'string' ? data.error : `Failed to import "${file.name}": ${result.statusText}`;
            console.error('Error importing character', message);
            toastr.error(message, t`Could not import character`);
            return;
        }

        if (data.duplicate) {
            return { duplicate: true };
        }

        if (Array.isArray(data.extra_books)) {
            takeAuxBooks(characterBasename(data.card.avatar), data.extra_books);
            toastr.success(t`Imported the lorebooks this character links to`);
        }

        return {
            character: data.character, card: data.card,
            droppedGreetings: Array.isArray(data.dropped_greetings) ? data.dropped_greetings.length : 0,
            tagDefinitions: Array.isArray(data.tagDefinitions) ? data.tagDefinitions : [],
            tagNameStyles: data.tag_name_styles,
        };
    } catch (error) {
        console.error('Error importing character', error);
        toastr.error(`Failed to import "${file.name}": ${error.message}`, t`Could not import character`);
    }
}

async function importFromURL(items, files) {
    for (const item of items) {
        if (item.type === 'text/uri-list') {
            const uriList = await new Promise((resolve) => {
                item.getAsString((uriList) => { resolve(uriList); });
            });
            const uris = uriList.split('\n').filter(uri => uri.trim() !== '');
            try {
                for (const uri of uris) {
                    const request = await fetch(uri);
                    const data = await request.blob();
                    const fileName = request.headers.get('Content-Disposition')?.split('filename=')[1]?.replace(/"/g, '') || uri.split('/').pop() || 'file.png';
                    const file = new File([data], fileName, { type: data.type });
                    files.push(file);
                }
            } catch (error) {
                console.error('Failed to import from URL', error);
            }
        }
    }
}

/**
 * Deletes characters, after asking what goes along if they are or were in any states, and offers Undo. Says why if it fails.
 * @param {string[]} ids
 */
export async function deleteCharacters(ids) {
    const failure = await newUi().deleteCharacters(ids);
    if (failure !== null) toastr.error(failure, t`Nothing was deleted`);
}

/**
 * Removes deleted characters' list rows.
 * @param {{id: string, entity: object}[]} [removedCharacters] lets charactersStore report specific removals instead of a full reset
 */
export async function removeCharacterFromUI(removedCharacters = []) {
    const knownRemovals = removedCharacters.length > 0;
    await getCharacters({ silent: knownRemovals, skipPrint: knownRemovals });
    for (const { id, entity } of removedCharacters) {
        charactersStore.reportRemoved(id, entity);
        removeCharacterListRow(id);
    }
}

/**
 * Event handler to open a navbar drawer when a drawer open button is clicked.
 * Handles click events on .drawer-opener elements.
 * Opens the drawer associated with the clicked button according to the data-target attribute.
 * @returns {void}
 */
function doDrawerOpenClick() {
    const targetDrawerID = $(this).attr('data-target');
    const drawer = $(`#${targetDrawerID}`);
    const drawerToggle = drawer.find('.drawer-toggle');
    const content = drawerToggle.parent().find('.drawer-content')[0];
    const drawerIsVisible = content?.classList.contains('openDrawer') && getComputedStyle(content).visibility !== 'hidden';
    if (drawerIsVisible || drawer.hasClass('resizing')) { return; }
    doNavbarIconClick.call(drawerToggle);
}

/**
 * Event handler to open or close a navbar drawer when a navbar icon is clicked.
 * Handles click events on .drawer-toggle elements.
 * @returns {Promise<void>}
 */
export async function doNavbarIconClick() {
    const icon = $(this).find('.drawer-icon');
    const drawer = $(this).parent().find('.drawer-content');
    const drawerWasOpenAlready = $(this).parent().find('.drawer-content').hasClass('openDrawer');
    const targetDrawerID = $(this).parent().find('.drawer-content').attr('id');
    if (!drawerWasOpenAlready) {
        const closedCount = closeOtherDrawers(drawer[0]);
        if (closedCount && animation_duration) {
            await delay(animation_duration);
        }
        icon.toggleClass('openIcon closedIcon');
        drawer.toggleClass('openDrawer closedDrawer');

        frontDrawer(targetDrawerID);
    } else if (drawerWasOpenAlready) {
        icon.toggleClass('closedIcon openIcon');
        closeDrawerContent(drawer[0]);
    }
}

function addDebugFunctions() {
    registerDebugFunction('forceOnboarding', 'Force onboarding', 'Forces the onboarding process to restart.', async () => {
        firstRun = true;
        await saveSettings();
        location.reload();
    });

    registerDebugFunction('generationTest', 'Send a generation request', 'Generates text using the currently selected API.', async () => {
        const text = prompt('Input text:', 'Hello');
        console.info('Working on it...');
        const message = await generateRaw(text);
        alert(message);
    });
    registerDebugFunction('toggleEventTracing', 'Toggle event tracing', 'Useful to see what triggered a certain event.', () => {
        localStorage.setItem('eventTracing', localStorage.getItem('eventTracing') === 'true' ? 'false' : 'true');
        toastr.info('Event tracing is now ' + (localStorage.getItem('eventTracing') === 'true' ? 'enabled' : 'disabled'));
    });

    registerDebugFunction('copySetup', 'Copy ST setup to clipboard [WIP]', 'Useful data when reporting bugs', async () => {
        const getSettingsContents = settings;
        //console.log(getSettingsContents);
        const logMessage = `
\`\`\`
API: ${getSettingsContents.main_api}
API Type: ${getSettingsContents[getSettingsContents.main_api + '_settings'].type}
API server: ${getSettingsContents.api_server}
Model: ${online_status}
API Settings: ${JSON.stringify(getSettingsContents[getSettingsContents.main_api + '_settings'], null, 2)}
\`\`\`
    `;

        //console.log(getSettingsContents)
        //console.log(logMessage);

        try {
            await copyText(logMessage);
            toastr.info('Your ST API setup data has been copied to the clipboard.');
        } catch (error) {
            toastr.error('Failed to copy ST Setup to clipboard:', error);
        }
    });
}


// MARK: DOM Handlers Start
jQuery(async function () {
    $('#API-status-top').on('click', async () => {
        // The Connection page's id, pageIdOf('connection') in @st/settings/protocol.
        const opened = await newUi().tabs.openPage('settings-connection');
        if ('error' in opened) toastr.error(opened.error);
    });

    $('#prompt_layout_open').on('click', async () => {
        const opened = await newUi().tabs.openPage('settings-prompts');
        if ('error' in opened) toastr.error(opened.error);
    });

    $(document).on('click', '.character_select:not([data-search-result-id])', async function () {
        const failure = await newUi().characterActions('character.lastPoint', $(this).attr('data-avatar'));
        if (failure !== null) toastr.error(failure);
    });


    attachActions(document.getElementById('dialogue_popup_input'), {
        confirm: () => {
            if (isMobile()) return false;
            $('#dialogue_popup_ok').trigger('click');
        },
    });

    $('#dialogue_popup_ok').on('click', async function (_e) {
        dialogueCloseStop = false;
        $('#shadow_popup').transition({
            opacity: 0,
            duration: animation_duration,
            easing: animation_easing,
        });
        setTimeout(function () {
            if (dialogueCloseStop) return;
            $('#shadow_popup').css('display', 'none');
            $('#dialogue_popup').removeClass('large_dialogue_popup');
            $('#dialogue_popup').removeClass('wide_dialogue_popup');
        }, animation_duration);

        if (dialogueResolve) {
            if (popup_type == 'input') {
                dialogueResolve($('#dialogue_popup_input').val());
                $('#dialogue_popup_input').val('');
            } else {
                dialogueResolve(true);
            }

            dialogueResolve = null;
        }
    });

    $('#dialogue_popup_cancel').on('click', function (e) {
        dialogueCloseStop = false;
        $('#shadow_popup').transition({
            opacity: 0,
            duration: animation_duration,
            easing: animation_easing,
        });
        setTimeout(function () {
            if (dialogueCloseStop) return;
            $('#shadow_popup').css('display', 'none');
            $('#dialogue_popup').removeClass('large_dialogue_popup');
        }, animation_duration);

        popup_type = '';

        if (dialogueResolve) {
            dialogueResolve(false);
            dialogueResolve = null;
        }
    });


    ////////////////// OPTIMIZED RANGE SLIDER LISTENERS////////////////

    var sliderLocked = true;
    var sliderTimer;

    $('input[type=\'range\']').on('touchstart', function () {
        // Unlock the slider after 300ms
        setTimeout(function () {
            sliderLocked = false;
            $(this).css('background-color', 'var(--SmartThemeQuoteColor)');
        }.bind(this), 300);
    });

    $('input[type=\'range\']').on('touchend', function () {
        clearTimeout(sliderTimer);
        $(this).css('background-color', '');
        sliderLocked = true;
    });

    $('input[type=\'range\']').on('touchmove', function (event) {
        if (sliderLocked) {
            event.preventDefault();
        }
    });

    //////////////////////////////////////////////////////////////

    //**************************CHARACTER IMPORT EXPORT*************************//

    $('#character_import_file').on('change', async function (e) {
        $('#rm_info_avatar').html('');

        if (!(e.target instanceof HTMLInputElement)) {
            return;
        }

        if (!e.target.files.length) {
            return;
        }

        await processDroppedFiles(Array.from(e.target.files));

        // Clear the file input value to allow re-uploading the same file
        e.target.value = '';
    });
    $(document).on('click', '.drawer-opener', doDrawerOpenClick);

    $('.drawer-toggle').on('click', doNavbarIconClick);

    $('html').on('touchstart mousedown', async function (e) {
        const clickTarget = $(e.target);


        const forbiddenTargets = [
            '#shadow_popup',
            '.popup',
            '.editorLayer',
            '.view_pill_popover',
            '.st-floating',
            '.ui-widget',
            '.text_pole',
            '#toast-container',
            '.select2-results',
        ];

        for (const id of forbiddenTargets) {
            if (clickTarget.closest(id).length > 0) {
                return;
            }
        }

        // This autocloses open drawers that are not pinned if a click happens inside the app which does not target them.
        const targetParentHasOpenDrawer = clickTarget.parents('.openDrawer').length;
        if (!clickTarget.hasClass('drawer-icon') && !clickTarget.hasClass('openDrawer') && targetParentHasOpenDrawer === 0) {
            closeDrawers();
        }
    });

    $(document).on('click', '.inline-drawer-toggle', async function (e) {
        if ($(e.target).hasClass('text_pole')) {
            return;
        }
        const drawer = $(this).closest('.inline-drawer');
        const icon = drawer.find('>.inline-drawer-header .inline-drawer-icon');
        const drawerContent = drawer.find('>.inline-drawer-content');
        icon.toggleClass('down up');
        icon.toggleClass('fa-circle-chevron-down fa-circle-chevron-up');
        drawer.trigger('inline-drawer-toggle');

        drawerContent.stop().slideToggle({
            complete: () => {
                $(this).css('height', '');
            },
        });

        autosizeTextareas(drawerContent[0]);
    });

    $(document).on('click', '.inline-drawer-maximize', function () {
        const icon = $(this).find('.inline-drawer-icon, .floating_panel_maximize');
        icon.toggleClass('fa-window-maximize fa-window-restore');
        const drawerContent = $(this).closest('.drawer-content');
        drawerContent.toggleClass('maximized');
        const drawerId = drawerContent.attr('id');
        resetMovableStyles(drawerId);
    });

    var isManualInput = false;
    var valueBeforeManualInput;
    const counterInputs = '.range-block-counter input:not([data-field] input), .neo-range-input';

    $(document).on('input', counterInputs, function (e) {
        valueBeforeManualInput = $(this).val();
        if (e.originalEvent?.isTrusted) isManualInput = true;
    });

    $(document).on('change', counterInputs, function () {
        valueBeforeManualInput = $(this).val();
        isManualInput = true;
    });

    /** @returns {HTMLInputElement | null} focused legacy slider counter input, outside `[data-field]` */
    const focusedCounter = () => {
        const counter = document.activeElement;
        return counter instanceof HTMLInputElement && counter.matches(counterInputs) && !counter.closest('[data-field]') ? counter : null;
    };
    attachActions(document.body, {
        when: () => isManualInput && focusedCounter() !== null,
        confirm: () => {
            const counter = focusedCounter();
            const manualInput = Number(counter.value);
            if (manualInput >= Number(counter.min) && manualInput <= Number(counter.max)) {
                valueBeforeManualInput = manualInput;
                $('#' + counter.dataset.for).val(counter.value).trigger('input', { forced: true });
            } else {
                toastr.warning(t`Invalid value. Must be between ${counter.min} and ${counter.max}`);
                counter.value = String(valueBeforeManualInput);
            }
        },
    });

    //trigger slider changes when user clicks away
    $(document).on('mouseup blur', counterInputs, function () {
        const masterSelector = '#' + $(this).data('for');
        const masterElement = $(masterSelector);
        let manualInput = Number($(this).val());
        if (isManualInput) {
            //if value is between correct range for the slider
            if (manualInput >= Number($(this).attr('min')) && manualInput <= Number($(this).attr('max'))) {
                valueBeforeManualInput = manualInput;
                //set the slider value to input value
                $(masterElement).val($(this).val()).trigger('input', { forced: true });
            } else {
                //if value not ok, warn and reset to last known valid value
                toastr.warning(`Invalid value. Must be between ${$(this).attr('min')} and ${$(this).attr('max')}`);
                $(this).val(valueBeforeManualInput);
            }
        }
        isManualInput = false;
    });

    $(document).on('click', '.external_import_button', importFromExternalUrls);

    setCharactersPageActions({
        create: event => openNewCharacter(event),
        import: () => $('#character_import_file').trigger('click'),
        externalImport: importFromExternalUrls,
        tags: onViewTagsListClick,
    });

    async function importFromExternalUrls() {
        const html = await renderTemplateAsync('importCharacters');
        const input = await callGenericPopup(html, POPUP_TYPE.INPUT, '', { allowVerticalScrolling: true, wider: true, okButton: $('#popup_template').attr('popup-button-import'), rows: 4 });

        if (!input) {
            console.debug('Custom content import cancelled');
            return;
        }

        // break input into one input per line
        const inputs = String(input).split('\n').map(x => x.trim()).filter(x => x.length > 0);

        for (const url of inputs) {
            await importFromExternalUrl(url);
        }
    }

    new DragAndDropHandler('body', async (files, event) => {
        if (!files.length) {
            await importFromURL(event.originalEvent.dataTransfer.items, files);
        }
        await processDroppedFiles(files);
    }, { noAnimation: true });

    initOverlayClip();
    initWidgetPopovers();


    // Added here to prevent execution before script.js is loaded and get rid of quirky timeouts
    await firstLoadInit();
});

/**
 * Toast for the worlds page: a warning without `action`, else an info toast with an undo button.
 * @param {string} words
 * @param {{ label: string, run: () => void }} [action]
 */
function worldbuildingNotice(words, action) {
    if (!action) {
        toastr.warning(words);
        return;
    }
    const toast = toastr.info(words, '', { timeOut: 10000, extendedTimeOut: 5000, closeButton: true });
    const button = $('<button type="button" class="menu_button"></button>').text(action.label).on('click', () => {
        toastr.clear(toast, { force: true });
        action.run();
    });
    toast.find('.toast-message').empty().append($('<div></div>').text(words), button);
}
