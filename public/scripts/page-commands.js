import { recheckConnection } from '../script.js';
import { fieldEditOpen, handleFieldEditKey } from './character-field-editor.js';
import { loadedChatEditor } from './chat-text/editors.js';
import { EDITOR_KEYS, FORMAT_KEYS, formatCommandId } from './chat-text/format-keys.js';
import { formatTextarea } from './input-md-formatting.js';
import { t } from './i18n.js';
import { newUi } from './new-ui-page.js';
import { markdownHotkeys } from './power-user.js';
import { download } from './utils.js';

/** @typedef {import('/ui/entry.js').Command} Command */

/**
 * Finds the topmost open panel for Escape to close.
 * @returns {(() => void) | undefined}
 */
function topPanelCloser() {
    const click = (/** @type {string} */ selector) => () => void $(selector).trigger('click');
    if ($('#dialogue_popup').is(':visible')) {
        return $('#dialogue_popup_cancel').is(':visible') ? click('#dialogue_popup_cancel') : click('#dialogue_popup_ok');
    }
    if ($('#select_chat_popup').is(':visible')) return click('#select_chat_cross');
    if ($('#dialogue_del_mes_cancel').is(':visible')) return click('#dialogue_del_mes_cancel');
    const drawers = $('.drawer-content:visible')
        .not('#left-nav-panel')
        .not('#floatingPrompt')
        .not('#cfgConfig')
        .not('#logprobsViewer')
        .not('#movingDivs > div');
    if (drawers.length) return () => void drawers.parent().find('.drawer-icon').trigger('click');
    if ($('#logprobsViewer').is(':visible')) return click('#logprobsViewerClose');
    if ($('#cfgConfig').is(':visible')) return click('#CFGClose');
    if ($('#floatingPrompt').is(':visible')) return click('#ANClose');
    const moving = $('#movingDivs > div').toArray().reverse().find(div => $(div).is(':visible'));
    if (moving) return () => void $(moving).find('.floating_panel_close, .dragClose').trigger('click');
    if ($('#left-nav-panel').is(':visible')) return click('#leftNavDrawerIcon');
    if ($('.draggable').is(':visible')) return () => void $('.draggable:first').remove();
    return undefined;
}

/**
 * Actions injected by the caller, because their modules import script.js, which imports this module.
 * @typedef {object} ConnectionActions
 * @property {() => Promise<void>} testMessage
 * @property {() => Promise<void>} authorizeOpenRouter
 * @property {() => Promise<void>} browseFeatherlessModels
 * @property {() => Promise<void>} downloadOllamaModel
 * @property {() => Promise<void>} downloadTabbyModel
 */

/**
 * Connection commands, shown as buttons on the Connection page.
 * @param {ConnectionActions} actions
 * @returns {Command[]}
 */
function connectionCommands(actions) {
    const category = t`Connection`;
    return [
        {
            id: 'connection.refresh',
            label: t`Refresh connection`,
            category,
            icon: 'fa-rotate',
            page: { tag: 'connection' },
            run: () => recheckConnection(),
        },
        {
            id: 'connection.testMessage',
            label: t`Send a test message`,
            category,
            icon: 'fa-paper-plane',
            page: { tag: 'connection' },
            run: () => void actions.testMessage(),
        },
        {
            id: 'connection.authorizeOpenRouter',
            label: t`Get an OpenRouter key`,
            category,
            icon: 'fa-key',
            page: { tag: 'connection', backends: ['openrouter'] },
            run: () => void actions.authorizeOpenRouter(),
        },
        // Backend-specific special cases, each in its own module under connection-extras/.
        {
            id: 'connection.browseFeatherlessModels',
            label: t`Browse Featherless models`,
            category,
            icon: 'fa-table-cells',
            page: { tag: 'connection', backends: ['featherless'] },
            run: () => void actions.browseFeatherlessModels(),
        },
        {
            id: 'connection.downloadOllamaModel',
            label: t`Download an Ollama model`,
            category,
            icon: 'fa-download',
            page: { tag: 'connection', backends: ['ollama'] },
            run: () => void actions.downloadOllamaModel(),
        },
        {
            id: 'connection.downloadTabbyModel',
            label: t`Download a model into TabbyAPI`,
            category,
            icon: 'fa-download',
            page: { tag: 'connection', backends: ['tabby'] },
            run: () => void actions.downloadTabbyModel(),
        },
    ];
}

