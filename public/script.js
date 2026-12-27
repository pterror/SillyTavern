import { registerPageCommands } from './scripts/page-commands.js';
import { delay } from './scripts/utils.js';
import { authorizeOpenRouter, checkOpenRouterAuth } from './scripts/secrets.js';
import { browseFeatherlessModels, rememberFeatherlessModels } from './scripts/connection-extras/featherless-browser.js';
import { downloadOllamaModel } from './scripts/connection-extras/ollama-download.js';
import { downloadTabbyModel } from './scripts/connection-extras/tabby-download.js';
import { initLocales, t } from './scripts/i18n.js';
import { startNewUi, newUi } from './scripts/new-ui.js';
import { loader } from './scripts/action-loader.js';
import { addDOMPurifyHooks, initImages } from './scripts/chats.js';
import { POPUP_TYPE, callGenericPopup, fixToastrForDialogs, followNotices, raiseToasts, toastPositions } from './scripts/popup.js';
import { assetUrl } from './scripts/asset-url.js';
import { initKeyboard } from './scripts/keyboard.js';
import { initDynamicStyles } from './scripts/dynamic-styles.js';
import { applyBrowserFixes } from './scripts/browser-fixes.js';
import { initDevices, openDeviceList } from './scripts/devices.js';
import { event_types, eventSource } from './scripts/events.js';
import { connect } from '/ui/entry.js';
import { connected, getRequestHeaders, setConnected } from './scripts/request-headers.js';
import { watchTabUse } from './scripts/tab-use.js';
import { generatedText } from './scripts/generation-request.js';
import { initAccessibility } from './scripts/a11y.js';
import { initDomHandlers } from './scripts/dom-handlers.js';
import { initItemizedPrompts } from './scripts/itemized-prompts.js';
import { registerDebugFunction, showDebugMenu } from './scripts/debug-menu.js';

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
    splashMessage.textContent = t`Initializing…`;

    initLoaderOverlay.prepend(splashLogo);
    initLoaderOverlay.appendChild(splashMessage);

    const initLoaderHandle = loader.show({
        slug: 'app-init',
        toastMode: loader.ToastMode.NONE,
        overlayContent: initLoaderOverlay,
    });

    initDomHandlers();
    initStandaloneMode();
    addDOMPurifyHooks();
    applyBrowserFixes();
    initImages();

    startNewUi();
    followConnectionStatus();
    followAppliedSettings();
    registerPageCommands({
        testMessage: testApiConnection,
        authorizeOpenRouter,
        browseFeatherlessModels,
        downloadOllamaModel,
        downloadTabbyModel,
        openDeviceList,
        showDebugMenu,
    });
    await checkOpenRouterAuth();
    initKeyboard();
    initDynamicStyles();
    initDevices();
    initAccessibility();
    initItemizedPrompts();
    addDebugFunctions();

    await initLoaderHandle.hide();
    await fixViewport();
    await askNameAtFirstRun();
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

/** Gives the Featherless model browser the model list that comes with the connection check. */
function followConnectionStatus() {
    newUi().settings.followConnection(status => {
        if (status === undefined || status.state === 'checking' || status.state === 'skipped' || status.state === 'failed') return;
        const reply = /** @type {{ body: any } | null} */ (status.answer);
        if (reply !== null && newUi().settings.backend() === 'featherless') {
            rememberFeatherlessModels(reply.body?.data);
        }
    });
}

/** Puts into effect the settings that the libraries old dialogs are drawn with read: toastr and jQuery. */
function followAppliedSettings() {
    newUi().settings.followStill((still) => {
        jQuery.fx.off = still;
    });
    newUi().settings.followApplied('theme/toastr_position', (position) => {
        toastr.options.positionClass = toastPositions[position];
        fixToastrForDialogs();
    });
}

/**
 * Generates from `prompt` alone; the server formats it for the selected connection.
 * @param {string} prompt
 * @returns {Promise<string>}
 */
async function generateRaw(prompt) {
    const message = await generatedText({ prompt, system_prompt: '', prefill: '', instruct: true, quiet_to_loud: false });
    if (!message) throw new Error('No message generated');
    return message;
}

async function testApiConnection() {
    try {
        const reply = await generateRaw('Hi');
        console.log(reply);
        toastr.success(t`API connection successful!`);
    } catch (err) {
        toastr.error(t`Could not get a reply from API. Check your connection settings / API key and try again.`);
    }
}

/**
 * @param {string} route of `/api/settings`
 * @param {object} body
 * @returns {Promise<Response>}
 */
function postSettings(route, body) {
    return fetch(`/api/settings/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body), cache: 'no-cache' });
}

/** At the first start with this data, asks for the name of the first persona. */
async function askNameAtFirstRun() {
    const response = await postSettings('get', {});
    if (!response.ok) throw new Error(`askNameAtFirstRun: HTTP ${response.status}`);
    const data = await response.json();
    if (data.result === 'file not find' || !data.settings || !JSON.parse(data.settings).firstRun) return;

    const template = $('#onboarding_template .onboarding');
    template.find('.external_import_button').on('click', () => void newUi().characterLists.importFromUrls());
    let userName = await callGenericPopup(template, POPUP_TYPE.INPUT, 'User', { wider: true, cancelButton: false });
    if (userName) {
        userName = String(userName).replace('\n', ' ');
        const named = await newUi().personas.nameInUse(userName);
        if (!named.ok) toastr.error(named.error);
    }
    const saved = await postSettings('save-partial', { keys: { firstRun: false } });
    if (!saved.ok) console.error(`askNameAtFirstRun: firstRun not saved, HTTP ${saved.status}`);
}

function addDebugFunctions() {
    registerDebugFunction('forceOnboarding', 'Force onboarding', 'Forces the onboarding process to restart.', async () => {
        await postSettings('save-partial', { keys: { firstRun: true } });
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
}

// MARK: DOM Handlers Start
jQuery(async function () {
    // Added here to prevent execution before script.js is loaded and get rid of quirky timeouts
    await firstLoadInit();
});
