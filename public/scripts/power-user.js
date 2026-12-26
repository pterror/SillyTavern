import { Fuse } from '../lib.js';

import {
    saveSettingsDebounced,
    setAnimationDuration,
} from '../script.js';
import { printCharactersDebounced, refreshCharacterSearchControls } from './character-list.js';
import { textSettingsChanged } from './chat-text/surface.js';
import { characters } from './character-store.js';
import { isMobile } from './RossAscends-mods.js';
import { initAppliedControls } from './applied-controls.js';
import { loadInstructMode } from './instruct-mode.js';

import { getTagsList, tagsStore } from './tags.js';
import { renderTemplateAsync } from './templates.js';

import { debounce, download, getFileText, getSanitizedFilename, resetScrollHeight } from './utils.js';
import { POPUP_TYPE, callGenericPopup, fixToastrForDialogs } from './popup.js';
import { loadSystemPrompts } from './sysprompt.js';
import { fuzzySearchCategories } from './filters.js';
import { DEFAULT_REASONING_SETTINGS } from './reasoning-defaults.js';
import { t } from './i18n.js';
import { initKeySettings } from './key-settings.js';
import { SERVER_OWNED, newUi, newUiStarted, onceStarted } from './new-ui-page.js';
import { setViewState, viewState, watchViewState } from './view-state.js';
import { APPLIED_KEYS, PAGE_SETTINGS } from './page-setting-names.js';
import { pageDefaults, pagePathsOf } from './setting-schemas.js';
import { strictContainer } from './strict-settings.js';

const MESSAGE_SOUND = 'play_message_sound';
const MESSAGE_SOUND_UNFOCUSED = 'play_sound_unfocused';
const AUTO_CONTINUE = 'auto_continue';
const STREAMING_FPS = 'streaming_fps';
const AUX_FIELD = 'aux_field';
const SEND_ON_ENTER = 'send_on_enter';
const AUTO_SAVE_EDITS = 'auto_save_msg_edits';
const CONFIRM_DELETE = 'confirm_message_delete';
const ALWAYS_ALLOW_CARD_CSS = 'always_allow_custom_css';
const MARKDOWN_HOTKEYS = 'enable_md_hotkeys';
const EDITOR_TOOLBAR = 'editor_toolbar';
const CONTINUE_ON_SEND = 'continue_on_send';

/** Settings paths covered by PAGE_SETTINGS or APPLIED_KEYS; these are read from the server, not from `power_user`. */
const PAGE_SETTING_PATHS = new Set([...PAGE_SETTINGS.flatMap(name => pagePathsOf(name)), ...APPLIED_KEYS.map(key => `power_user.${key}`)]);

/** @type {(() => void)[]} refreshers that write each bound page setting's value into its control */
const pageControls = [];

/**
 * @param {string} name one of PAGE_SETTINGS
 * @param {boolean} fallback used until settings load, and for non-boolean values
 */
function pageBoolean(name, fallback) {
    const value = viewState(name, fallback);
    return typeof value === 'boolean' ? value : fallback;
}

/**
 * @param {string} name one of PAGE_SETTINGS
 * @param {number} fallback used until settings load, and for non-numeric values
 */
function pageNumber(name, fallback) {
    const value = Number(viewState(name, fallback));
    return Number.isNaN(value) ? fallback : value;
}

/**
 * Binds a checkbox or number input to a page setting: shows the resolved value and writes changes back.
 * @param {string} name one of PAGE_SETTINGS
 * @param {string} selector
 * @param {boolean | number} fallback used until settings load; its type selects checkbox or number handling
 * @param {{ counter?: string, event?: string }} [options] `counter`: selector of a slider's number input; `event`: DOM event to listen on
 */
