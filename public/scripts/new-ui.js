import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { t } from './i18n.js';
import { connected } from './request-headers.js';
import { copyText, ensureImageFormatSupported } from './utils.js';
import { countWithConnection, getTokenizerState } from './tokenizers.js';
import { applyServerGreetings, getRequestHeaders, name1, uncoverSheld } from '../script.js';
import { confirmsDelete } from './power-user.js';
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

/** @type {import('/ui/entry.js').StartOptions['tabs']} */
const tabsOldPage = {
    shown: uncoverSheld,
    released: session => forgetViewSession(session),
};

/** @type {import('/ui/entry.js').StartOptions['swipes']} */
const swipesOldPage = {
    tokenizer: getTokenizerState,
    confirmRemove: confirmsDelete,
    greetingsChanged: card => applyServerGreetings(card.avatar, card),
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
        const { stream, data } = await sendGeneration(body);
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
 * @param {{ messages: ReturnType<typeof import('./chat-text/message-drawing.js').messageDrawing>, settingsStored: () => Promise<void>, presets:import('/ui/entry.js').StartOptions['presets'], worldbuilding: import('/ui/entry.js').StartOptions['worldbuilding'], tagManager: import('/ui/entry.js').StartOptions['tagManager'] }} options
 */
export function startNewUi({ messages, settingsStored, worldbuilding, presets, tagManager }) {
    if (newUiStarted()) return newUi();
    const element = (/** @type {string} */ id) => {
        const found = document.getElementById(id);
        if (!found) throw new Error(`startNewUi: missing container #${id}`);
        return found;
    };
    const started = start(connected, {
        presets,
        tagManager,
        tabs: tabsOldPage,
        characters: charactersPage,
        characterEditor: characterEditorPage,
        chats: {
            query, post, importFile, attach, copy: copyText, sendsOnEnter: shouldSendOnEnter, suggesting: messages.suggesting, settingsStored, cardStyles: messages.cardStyles,
            async generated(body) {
                await settingsStored();
                return generated(body);
            },
            settingLabel: setting => schemaOf(setting)?.label ?? null,
        },
        swipes: swipesOldPage,
        userText(host, voice, showing) {
            const message = messageVoiceOf(voice);
            return message ? messages.reader(host, message, showing) : userTextReader(host, voice, showing);
        },
        userTextEditor(host, editing, showing) {
            const message = messageVoiceOf(editing.voice);
            return message ? messages.editor(host, editing, message, nameValues, showing) : userTextEditor(host, editing, showing);
        },
        worldbuilding,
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
            main: element('sheld'),
            tabStrip: element('tab_strip'),
            home: element('home_tab'),
            pageTabs: element('page_tabs'),
        },
    });
    setNewUi(started);
    return started;
}

export { newUi, newUiStarted };
