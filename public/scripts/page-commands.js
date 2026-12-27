import { t } from './i18n.js';
import { newUi } from './new-ui-page.js';
import { download } from './utils.js';

/** @typedef {import('/ui/entry.js').Command} Command */

/**
 * @typedef {object} ConnectionActions
 * @property {() => Promise<void>} testMessage
 * @property {() => Promise<void>} authorizeOpenRouter
 * @property {() => Promise<void>} browseFeatherlessModels
 * @property {() => Promise<void>} downloadOllamaModel
 * @property {() => Promise<void>} downloadTabbyModel
 * @property {() => Promise<void>} openDeviceList
 * @property {() => Promise<void>} showDebugMenu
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
            run: () => void newUi().settings.refreshConnection().catch(error => console.error('connection.refresh failed:', error)),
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

/**
 * The window's commands that old code runs; the chat's are the chat page's (`packages/ui/src/chats.ts`).
 * @param {ConnectionActions} actions
 */
export function registerPageCommands(actions) {
    const commands = newUi().commands;
    commands.register([{
        id: 'prompts.exportChatCompletion',
        label: t`Export for SillyTavern`,
        category: t`Prompts`,
        icon: 'fa-file-export',
        page: { tag: 'prompts' },
        run: () => void exportChatCompletionPreset(),
    }]);
    commands.register([
        {
            id: 'help.open',
            label: t`Help`,
            category: t`General`,
            icon: 'fa-circle-question',
            async run() {
                const error = await newUi().help.open('');
                if (error !== null) toastr.warning(error);
            },
        },
    ]);
    commands.register([
        {
            id: 'devices.open',
            label: t`Devices`,
            category: t`General`,
            icon: 'fa-laptop',
            run: () => void actions.openDeviceList(),
        },
        {
            id: 'debug.open',
            label: t`Debug Menu`,
            category: t`General`,
            icon: 'fa-bug',
            run: () => void actions.showDebugMenu(),
        },
    ]);
    commands.register(connectionCommands(actions));
}
