import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { act, attachNewPage, followChatTab, homeSession, sessionHeaderValue } from './tab-session.js';
import { t, translate } from './i18n.js';
import { isText, textString } from '../../packages/protocol/src/text.js';
import { recentHistoryOldPage } from './recent-history.js';
import { knownUserHandle } from './user.js';
import { copyText, ensureImageFormatSupported } from './utils.js';
import { countWithConnection } from './tokenizers.js';
import { getRequestHeaders, name1, uncoverSheld } from '../script.js';
import { shouldSendOnEnter } from './RossAscends-mods.js';
import { forgetViewSession } from './view-state.js';
import { charactersPage } from './characters-page.js';
import { characterDeletionOldPage } from './character-deletion.js';
import { userTextEditor, userTextReader } from './message-text.js';
import { messageVoiceOf } from './chat-text/message-drawing.js';
import { characterEditorPage } from './character-editor-page.js';
import { attachmentRefusal, storeAttachment } from './chats.js';
import { sendGeneration, wholeReplyOf } from './generation-request.js';
import { schemaOf } from './setting-schemas.js';

/** @type {string | null} Last `sessionHeaderValue()` seen by `chatTabChanged`. */
let oldSession = null;

/** @type {import('/ui/entry.js').StartOptions['tabs']} */
const tabsOldPage = {
    failed: message => toastr.warning(message),
    shown: uncoverSheld,
    chatTabChanged() {
        const now = sessionHeaderValue();
        if (now === oldSession) return;
        oldSession = now;
        if (newUiStarted()) void newUi().oldSessionMoved();
    },
    released: session => forgetViewSession(session),
};

/** @type {import('/ui/entry.js').StartOptions['chats']['query']} */
async function query(type, payload) {
    try {
        const response = await fetch(`/api/ui/${type}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(payload) });
        return await response.json();
    } catch (error) {
        console.error(`query ${type} failed:`, error);
        return { ok: false, error: t`The server couldn't be reached.` };
    }
}

/** @type {import('/ui/entry.js').StartOptions['chats']['post']} */
async function post(path, body) {
    try {
        const response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        const value = await response.json().catch(() => null);
        if (response.ok) return { ok: true, value };
        return { ok: false, error: value?.error?.message ?? t`The server answered with an error (${response.status}).` };
    } catch (error) {
        console.error(`${path} failed:`, error);
        return { ok: false, error: t`The server couldn't be reached.` };
    }
}

/** @type {import('./chat-text/message-drawing.js').NameValues} */
async function nameValues({ history, at, speaker, persona, user }, sources) {
    const answer = await post('/api/macros/values', { history, node_id: at, speaker, persona, user, macros: sources });
    if (!answer.ok) return null;
    const { values, about } = /** @type {any} */ (answer.value);
    return { values: Object.fromEntries(sources.map((source, i) => [source, values[i]])), about };
}

/** @type {import('/ui/entry.js').StartOptions['chats']['attach']} */
async function attach(file) {
    const refusal = await attachmentRefusal(file);
    if (refusal !== null) throw new Error(refusal);
    return storeAttachment(file);
}

/** @type {import('/ui/entry.js').StartOptions['chats']['generated']} */
async function generated(body) {
    try {
        const { stream, data } = await sendGeneration(body, new AbortController().signal);
        const whole = stream ? await wholeReplyOf(stream) : data;
        return whole?.reply?.mes ?? whole?.generated?.text ?? '';
    } catch (error) {
        throw new Error(/** @type {any} */ (error)?.error?.message ?? String(error));
    }
}

/** @type {import('/ui/entry.js').StartOptions['chats']['importFile']} */
async function importFile(file, into) {
    const form = new FormData();
    for (const [field, id] of Object.entries(into)) form.set(field, id);
    form.set('file_type', file.name.split('.').at(-1)?.toLowerCase() ?? '');
    form.set('user_name', name1);
    form.set('avatar', file);
    try {
        const response = await fetch('/api/chats/import', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        const value = await response.json().catch(() => null);
        if (response.ok) return { ok: true, value };
        return { ok: false, error: value?.error ?? t`The server answered with an error (${response.status}).` };
    } catch (error) {
        console.error('importFile failed:', error);
        return { ok: false, error: t`The server couldn't be reached.` };
    }
}

/**
 * @param {{ messages: ReturnType<typeof import('./chat-text/message-drawing.js').messageDrawing>, settingsStored: () => Promise<void>, presets:import('/ui/entry.js').StartOptions['presets'], swipes: import('/ui/entry.js').StartOptions['swipes'], activations: import('/ui/entry.js').StartOptions['activations'], replies: import('/ui/entry.js').StartOptions['replies'], worldbuilding: import('/ui/entry.js').StartOptions['worldbuilding'], groupLists: import('/ui/entry.js').StartOptions['groupLists'], characterTags: import('/ui/entry.js').StartOptions['characterTags'], tagManager: import('/ui/entry.js').StartOptions['tagManager'], characterFields: import('/ui/entry.js').StartOptions['characterFields'], currentCharacter: () => string | null }} options
 */
export function startNewUi({ messages, settingsStored, swipes, activations, replies, worldbuilding, currentCharacter, presets, groupLists, characterTags, tagManager, characterFields }) {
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
        act,
        home: homeSession,
        account: knownUserHandle(),
        oldSession: sessionHeaderValue,
        tabs: tabsOldPage,
        characters: charactersPage,
        characterEditor: characterEditorPage,
        t: (text, key) => (isText(text) ? textString(text, { translate: (textKey) => translate(textKey) }) : translate(text, key ?? null)),
        chats: {
            query, post, importFile, attach, copy: copyText, sendsOnEnter: shouldSendOnEnter, suggesting: messages.suggesting, settingsStored, cardStyles: messages.cardStyles,
            async generated(body) {
                await settingsStored();
                return generated(body);
            },
            settingLabel: setting => schemaOf(setting)?.label ?? null,
        },
        swipes,
        userText(host, voice) {
            const message = messageVoiceOf(voice);
            return message ? messages.reader(host, message) : userTextReader(host, voice);
        },
        userTextEditor(host, editing) {
            const message = messageVoiceOf(editing.voice);
            return message ? messages.editor(host, editing, message, nameValues) : userTextEditor(host, editing);
        },
        activations,
        replies,
        worldbuilding,
        usageStats: {
            currentCharacter,
            failed: message => toastr.error(message),
        },
        recentHistory: recentHistoryOldPage,
        characterDeletion: characterDeletionOldPage,
        personas: {
            async create(name, image) {
                const form = new FormData();
                form.set('ch_name', name);
                form.set('list', 'personas');
                // An Upload is a File: only the kit's chooseFiles makes one.
                if (image) form.set('avatar', await ensureImageFormatSupported(/** @type {any} */ (image)));
                const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
                if (!response.ok) return { error: t`The persona was not made.` };
                return { character: (await response.json()).character };
            },
            countTokens: async text => (await countWithConnection([text])).counts[0] ?? null,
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
        },
    });
    oldSession = sessionHeaderValue();
    followChatTab(() => started.tabs.chatSession());
    setNewUi(started);
    characterFields.ready();
    const page = started;
    attachNewPage({ views: push => page.receive(push), connected: () => void page.reconnected() });
    return started;
}

export { newUi, newUiStarted };