/** Writes the tab's chat completion settings as SillyTavern's preset file, saying what the file can't hold. */
async function exportChatCompletionPreset() {
    const { files, warnings } = await newUi().presets.exportUpstream(['openai']);
    const { name, ...file } = files.openai ?? {};
    download(JSON.stringify(file, null, 4), `${name || t`Prompts`}.json`, 'application/json');
    if (warnings.length) toastr.warning(warnings.join('\n'), t`Not in the file`, { timeOut: 0, extendedTimeOut: 0, closeButton: true });
}

/** @returns {HTMLTextAreaElement | null} focused textarea with the `mdHotkeys` class */
function focusedTextarea() {
    const at = document.activeElement;
    return at instanceof HTMLTextAreaElement && at.classList.contains('mdHotkeys') ? at : null;
}

/**
 * Formatting commands for the focused chat editor or `mdHotkeys` textarea.
 * @returns {Command[]}
 */
function formatCommands() {
    const category = t`Formatting`;
    return FORMAT_KEYS.map(key => {
        const allowed = () => !key.hotkeys || markdownHotkeys();
        return {
            id: formatCommandId(key.id),
            label: key.label(t),
            category,
            keys: [key.keys],
            typing: true,
            when: () => allowed() && ((loadedChatEditor()?.focusedTool(key.id) ?? null) !== null || (key.hotkeys && focusedTextarea() !== null)),
            run: () => {
                const focused = loadedChatEditor()?.focusedTool(key.id);
                if (focused) return focused.tool.run(focused.view);
                const textarea = focusedTextarea();
                return textarea ? formatTextarea(textarea, /** @type {Parameters<typeof formatTextarea>[1]} */ (key.id)) : false;
            },
        };
    });
}

/**
 * Non-formatting editor commands (find, select, paste mode) for the focused chat editor.
 * @returns {Command[]}
 */
function editorCommands() {
    const category = t`Formatting`;
    return EDITOR_KEYS.map(key => ({
        id: key.command,
        label: key.label(t),
        category,
        keys: key.keys,
        typing: true,
        when: () => {
            const focused = loadedChatEditor()?.focusedTool(key.id) ?? null;
            return focused !== null && focused.tool.applies?.(focused.view.state) !== false;
        },
        run: () => {
            const focused = loadedChatEditor()?.focusedTool(key.id);
            return focused ? focused.tool.run(focused.view) : false;
        },
    }));
}

/**
 * The window's commands that old code runs; the chat's are the chat page's (`packages/ui/src/chats.ts`).
 * @param {ConnectionActions} actions
 */
export function registerPageCommands(actions) {
    const commands = newUi().commands;
    const editing = t`Editing`;
    const panels = t`Panels`;
    commands.register([{
        id: 'prompts.exportChatCompletion',
        label: t`Export for SillyTavern`,
        category: t`Prompts`,
        icon: 'fa-file-export',
        page: { tag: 'prompts' },
        run: () => void exportChatCompletionPreset(),
    }]);
    commands.register([...formatCommands(), ...editorCommands()], { capture: true });
    // Captured before the editor's own handler for Enter
    commands.register([
        {
            id: 'characterField.save',
            label: t`Save the character field`,
            category: editing,
            keys: ['$mod+Enter'],
            typing: true,
            when: fieldEditOpen,
            run: () => handleFieldEditKey('confirm'),
        },
    ], { capture: true });
    commands.register([
        {
            id: 'characterField.leave',
            label: t`Stop editing the character field`,
            category: editing,
            keys: ['Escape'],
            typing: true,
            when: fieldEditOpen,
            run: () => handleFieldEditKey('escape'),
        },
        {
            id: 'panel.close',
            label: t`Close the top panel`,
            category: panels,
            keys: ['Escape'],
            typing: true,
            when: () => topPanelCloser() !== undefined,
            run: () => topPanelCloser()?.(),
        },
        {
            id: 'help.open',
            label: t`Help`,
            category: t`General`,
            icon: 'fa-circle-question',
            run: () => void $('#option_help').trigger('click'),
        },
    ]);
    commands.register(connectionCommands(actions));
}