function bindPageControl(name, selector, fallback, { counter, event = 'input' } = {}) {
    const show = () => {
        if (typeof fallback === 'boolean') {
            $(selector).prop('checked', pageBoolean(name, fallback));
            return;
        }
        $(selector).val(pageNumber(name, fallback));
        if (counter) $(counter).val(pageNumber(name, fallback));
    };
    $(selector).on(event, function () {
        if (typeof fallback === 'boolean') {
            setViewState(name, !!$(this).prop('checked'));
            return;
        }
        const value = Number($(this).val());
        if (Number.isNaN(value)) return;
        if (counter) $(counter).val(value);
        setViewState(name, value);
    });
    watchViewState(name, show);
    pageControls.push(show);
}
const AUTO_SWIPE = 'auto_swipe';
const AUTO_SWIPE_MINIMUM_LENGTH = 'auto_swipe_minimum_length';
const AUTO_SWIPE_BLACKLIST = 'auto_swipe_blacklist';
const AUTO_SWIPE_BLACKLIST_THRESHOLD = 'auto_swipe_blacklist_threshold';

/** Toastr `positionClass` per toast position setting. */
const toastPositions = Object.freeze({
    top_left: 'toast-top-left',
    top_center: 'toast-top-center',
    top_right: 'toast-top-right',
    bottom_left: 'toast-bottom-left',
    bottom_center: 'toast-bottom-center',
    bottom_right: 'toast-bottom-right',
});

export const toastPositionClasses = Object.values(toastPositions);

const MAX_CONTEXT_DEFAULT = 8192;
const MAX_CONTEXT_UNLOCKED = 512 * 1024;

export const send_on_enter_options = {
    DISABLED: 'disabled',
    AUTO: 'auto',
    ENABLED: 'enabled',
};

// Defaults come from the schema; template selections (`preset`, `name`) are set here. PAGE_SETTING_PATHS are
// removed because they are read from the server.
export const power_user = strictContainer('power_user', pageDefaults('power_user'));
for (const path of PAGE_SETTING_PATHS) if (path.startsWith('power_user.')) delete power_user[path.slice('power_user.'.length)];
Object.assign(power_user.instruct, { preset: 'Alpaca', separator_sequence: '' });
power_user.context.preset = 'Default';
power_user.sysprompt.name = 'Neutral - Chat';
power_user.reasoning.name = DEFAULT_REASONING_SETTINGS.name;


/** @type {(ContextSettings & { name: string })[]} */

import { contextControls } from './formatting-template-fields.js';
import { TOKENIZER_CHOICES } from './tokenizer-choices.js';

const debug_functions = [];


/**
 * Replaces consecutive newlines with a single newline.
 * @param {string} x String to be processed.
 * @returns {string} Processed string.
 * @example
 * collapseNewlines("\n\n\n"); // "\n"
 */
export function collapseNewlines(x) {
    return x.replaceAll(/\n+/g, '\n');
}

/**
 * What old code still puts into effect itself, as the settings come to over all levels.
 * @param {import('/ui/entry.js').NewUi['settings']} settings
 */
function followAppliedSettings(settings) {
    settings.followStill((still) => {
        jQuery.fx.off = still;
        setAnimationDuration(still ? 0 : null);
    });
    settings.followApplied('theme/toastr_position', (position) => {
        toastr.options.positionClass = toastPositions[position];
        fixToastrForDialogs();
    });
    settings.followApplied('theme/drawer_bar_position', (position) => {
        for (const side of ['Bottom', 'Left', 'Right']) document.body.classList.toggle(`drawerBar${side}`, position === side.toLowerCase());
    });
    settings.followApplied('theme/drawer_bar_position_mobile', (position) => {
        document.body.classList.toggle('drawerBarMobileBottom', position === 'bottom');
    });
}

/**
 * Register a function to be executed when the debug menu is opened.
 * @param {string} functionId Unique ID for the function.
 * @param {string} name Name of the function.
 * @param {string} description Description of the function.
 * @param {function} func Function to be executed.
 */
export function registerDebugFunction(functionId, name, description, func) {
    debug_functions.push({ functionId, name, description, func });
}

