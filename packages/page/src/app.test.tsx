import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { useCommands } from './app.ts';
import type { AppCommands } from './app-api.ts';
import type { Client } from './client.ts';
import { UiProvider, untranslated } from './context.ts';
import { testCommands } from './focus-actions.ts';

test('useCommands registers a page’s commands, worded now, and lists each with its bindings', () => {
    const client = {} as Client;
    const shared = testCommands();
    let commands: AppCommands | undefined;
    const host = document.createElement('div');
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...shared, t: untranslated }}>
                {(() => {
                    commands = useCommands();
                    return null;
                })()}
            </UiProvider>
        ),
        host,
    );
    let ran = 0;
    const stop = commands!.register([
        {
            id: 'help.search',
            label: text`Search help`,
            category: text`Help`,
            keys: ['ctrl+f'],
            run: () => {
                ran += 1;
            },
        },
    ]);
    const listed = commands!.all().find((command) => command.id === 'help.search');
    expect(listed).toMatchObject({ label: 'Search help', category: 'Help', hidden: false });
    expect(listed?.bindings).toEqual([{ parts: ['Ctrl', 'F'], text: 'Ctrl+F' }]);
    shared.commands
        .all()
        .find((command) => command.id === 'help.search')
        ?.run(new Event('command'));
    expect(ran).toBe(1);
    stop();
    expect(commands!.all().some((command) => command.id === 'help.search')).toBe(false);
    dispose();
});
