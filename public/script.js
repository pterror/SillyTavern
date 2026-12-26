import { registerPageCommands } from './scripts/page-commands.js';
import { isMobile, initRossMods } from './scripts/RossAscends-mods.js';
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
    loadPowerUserSettings,
    power_user,
    switchMaxContextSize,
    registerDebugFunction,
    resetMovableStyles,
    contextFromServer,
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
    copyText,
    cancelDebounce,
} from './scripts/utils.js';
import { getAtPath, seedKeyHashes, setAtPath, settingsWithoutCharLore } from './scripts/hash-utils.js';
import { debounce_timeout } from './scripts/constants.js';

import { extension_settings } from './scripts/extension-settings.js';
import { authorizeOpenRouter, checkOpenRouterAuth, readSecretState } from './scripts/secrets.js';
import { browseFeatherlessModels } from './scripts/connection-extras/featherless-browser.js';
import { downloadOllamaModel } from './scripts/connection-extras/ollama-download.js';
import { downloadTabbyModel } from './scripts/connection-extras/tabby-download.js';
import { instructFromServer } from './scripts/instruct-mode.js';
import { initLocales, t } from './scripts/i18n.js';
import { countWithConnection, followTokenizerConnection, initTokenizers } from './scripts/tokenizers.js';
import { startNewUi, newUi, newUiStarted } from './scripts/new-ui.js';
import { SERVER_OWNED, attachActions, onceStarted } from './scripts/new-ui-page.js';
import { loader } from './scripts/action-loader.js';
import { initChatUtilities, addDOMPurifyHooks } from './scripts/chats.js';
import { initTextBoxes } from './scripts/text-box-editor.js';
import { initPresetManager } from './scripts/preset-manager.js';
import { currentUser, setUserControls } from './scripts/user.js';
import { POPUP_TYPE, callGenericPopup, fixToastrForDialogs, followNotices, raiseToasts } from './scripts/popup.js';
import { initMacroColorsEditor } from './scripts/macro-colors-editor.js';
import { storedSetting } from './scripts/applied-controls.js';
import { assetUrl, fetchAsset } from './scripts/asset-url.js';
import { initKeyboard } from './scripts/keyboard.js';
import { initDynamicStyles } from './scripts/dynamic-styles.js';
import { autosizeTextareas, initAutosizeTextareas } from './scripts/autosize-textareas.js';
import { initWidgetPopovers } from './scripts/widget-popovers.js';
import { initSystemPrompts, sysPromptFromServer } from './scripts/sysprompt.js';
import { applyBrowserFixes } from './scripts/browser-fixes.js';
import { initSettingsSearch } from './scripts/setting-search.js';
import { initReasoning, reasoningFromServer } from './scripts/reasoning.js';
import { accountStorage } from './scripts/util/AccountStorage.js';
import { takeViewState } from './scripts/view-state.js';
import { PAGE_SETTINGS } from './scripts/page-setting-names.js';
import { initDevices } from './scripts/devices.js';
import { event_types, eventSource } from './scripts/events.js';
import { connect } from '/ui/entry.js';
import { connected, getRequestHeaders, setConnected } from './scripts/request-headers.js';
import { watchTabUse } from './scripts/tab-use.js';
import { generatedText } from './scripts/generation-request.js';
import { amount_gen, max_context, main_api, setAmountGen, setMaxContext, setMainApi } from './scripts/generation-params.js';
export { getRequestHeaders };
import { initAccessibility } from './scripts/a11y.js';
import { initDomHandlers } from './scripts/dom-handlers.js';
import { setSettingsCarrier } from './scripts/settings-carrier.js';
import { takeTextCounts } from './scripts/text-counts.js';
import { compressRequest, setRequestCompressionConfig } from './scripts/request-compression.js';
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

// array for prompt token calculations

let firstRun = false;
let settingsReady = false;
export let displayVersion = 'SillyTavern';

let dialogueResolve = null;
let dialogueCloseStop = false;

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

//animation right menu
const ANIMATION_DURATION_DEFAULT = 125;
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
    xhr.setRequestHeader('X-CSRF-Token', connected.session.headers()['X-CSRF-Token']);
});