async function showDebugMenu() {
    const template = await renderTemplateAsync('debug', { functions: debug_functions });
    callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
}

function getExampleMessagesBehavior() {
    if (power_user.strip_examples) {
        return 'strip';
    }

    if (power_user.pin_examples) {
        return 'keep';
    }

    return 'normal';
}

//MARK: loadPowerUser
export async function loadPowerUserSettings(settings) {
    // Load from settings.json
    if (settings.power_user !== undefined) {
        for (const [key, value] of Object.entries(settings.power_user)) {
            if (newUiStarted() && SERVER_OWNED.has(`power_user.${key}`)) continue;
            if (PAGE_SETTING_PATHS.has(`power_user.${key}`)) continue;
            power_user[key] = value;
        }
    }

    showAutoSwipe();
    $('#custom_stopping_strings').text(power_user.custom_stopping_strings);
    $('#custom_stopping_strings_macro').prop('checked', power_user.custom_stopping_strings_macro);
    $('#fuzzy_search_checkbox').prop('checked', power_user.fuzzy_search);
    $('#encode_tags').prop('checked', power_user.encode_tags);
    $('#example_messages_behavior').val(getExampleMessagesBehavior());
    $(`#example_messages_behavior option[value="${getExampleMessagesBehavior()}"]`).prop('selected', true);

    $('#request_token_probabilities').prop('checked', power_user.request_token_probabilities);
    $('#tokenizer').empty().append(TOKENIZER_CHOICES.map(({ value, label }) => new Option(label, value)));
    $(`#tokenizer option[value="${power_user.tokenizer}"]`).prop('selected', true);
    showSendOnEnter();
    $('#markdown_escape_strings').val(power_user.markdown_escape_strings);
    $('#start_reply_with').text(power_user.user_prompt_bias);
    showAutoContinue();
    $('#play_message_sound').prop('checked', viewState(MESSAGE_SOUND, false) === true);
    $('#play_sound_unfocused').prop('checked', viewState(MESSAGE_SOUND_UNFOCUSED, true) === true);
    $('#prefer_character_prompt').prop('checked', power_user.prefer_character_prompt);
    $('#prefer_character_jailbreak').prop('checked', power_user.prefer_character_jailbreak);
    $('#token_padding').val(power_user.token_padding);
    $('#aux_field').val(auxiliaryField());

    $('#chat_truncation').val(power_user.chat_truncation);
    $('#chat_truncation_counter').val(power_user.chat_truncation);

    for (const show of pageControls) show();

    $('#download_linked_lorebooks').prop('checked', !power_user.forbid_linked_lorebooks);
    refreshCharacterSearchControls();
    updateRandomSortRerollVisibility();
    await loadInstructMode();
    await loadContextSettings();
    await loadSystemPrompts();
    loadMaxContextUnlocked();
    loadCharListState();
    toggleMDHotkeyIconDisplay();
}

function toggleMDHotkeyIconDisplay() {
    if (markdownHotkeys()) {
        $('.mdhotkey_location').each(function () {
            $(this).parent().children('.mdhotkey_icon').remove();
            $(this).parent().append('<i class="fa-brands fa-markdown mdhotkey_icon" title="Enable hotkeys for inserting markdown format characters in certain text input boxes. Help lists them under Hotkeys." data-i18n="[title]Enable hotkeys for inserting markdown format characters in certain text input boxes. Help lists them under Hotkeys."></i>');
        });
    } else {
        $('.mdhotkey_icon').remove();
    }
}

function loadCharListState() {
    document.body.classList.add('charGalleryView');
}

function loadMaxContextUnlocked() {
    switchMaxContextSize();
}

export function switchMaxContextSize() {
    const maxValue = power_user.max_context_unlocked ? MAX_CONTEXT_UNLOCKED : MAX_CONTEXT_DEFAULT;
    for (const element of [$('#rep_pen_range'), $('#rep_pen_range_counter')]) {
        element.attr('max', maxValue);
        if (Number(element.val()) >= maxValue) {
            element.val(maxValue).trigger('input');
        }
    }
}

