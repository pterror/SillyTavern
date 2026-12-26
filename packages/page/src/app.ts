import type { Data } from '@st/protocol/text';
import type * as Api from './app-api.ts';
import { displayedBindings } from './commands.ts';
import type { Command } from './commands.ts';
import { holdClosing } from './closing.ts';
import { useTab as tabOf, useUi } from './context.ts';

export type * from './app-api.ts';

export const useTab: typeof Api.useTab = () => {
    const tab = tabOf();
    return { id: tab.id, client: tab.client, active: tab.active, holdClose: (run) => holdClosing(tab.session(), run) };
};

export const useNotices: typeof Api.useNotices = () => useUi().notices;

const appCommand = (command: Command): Api.AppCommand => ({
    id: command.id,
    label: command.label as Data,
    category: command.category as Data,
    bindings: displayedBindings(command).map((parts) => ({
        parts: parts as readonly Data[],
        text: parts.join('+') as Data,
    })),
    hidden: command.hidden === true,
    ...(command.page === undefined ? {} : { page: command.page }),
    ...(command.when === undefined ? {} : { when: command.when }),
});

export const useCommands: typeof Api.useCommands = () => {
    const { commands, t } = useUi();
    return {
        all: () => commands.all().map(appCommand),
        watch: (listener) => commands.watch(listener),
        register: (specs) =>
            commands.register(
                specs.map((spec): Command => ({
                    id: spec.id,
                    label: t(spec.label),
                    category: t(spec.category),
                    ...(spec.keys === undefined ? {} : { keys: spec.keys }),
                    ...(spec.typing === undefined ? {} : { typing: spec.typing }),
                    ...(spec.when === undefined ? {} : { when: spec.when }),
                    run: () => {
                        spec.run();
                    },
                })),
            ),
    };
};