//MARK: firstLoadInit
async function firstLoadInit() {
    setConnected(await connect());
    initLocales(connected.translation);
    followNotices();
    watchTabUse();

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
    applyBrowserFixes();

    setStage('Loading client info');
    await getClientVersion();

    setStage('Loading secrets');
    await readSecretState();

    initChatUtilities();
    setSettingsCarrier({
        take: takePendingSettingsChanges,
        saved: noteSettingsChangesSaved,
        conflicted: settingsChangesConflicted,
        returned: returnPendingSettingsChanges,
    });
    initTextBoxes({
        t,
        countTokens: countDraft,
    });
    initMacroColorsEditor({
        colors: storedSetting('macro_colors'),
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
        settingsStored,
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

    setStage('Loading assets');
    bindChatCompletionSettings(newUi().settings);
    bindTextGenSettings(newUi().settings);
    followTokenizerConnection(newUi().settings);
    bindSharedSettings(newUi().settings);
    await initTokenizers();
    initRossMods();
    initAutosizeTextareas();
    initSettingsSearch();
    initReasoning();

    setStage('Starting up');
    initDevices();
    initAccessibility();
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
 * Sets the duration of animations that old code runs; those in CSS follow `--animation-duration`.
 * @param {number} ms Duration in milliseconds. Resets to default if null.
 */
export function setAnimationDuration(ms = null) {
    animation_duration = ms ?? ANIMATION_DURATION_DEFAULT;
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
 * Generates from `prompt` alone; the server formats it for the selected connection.
 * @param {string} prompt
 * @returns {Promise<string>}
 */
export async function generateRaw(prompt) {
    await settingsStored();
    const message = await generatedText({ prompt, system_prompt: '', prefill: '', instruct: true, quiet_to_loud: false });
    if (!message) throw new Error('No message generated');
    return message;
}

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
    template.find('.external_import_button').on('click', () => void newUi().characterLists.importFromUrls());
    let userName = await callGenericPopup(template, POPUP_TYPE.INPUT, currentUser?.name || 'User', { wider: true, cancelButton: false });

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
        // Unused, but a full save clears stored settings that the payload lacks.
        active_character: settings?.active_character,
        active_group: settings?.active_group,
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
 * @param {{ connection: Record<string, unknown>, templates: Record<string, Record<string, any>>, apis: Record<string, Record<string, any>>, completions: Record<'oai_settings' | 'textgenerationwebui_settings', Record<string, unknown>>, hashes: Record<string, number> }} held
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
    // Completion settings are applied per key, skipping keys that already match or have unsent changes.
    const payload = settingsPayload();
    /** @type {[string, Record<string, unknown>, (values: Record<string, any>) => unknown][]} */
    const keyed = [
        ['oai_settings', held.completions.oai_settings, chatCompletionFromServer],
        ['textgenerationwebui_settings', held.completions.textgenerationwebui_settings, textGenFromServer],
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
 * @returns {{ keys: Record<string, any>, expectedHashes: Record<string, number> }|undefined}
 */
function takePendingSettingsChanges() {
    if (!settingsReady) return undefined;
    const { full } = _settingsSaveWindow;
    _settingsSaveWindow = { full: false };
    const payload = settingsPayload();
    const dirtyKeys = full ? Object.keys(payload) : [...pendingSettingsKeys];
    pendingSettingsKeys.clear();
    const changes = partialChangesOf(payload, dirtyKeys);
    return changes ?? undefined;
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
 * @param {{ keyHashes?: Record<string, number>, settingsHash?: number, text_counts?: any }} saveReceipt
 * @param {Record<string, any>} sent by key, as sent
 */
async function noteSettingsChangesSaved(saveReceipt, sent) {
    holdSavedValues(sent);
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
                body: JSON.stringify({ keys: partialPayload, expectedHashes }),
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

function onDrawersChanged() {
    onDrawerVisibilityChanged();
}

function onDrawerVisibilityChanged() {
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

    initWidgetPopovers();


    // Added here to prevent execution before script.js is loaded and get rid of quirky timeouts
    await firstLoadInit();
});