/**
 * Applies server-resolved context template values to `power_user` and the page.
 * @param {Record<string, any>} values
 */
export async function contextFromServer(values) {
    const settings = structuredClone(values);
    for (const control of contextControls) {
        const value = settings[control.property];
        if (value === undefined) continue;
        power_user.context[control.property] = value;
        const element = $(`#${control.id}`);
        if (control.isCheckbox) element.prop('checked', value);
        else element.val(value);
        if (!CSS.supports('field-sizing', 'content') && element.is('textarea')) await resetScrollHeight(element);
    }
}

// TODO: Maybe add a refresh button to reset settings to preset
// TODO: Add "global state" if a preset doesn't set the power_user checkboxes
async function loadContextSettings() {
    contextControls.forEach(control => {
        const $element = $(`#${control.id}`);

        if (control.isCheckbox) {
            $element.prop('checked', power_user.context[control.property]);
        } else {
            $element.val(power_user.context[control.property]);
        }
        console.debug(`Setting ${$element.prop('id')} to ${power_user.context[control.property]}`);

        // If the setting already exists, no need to duplicate it
        // TODO: Maybe check the power_user object for the setting instead of a flag?
        $element.on('input', async function () {
            let value = control.isCheckbox ? !!$(this).prop('checked') : $(this).val();
            if (control.isNumber) {
                value = Number(value);
            }
            const changed = power_user.context[control.property] !== value;
            power_user.context[control.property] = value;
            if (!CSS.supports('field-sizing', 'content') && $(this).is('textarea')) {
                await resetScrollHeight($(this));
            }
            if (changed) {
                saveSettingsDebounced('power_user.context');
            }
        });

        if (control.trigger) {
            $element.trigger('input');
        }
    });
}


/** @type {{ characters: import('fuse.js').default?, tags: import('fuse.js').default? }} */
const persistentFuseIndexes = { characters: null, tags: null };
const persistentFuseIndexesDirty = { characters: true, tags: true };

export function invalidateCharactersFuseIndex() {
    persistentFuseIndexesDirty.characters = true;
}

export function invalidateTagsFuseIndex() {
    persistentFuseIndexesDirty.tags = true;
}

/**
 * @param {'characters'|'tags'} type
 * @param {any[]} data
 * @param {Array<{name: string, weight: number, getFn?: (obj: any) => string}>} keys
 * @returns {import('fuse.js').default}
 */
function getPersistentFuseIndex(type, data, keys) {
    if (!persistentFuseIndexes[type] || persistentFuseIndexesDirty[type]) {
        persistentFuseIndexes[type] = new Fuse(data, {
            keys: keys,
            includeScore: true,
            ignoreLocation: true,
            useExtendedSearch: true,
            threshold: 0.2,
        });
        persistentFuseIndexesDirty[type] = false;
    }
    return persistentFuseIndexes[type];
}

/**
 * Fuzzy search characters by a search term
 * @param {string} searchValue - The search term
 * @param {Object.<string, { resultMap: Map<string, any> }>} [fuzzySearchCaches=null] - Optional fuzzy search caches
 * @returns {import('fuse.js').FuseResult<any>[]} Results as items with their score
 */
export function fuzzySearchCharacters(searchValue, fuzzySearchCaches = null) {
    if (fuzzySearchCaches) {
        const cache = fuzzySearchCaches[fuzzySearchCategories.characters];
        if (cache?.resultMap.has(searchValue)) {
            return cache.resultMap.get(searchValue);
        }
    }

    const keys = [
        { name: 'data.name', weight: 20 },
        { name: '#tags', weight: 10, getFn: (character) => getTagsList(character.avatar).map(x => x.name).join('||') },
        { name: 'data.description', weight: 3 },
        { name: 'data.mes_example', weight: 3 },
        { name: 'data.scenario', weight: 2 },
        { name: 'data.personality', weight: 2 },
        { name: 'data.first_mes', weight: 2 },
        { name: 'data.creator_notes', weight: 2 },
        { name: 'data.creator', weight: 1 },
        { name: 'data.tags', weight: 1 },
        { name: 'data.alternate_greetings', weight: 1 },
    ];

    const fuse = getPersistentFuseIndex(fuzzySearchCategories.characters, characters, keys);
    const results = fuse.search(searchValue);

    if (fuzzySearchCaches) {
        fuzzySearchCaches[fuzzySearchCategories.characters].resultMap.set(searchValue, results);
    }
    return results;
}

