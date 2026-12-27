import type { Command } from '@st/page/commands';
import {
    authorizeOpenRouter,
    browseFeatherlessModels,
    downloadOllamaModel,
    downloadTabbyModel,
    sendTestMessage,
} from './connection-extras.tsx';
import type { ConnectionPorts } from './connection-extras.tsx';

/** The window's commands that no page registers: those of the Connection and Prompts pages, and what opens a dialog. */
export function connectionCommands(how: {
    t: (words: string) => string;
    connection: ConnectionPorts;
    headers: () => Record<string, string>;
    exportPrompts: () => Promise<void>;
    openHelp: () => Promise<void>;
    openDevices: () => void;
    openDebug: () => void;
}): Command[] {
    const { t, connection } = how;
    const category = t('Connection');
    const general = t('General');
    const failed = (error: unknown) => {
        console.error(error);
        connection.notices.failed(error instanceof Error ? error.message : String(error));
    };
    const run = (work: () => Promise<unknown>) => () => void work().catch(failed);
    return [
        {
            id: 'prompts.exportChatCompletion',
            label: t('Export for SillyTavern'),
            category: t('Prompts'),
            icon: 'fa-file-export',
            page: { tag: 'prompts' },
            run: run(how.exportPrompts),
        },
        { id: 'help.open', label: t('Help'), category: general, icon: 'fa-circle-question', run: run(how.openHelp) },
        { id: 'devices.open', label: t('Devices'), category: general, icon: 'fa-laptop', run: how.openDevices },
        { id: 'debug.open', label: t('Debug Menu'), category: general, icon: 'fa-bug', run: how.openDebug },
        {
            id: 'connection.refresh',
            label: t('Refresh connection'),
            category,
            icon: 'fa-rotate',
            page: { tag: 'connection' },
            run: run(connection.refresh),
        },
        {
            id: 'connection.testMessage',
            label: t('Send a test message'),
            category,
            icon: 'fa-paper-plane',
            page: { tag: 'connection' },
            run: run(() => sendTestMessage(connection, how.headers)),
        },
        {
            id: 'connection.authorizeOpenRouter',
            label: t('Get an OpenRouter key'),
            category,
            icon: 'fa-key',
            page: { tag: 'connection', backends: ['openrouter'] },
            run: run(() => authorizeOpenRouter(connection)),
        },
        {
            id: 'connection.browseFeatherlessModels',
            label: t('Browse Featherless models'),
            category,
            icon: 'fa-table-cells',
            page: { tag: 'connection', backends: ['featherless'] },
            run: run(() => browseFeatherlessModels(connection)),
        },
        {
            id: 'connection.downloadOllamaModel',
            label: t('Download an Ollama model'),
            category,
            icon: 'fa-download',
            page: { tag: 'connection', backends: ['ollama'] },
            run: run(() => downloadOllamaModel(connection)),
        },
        {
            id: 'connection.downloadTabbyModel',
            label: t('Download a model into TabbyAPI'),
            category,
            icon: 'fa-download',
            page: { tag: 'connection', backends: ['tabby'] },
            run: run(() => downloadTabbyModel(connection)),
        },
    ];
}
