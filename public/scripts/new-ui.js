import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { t } from './i18n.js';
import { connected } from './request-headers.js';
import { ensureImageFormatSupported } from './utils.js';
import { countWithConnection } from './tokenizers.js';
import { getRequestHeaders, uncoverSheld } from '../script.js';
import { forgetViewSession } from './view-state.js';
import { charactersPage } from './characters-page.js';
import { characterDeletionOldPage } from './character-deletion.js';
import { userTextEditor, userTextReader } from './message-text.js';
import { messageVoiceOf } from './chat-text/message-drawing.js';
import { characterEditorPage } from './character-editor-page.js';

/** @type {import('/ui/entry.js').StartOptions['tabs']} */
const tabsOldPage = {
    shown: uncoverSheld,
    released: session => forgetViewSession(session),
};

/** @type {import('./chat-text/message-drawing.js').NameValues} */
async function nameValues({ history, at, speaker, persona, user }, sources) {
    const response = await fetch('/api/macros/values', {
        method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ history, node_id: at, speaker, persona, user, macros: sources }),
    }).catch(() => null);
    if (!response?.ok) return null;
    const { values, about } = await response.json();
    return { values: Object.fromEntries(sources.map((source, i) => [source, values[i]])), about };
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
        chats: { settingsStored },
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