/**
 * Fuzzy search tags by a search term
 * @param {string} searchValue - The search term
 * @param {Object.<string, { resultMap: Map<string, any> }>} [fuzzySearchCaches=null] - Optional fuzzy search caches
 * @returns {import('fuse.js').FuseResult<any>[]} Results as items with their score
 */
export function fuzzySearchTags(searchValue, fuzzySearchCaches = null) {
    if (fuzzySearchCaches) {
        const cache = fuzzySearchCaches[fuzzySearchCategories.tags];
        if (cache?.resultMap.has(searchValue)) {
            return cache.resultMap.get(searchValue);
        }
    }

    const keys = [
        { name: 'name', weight: 1 },
    ];

    const fuse = getPersistentFuseIndex(fuzzySearchCategories.tags, tagsStore.getAll(), keys);
    const results = fuse.search(searchValue);

    if (fuzzySearchCaches) {
        fuzzySearchCaches[fuzzySearchCategories.tags].resultMap.set(searchValue, results);
    }
    return results;
}

function updateRandomSortRerollVisibility() {
    refreshCharacterSearchControls();
}

/**
 * Imports a theme file as a preset named `parsed.name` and enables it at the top of the tab's settings range,
 * clearing that layer's own theme overrides.
 * @param {File} file
 */
async function importTheme(file) {
    if (!file) return;
    const parsed = JSON.parse(await getFileText(file));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.name !== 'string' || parsed.name === '') throw new Error('Missing name');
    if (typeof parsed.custom_css === 'string' && parsed.custom_css.includes('@import')) {
        const template = $(await renderTemplateAsync('themeImportWarning'));
        const confirm = await callGenericPopup(template, POPUP_TYPE.CONFIRM);
        if (!confirm) throw new Error('Theme contains @import lines');
    }
    const warnings = await newUi().presets.importUpstream('theme', parsed.name, parsed);
    if (warnings.length) toastr.warning(warnings.join('\n'), t`Not imported`, { timeOut: 0, extendedTimeOut: 0, closeButton: true });
    toastr.success(parsed.name, 'Theme imported');
}

/**
 * Exports the resolved theme. The name defaults to the supplying preset's and can be edited in the prompt.
 */
async function exportTheme() {
    const { theme } = (await newUi().presets.exportUpstream(['theme'])).files;
    if (!theme) return;
    const name = await callGenericPopup(t`Theme name:`, POPUP_TYPE.INPUT, String(theme.name ?? ''));
    if (!name) return;
    const file = { ...theme, name: String(name) };
    download(JSON.stringify(file, null, 4), `${await getSanitizedFilename(String(name))}.json`, 'application/json');
}

/**
 * Resets the movable styles of the given element to their unset values.
 * @param {string} id Element ID
 */
export function resetMovableStyles(id) {
    const panelStyles = ['top', 'left', 'right', 'bottom', 'height', 'width', 'margin'];

    const panel = document.getElementById(id);

    if (panel) {
        panelStyles.forEach((style) => {
            panel.style[style] = '';
        });
    }
}

/** @returns {string} `aux_field`: card field shown under the character name */
export function auxiliaryField() {
    return String(viewState(AUX_FIELD, 'character_version') || 'character_version');
}

