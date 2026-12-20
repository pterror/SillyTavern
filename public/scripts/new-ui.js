import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { getRequestHeaders } from './request-headers.js';
import { attachNewPage, followChatTab, homeSession, sessionHeaderValue } from './tab-session.js';
import { translate } from './i18n.js';
import { isText, textString } from '../../packages/protocol/src/text.js';
import { recentHistoryOldPage } from './recent-history.js';
import { attributeMessagesToPersona } from './personas.js';
import { adjustCrop } from './popup.js';
import { expandText, personaScope, promptTextPorts } from './text-box-editor.js';
import { ensureImageFormatSupported } from './utils.js';
import { clearOpenChat, mayLeaveChat, openChatOwner, uncoverSheld } from '../script.js';
import { accountStorage } from './util/AccountStorage.js';
import { forgetViewSession } from './view-state.js';
import { charactersPage } from './characters-page.js';
import { userTextEditor, userTextReader } from './message-text.js';
import { characterEditorPage } from './character-editor-page.js';

/** Legacy accountStorage key for welcome-screen pins, from before the server stored them. */
const OLD_PINS_KEY = 'pinnedChats';

/** @type {string | null} Last `sessionHeaderValue()` seen by `chatTabChanged`. */
let oldSession = null;

/** @type {import('/ui/entry.js').StartOptions['tabs']} */
const tabsOldPage = {
    mayClose: () => mayLeaveChat(),
    failed: message => toastr.warning(message),
    shown: uncoverSheld,
    chatTabChanged(session) {
        const now = sessionHeaderValue();
        if (now === oldSession) return;
        oldSession = now;
        if (session === null && openChatOwner()) void clearOpenChat();
        if (newUiStarted()) void newUi().oldSessionMoved();
    },
    released: session => forgetViewSession(session),
};

/**
 * One-time migration of OLD_PINS_KEY pins to the server; the key is removed once the server accepts them.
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
        console.warn('takeOldPins: unparseable pinnedChats, dropping', error);
    }
    void started.takePins(pins).then(taken => {
        if (taken.ok) accountStorage.removeItem(OLD_PINS_KEY);
        else console.error('takeOldPins: server rejected pins:', taken.error);
    });
}

/**
 * @param {{ presets: import('/ui/entry.js').StartOptions['presets'], quietPrompt: (prompt: string) => Promise<string>, currentChat: () => ({ avatar: string } | { group: string } | null), alternatives: import('/ui/entry.js').StartOptions['swipes'], activations: import('/ui/entry.js').StartOptions['activations'], worldbuilding: import('/ui/entry.js').StartOptions['worldbuilding'], groupLists: import('/ui/entry.js').StartOptions['groupLists'], characterTags: import('/ui/entry.js').StartOptions['characterTags'], tagManager: import('/ui/entry.js').StartOptions['tagManager'], characterFields: import('/ui/entry.js').StartOptions['characterFields'], currentCharacter: () => string | null }} options
 */
export function startNewUi({ quietPrompt, currentChat, swipes, activations, worldbuilding, currentCharacter, presets, groupLists, characterTags, tagManager, characterFields }) {
    if (newUiStarted()) return newUi();
    const element = (/** @type {string} */ id) => {
        const found = document.getElementById(id);
        if (!found) throw new Error(`startNewUi: missing container #${id}`);
        return found;
    };
    const one = (/** @type {string} */ selector) => {
        const found = document.querySelector(selector);
        if (!(found instanceof HTMLElement)) throw new Error(`startNewUi: missing element ${selector}`);
        return found;
    };
    const started = start({
        presets,
        characterTags,
        tagManager,
        characterFields,
        groupLists,
        headers: () => getRequestHeaders(),
        home: homeSession,
        oldSession: sessionHeaderValue,
        tabs: tabsOldPage,
        characters: charactersPage,
        characterEditor: characterEditorPage,
        t: (text, key) => (isText(text) ? textString(text, { translate: (textKey) => translate(textKey) }) : translate(text, key ?? null)),
        quietPrompt,
        currentChat,
        swipes,
        userText: userTextReader,
        userTextEditor,
        activations,
        worldbuilding,
        usageStats: {
            currentCharacter,
            failed: message => toastr.error(message),
        },
        recentHistory: recentHistoryOldPage,
        personas: {
            crop: (image, crop) => adjustCrop(image, crop),
            imageFile: file => ensureImageFormatSupported(file),
            attributeMessages: attributeMessagesToPersona,
            textPorts(persona) {
                const ports = promptTextPorts({ kind: 'notes', scope: personaScope(persona) });
                return { ...ports, count: host => ports.count(host, { draft: true }) };
            },
            expand: (state, changed, persona) => void expandText({ text: state.read(), kind: 'notes', macros: true, state, changed, scope: personaScope(() => persona) }),
        },
        containers: {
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
            usageStats: { character: one('.rm_stats_button') },
            main: element('sheld'),
            tabStrip: element('tab_strip'),
            home: element('home_tab'),
            pageTabs: element('page_tabs'),
            chat: element('chat_tab'),
            optionsButton: element('options_button'),
        },
    });
    oldSession = sessionHeaderValue();
    followChatTab(() => started.tabs.chatSession());
    setNewUi(started);
    takeOldPins(started);
    characterFields.ready();
    const page = started;
    attachNewPage({ views: push => page.receive(push), connected: () => void page.reconnected() });
    return started;
}

export { newUi, newUiStarted };
