import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { HoverCard } from '../protocol.ts';
import { EntryContent } from './EntryContent.tsx';
import { TextPortsProvider } from './Text.tsx';
import { testTextPorts } from './text-ports.testing.ts';

const client: Client = {
    send: async () => ({ ok: true }),
    view: () => () => undefined,
    write: () => {},
    flush: async () => true,
    keptView: () => ({ now: () => undefined, before: () => undefined }),
    sessionMoved: async () => {},
    reread: async () => {},
    version: () => 0,
};

test('includes aliases, keys, title and full body in previews', () => {
    const text = `${'Long entry text. '.repeat(100)}\n\nFinal paragraph.`;
    const entry: HoverCard = {
        book: '1',
        entry: '7',
        label: { thing: '7', text: 'Ilse', labelKind: 'name' },
        title: 'Keeper of the lamp',
        picture: null,
        keys: [
            { text: 'Ilse', isName: true, alsoBringsUp: 0 },
            { text: 'ledger', isName: false, alsoBringsUp: 0 },
        ],
        settings: null,
        text,
        relations: [],
        moreRelations: 0,
        textCut: false,
        triggeredBy: null,
    };
    const host = document.createElement('div');
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TextPortsProvider value={testTextPorts}>
                    <EntryContent entry={entry} />
                </TextPortsProvider>
            </UiProvider>
        ),
        host,
    );
    expect(host.querySelector('.wb-entry-caption')?.textContent).toBe('Keeper of the lamp');
    expect(host.textContent).toContain('Also calledIlse');
    expect(host.textContent).toContain('Triggersledger');
    expect(host.querySelector('.wb-entry-readonly')?.textContent).toBe(text);
    expect(host.querySelector('input, textarea, button')).toBeNull();
    dispose();
});