/** @returns {string[]} `editor_toolbar`: command ids shown on the editor toolbar */
export function editorToolbar() {
    const buttons = viewState(EDITOR_TOOLBAR, []);
    return Array.isArray(buttons) ? buttons.map(String) : [];
}

/** @returns {boolean} `enable_md_hotkeys` */
export function markdownHotkeys() {
    return pageBoolean(MARKDOWN_HOTKEYS, false);
}

/** @returns {boolean} `always_allow_custom_css` */
export function alwaysAllowsCardStyles() {
    return pageBoolean(ALWAYS_ALLOW_CARD_CSS, false);
}

/** @returns {boolean} `confirm_message_delete` */
export function confirmsDelete() {
    return pageBoolean(CONFIRM_DELETE, true);
}

/** @returns {string} one of send_on_enter_options */
export function sendOnEnter() {
    const value = String(viewState(SEND_ON_ENTER, send_on_enter_options.AUTO));
    return Object.values(send_on_enter_options).includes(value) ? value : send_on_enter_options.AUTO;
}

function showSendOnEnter() {
    $(`#send_on_enter option[value="${sendOnEnter()}"]`).prop('selected', true);
}

/**
 * @returns {{ enabled: boolean, allow_chat_completions: boolean, target_length: number }} `auto_continue`;
 *   `target_length` is in tokens
 */
function autoContinueSettings() {
    const stated = viewState(AUTO_CONTINUE, {});
    const value = stated !== null && typeof stated === 'object' ? /** @type {Record<string, unknown>} */ (stated) : {};
    return {
        enabled: value.enabled === true,
        allow_chat_completions: value.allow_chat_completions === true,
        target_length: Number(value.target_length ?? 400),
    };
}

function showAutoContinue() {
    const { enabled, allow_chat_completions, target_length } = autoContinueSettings();
    $('#auto_continue_enabled').prop('checked', enabled);
    $('#auto_continue_allow_chat_completions').prop('checked', allow_chat_completions);
    $('#auto_continue_target_length').val(target_length);
}

/** @returns {string[]} */
function autoSwipeBlacklist() {
    const blacklist = viewState(AUTO_SWIPE_BLACKLIST, []);
    return Array.isArray(blacklist) ? blacklist.map(String) : [];
}

function showAutoSwipe() {
    $('#auto_swipe').prop('checked', viewState(AUTO_SWIPE, false) === true);
    $('#auto_swipe_minimum_length').val(Number(viewState(AUTO_SWIPE_MINIMUM_LENGTH, 0)));
    $('#auto_swipe_blacklist').val(autoSwipeBlacklist().join(', '));
    $('#auto_swipe_blacklist_threshold').val(Number(viewState(AUTO_SWIPE_BLACKLIST_THRESHOLD, 2)));
}


