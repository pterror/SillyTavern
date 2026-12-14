import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { getRequestHeaders } from './request-headers.js';
import { attachNewPage, followChatTab, sessionHeaderValue, tabSession } from './tab-session.js';
import { translate } from './i18n.js';
import { fixToastrForDialogs } from './popup.js';
import { addLayer, drawerStackChanged, raiseDrawer } from './drawer-stack.js';
import { recentHistoryOldPage } from './recent-history.js';
import { clearOpenChat, mayLeaveChat, openChatOwner } from '../script.js';
import { accountStorage } from './util/AccountStorage.js';

/** Where the page kept the messages pinned to the welcome screen, before pins were the server's. */
const OLD_PINS_KEY = 'pinnedChats';

/** @type {string | null} the session old code acted for when it last looked */
let oldSession = null;

/** @type {import('/ui/entry.js').StartOptions['tabs']} */
const tabsOldPage = {
    mayClose: () => mayLeaveChat(),
    failed: message => toastr.warning(message),
    chatTabChanged(session) {
        const now = sessionHeaderValue();
        if (now === oldSession) return;
        oldSession = now;
        if (session === null && openChatOwner()) void clearOpenChat();
        if (newUiStarted()) void newUi().oldSessionMoved();
    },
};

/**
 * Gives the server the pins the page kept, once.
 * @param {ReturnType<typeof start>} started
 */
function takeOldPins(started) {
    const kept = accountStorage.getItem(OLD_PINS_KEY);
    if (kept === null) return;
    /** @type {{ chat: { avatar: string } | { group: string }, nodeId: string }[]} */
    const pins = [];
    try {
        for (const pin of Object.values(JSON.parse(kept) ?? {})) {
            if (typeof pin?.node_id !== 'string') continue;
            if (typeof pin.group === 'string' && pin.group !== '') pins.push({ chat: { group: pin.group }, nodeId: pin.node_id });
            else if (typeof pin.avatar === 'string' && pin.avatar !== '') pins.push({ chat: { avatar: pin.avatar }, nodeId: pin.node_id });
        }
    } catch (error) {
        console.warn('The pins the page kept are unreadable; they are dropped.', error);
    }
    void started.takePins(pins).then(taken => {
        if (taken.ok) accountStorage.removeItem(OLD_PINS_KEY);
        else console.error('The pins the page kept were not taken:', taken.error);
    });
}

/** @type {import('/ui/entry.js').StartOptions['help']} */
const helpOldPage = {
    layer(content) {
        addLayer(content, document.getElementById('movingDivs') ?? document.body);
        const raise = () => { raiseDrawer(content); drawerStackChanged(); };
        raise();
        return { raise, close: () => { content.remove(); drawerStackChanged(); } };
    },
};

/**
 * @param {{ characterBrowser: import('/ui/entry.js').StartOptions['characterBrowser'], presets: import('/ui/entry.js').StartOptions['presets'], quietPrompt: (prompt: string) => Promise<string>, currentChat: () => ({ avatar: string } | { group: string } | null), alternatives: import('/ui/entry.js').StartOptions['swipes'], activations: import('/ui/entry.js').StartOptions['activations'], worldbuilding: import('/ui/entry.js').StartOptions['worldbuilding'], groupLists: import('/ui/entry.js').StartOptions['groupLists'], characterTags: import('/ui/entry.js').StartOptions['characterTags'], characterFields: import('/ui/entry.js').StartOptions['characterFields'], currentCharacter: () => string | null }} options
 */
export function startNewUi({ quietPrompt, currentChat, swipes, activations, worldbuilding, currentCharacter, presets, characterBrowser, groupLists, characterTags, characterFields }) {
    if (newUiStarted()) return newUi();
    const element = (/** @type {string} */ id) => {
        const found = document.getElementById(id);
        if (!found) throw new Error(`The new page's container #${id} is missing`);
        return found;
    };
    const one = (/** @type {string} */ selector) => {
        const found = document.querySelector(selector);
        if (!(found instanceof HTMLElement)) throw new Error(`The new page's element ${selector} is missing`);
        return found;
    };
    const started = start({
        presets,
        characterBrowser,
        characterTags,
        characterFields,
        groupLists,
        headers: () => getRequestHeaders(),
        home: () => tabSession() ?? 'none',
        oldSession: sessionHeaderValue,
        tabs: tabsOldPage,
        t: (text, key) => translate(text, key ?? null),
        quietPrompt,
        currentChat,
        swipes,
        activations,
        worldbuilding,
        usageStats: {
            currentCharacter,
            failed: message => toastr.error(message),
            dialogsChanged: fixToastrForDialogs,
        },
        help: helpOldPage,
        recentHistory: recentHistoryOldPage,
        containers: {
            backgrounds: element('Backgrounds'),
            backgroundLayer: element('bg1'),
            backgroundAnimation: element('background_animation_option'),
            settingsLevels: element('settings_levels'),
            ccContext: element('cc_context_fields'),
            ccSamplers: element('cc_sampler_fields'),
            ccUtility: element('cc_utility_fields'),
            ccOptions: element('cc_option_fields'),
            commonLengths: element('common_length_fields'),
            tgTop: element('tg_top_fields'),
            tgSamplers: element('tg_sampler_fields'),
            tgCfg: element('tg_cfg_fields'),
            worldbuilding: element('Worldbuilding'),
            usageStats: { all: one('.user_stats_button'), character: one('.rm_stats_button') },
            main: element('sheld'),
            tabStrip: element('tab_strip'),
            home: element('home_tab'),
        },
    });
    oldSession = sessionHeaderValue();
    followChatTab(() => started.tabs.chatSession());
    setNewUi(started);
    takeOldPins(started);
    characterFields.ready();
    const page = started;
    attachNewPage({ views: (session, views) => page.receive({ type: 'views', session, views }), connected: () => void page.reconnected() });
    return started;
}

export { newUi, newUiStarted };

/**
 * @param {import('/ui/entry.js').ViewFrame[] | undefined} views
 */
export function takeViews(views) {
    if (newUiStarted() && Array.isArray(views) && views.length) newUi().receive({ type: 'views', session: sessionHeaderValue(), views });
}