jQuery(() => {
    initAppliedControls();
    onceStarted((page) => {
        followAppliedSettings(page.settings);
        return () => {};
    });

    const adjustAutocompleteDebounced = debounce(() => {
        $('.ui-autocomplete-input').each(function () {
            const isOpen = $(this).autocomplete('widget')[0].style.display !== 'none';
            if (isOpen) {
                $(this).autocomplete('search');
            }
        });
    });

    const reportZoomLevelDebounced = debounce(() => {
        const zoomLevel = parseFloat(Number(window.devicePixelRatio).toFixed(2)) || 1;
        const winWidth = window.innerWidth;
        const winHeight = window.innerHeight;
        const originalWidth = winWidth * zoomLevel;
        const originalHeight = winHeight * zoomLevel;
        console.debug(`Zoom: ${zoomLevel}, X:${winWidth}, Y:${winHeight}, original: ${originalWidth}x${originalHeight} `);
        return zoomLevel;
    });

    $(window).on('resize', async () => {
        adjustAutocompleteDebounced();

        if (isMobile()) {
            return;
        }

        reportZoomLevelDebounced();
    });

    // Settings that go to settings.json
    $('#markdown_escape_strings').on('input', function () {
        power_user.markdown_escape_strings = String($(this).val());
        textSettingsChanged();
        saveSettingsDebounced('power_user.markdown_escape_strings');
    });

    $('#start_reply_with').on('input', function () {
        power_user.user_prompt_bias = String($(this).val());
        saveSettingsDebounced('power_user.user_prompt_bias');
    });

    $('#auto_continue_enabled').on('change', function () {
        setViewState(AUTO_CONTINUE, { ...autoContinueSettings(), enabled: !!$(this).prop('checked') });
    });

    $('#auto_continue_allow_chat_completions').on('change', function () {
        setViewState(AUTO_CONTINUE, { ...autoContinueSettings(), allow_chat_completions: !!$(this).prop('checked') });
    });

    $('#auto_continue_target_length').on('input', function () {
        setViewState(AUTO_CONTINUE, { ...autoContinueSettings(), target_length: Number($(this).val()) });
    });
    watchViewState(AUTO_CONTINUE, showAutoContinue);

    $('#example_messages_behavior').on('change', function () {
        const selectedOption = String($(this).find(':selected').val());
        console.log('Setting example messages behavior to', selectedOption);

        switch (selectedOption) {
            case 'normal':
                power_user.pin_examples = false;
                power_user.strip_examples = false;
                break;
            case 'keep':
                power_user.pin_examples = true;
                power_user.strip_examples = false;
                break;
            case 'strip':
                power_user.pin_examples = false;
                power_user.strip_examples = true;
                break;
        }

        console.debug('power_user.pin_examples', power_user.pin_examples);
        console.debug('power_user.strip_examples', power_user.strip_examples);

        saveSettingsDebounced('power_user.pin_examples', 'power_user.strip_examples');
    });

    $('#chat_truncation').on('input', function () {
        power_user.chat_truncation = Number($('#chat_truncation').val());
        $('#chat_truncation_counter').val(power_user.chat_truncation);
        saveSettingsDebounced('power_user.chat_truncation');
    });

    bindPageControl(STREAMING_FPS, '#streaming_fps', 30, { counter: '#streaming_fps_counter' });
    $('#play_message_sound').on('input', function () {
        setViewState(MESSAGE_SOUND, !!$(this).prop('checked'));
    });
    watchViewState(MESSAGE_SOUND, value => $('#play_message_sound').prop('checked', value === true));

    $('#play_sound_unfocused').on('input', function () {
        setViewState(MESSAGE_SOUND_UNFOCUSED, !!$(this).prop('checked'));
    });
    watchViewState(MESSAGE_SOUND_UNFOCUSED, value => $('#play_sound_unfocused').prop('checked', value !== false));

    bindPageControl(AUTO_SAVE_EDITS, '#auto_save_msg_edits', false);

    updateRandomSortRerollVisibility();

    $('#auto_swipe').on('input', function () {
        setViewState(AUTO_SWIPE, !!$(this).prop('checked'));
    });

    $('#auto_swipe_blacklist').on('input', function () {
        setViewState(AUTO_SWIPE_BLACKLIST, String($(this).val())
            .split(',')
            .map(str => str.trim())
            .filter(str => str));
    });

    $('#auto_swipe_minimum_length').on('input', function () {
        const number = Number($(this).val());
        if (!isNaN(number)) {
            setViewState(AUTO_SWIPE_MINIMUM_LENGTH, number);
        }
    });

    $('#auto_swipe_blacklist_threshold').on('input', function () {
        const number = Number($(this).val());
        if (!isNaN(number)) {
            setViewState(AUTO_SWIPE_BLACKLIST_THRESHOLD, number);
        }
    });
    for (const name of [AUTO_SWIPE, AUTO_SWIPE_MINIMUM_LENGTH, AUTO_SWIPE_BLACKLIST, AUTO_SWIPE_BLACKLIST_THRESHOLD]) watchViewState(name, showAutoSwipe);

    $('#request_token_probabilities').on('input', function () {
        power_user.request_token_probabilities = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.request_token_probabilities');
    });

    $('#tokenizer').on('change', function () {
        const value = $(this).find(':selected').val();
        power_user.tokenizer = String(value);
        saveSettingsDebounced('power_user.tokenizer');
    });

    $('#send_on_enter').on('change', function () {
        setViewState(SEND_ON_ENTER, String($(this).find(':selected').val()));
    });
    watchViewState(SEND_ON_ENTER, showSendOnEnter);

    bindPageControl(CONFIRM_DELETE, '#confirm_message_delete', true);

    $('#token_padding').on('input', function () {
        power_user.token_padding = Number($(this).val());
        saveSettingsDebounced('power_user.token_padding');
    });

    $('#prefer_character_prompt').on('input', function () {
        const value = !!$(this).prop('checked');
        power_user.prefer_character_prompt = value;
        saveSettingsDebounced('power_user.prefer_character_prompt');
    });

    $('#prefer_character_jailbreak').on('input', function () {
        const value = !!$(this).prop('checked');
        power_user.prefer_character_jailbreak = value;
        saveSettingsDebounced('power_user.prefer_character_jailbreak');
    });

    bindPageControl(CONTINUE_ON_SEND, '#continue_on_send', false);


    bindPageControl(MARKDOWN_HOTKEYS, '#enable_md_hotkeys', false);
    $('#enable_md_hotkeys').on('input', toggleMDHotkeyIconDisplay);
    watchViewState(MARKDOWN_HOTKEYS, toggleMDHotkeyIconDisplay);

    initKeySettings();


    $('#custom_stopping_strings').on('input', function () {
        power_user.custom_stopping_strings = String($(this).val()).trim();
        saveSettingsDebounced('power_user.custom_stopping_strings');
    });

    $('#custom_stopping_strings_macro').on('change', function () {
        power_user.custom_stopping_strings_macro = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.custom_stopping_strings_macro');
    });

    $('#fuzzy_search_checkbox').on('input', function () {
        power_user.fuzzy_search = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.fuzzy_search');
    });


    $('#encode_tags').on('input', async function () {
        power_user.encode_tags = !!$(this).prop('checked');
        textSettingsChanged();
        saveSettingsDebounced('power_user.encode_tags');
    });

    $('#debug_menu').on('click', function () {
        showDebugMenu();
    });

    $('#aux_field').on('change', function () {
        setViewState(AUX_FIELD, String($(this).val()));
        printCharactersDebounced();
    });
    watchViewState(AUX_FIELD, () => {
        $('#aux_field').val(auxiliaryField());
        printCharactersDebounced();
    });

    $('#download_linked_lorebooks').on('input', function () {
        power_user.forbid_linked_lorebooks = !$(this).prop('checked');
        saveSettingsDebounced('power_user.forbid_linked_lorebooks');
    });

    bindPageControl(ALWAYS_ALLOW_CARD_CSS, '#always_allow_custom_css', false);

    $('#ui_preset_import_button').on('click', function () {
        $('#ui_preset_import_file').trigger('click');
    });

    $('#ui_preset_import_file').on('change', async function () {
        const inputElement = this instanceof HTMLInputElement && this;

        try {
            const file = inputElement?.files?.[0];
            await importTheme(file);
        } catch (error) {
            console.error('Error importing UI theme', error);
            toastr.error(String(error), 'Failed to import UI theme');
        } finally {
            if (inputElement) {
                inputElement.value = null;
            }
        }
    });

    $('#ui_preset_export_button').on('click', async function () {
        try {
            await exportTheme();
        } catch (error) {
            toastr.error(String(error), 'Failed to export UI theme');
        }
    });

    $(document).on('click', '#debug_table [data-debug-function]', function () {
        const functionId = $(this).data('debug-function');
        const functionRecord = debug_functions.find(f => f.functionId === functionId);

        if (functionRecord) {
            functionRecord.func();
        } else {
            console.warn(`Debug function ${functionId} not found`);
        }
    });
});
