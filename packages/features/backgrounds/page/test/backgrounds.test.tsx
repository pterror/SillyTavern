import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { byRole, nameOf, press, theOne } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { Background, BackgroundsView } from '../../protocol.ts';
import { Backgrounds } from '../Backgrounds.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const background = (file: string, folders: string[] = []): Background => ({
    id: file,
    file,
    title: data(file.replace(/\.[^.]+$/, '')),
    url: `backgrounds/${file}`,
    thumbnail: `/thumbnail/${file}`,
    animated: false,
    color: null,
    folders,
});

function mount(chat: Background[] | null = null) {
    const [view] = createSignal<BackgroundsView>({
        system: [background('dawn.png', ['f1']), background('dusk.png'), background('night.png', ['f1'])],
        folders: [{ id: 'f1', name: data('Sky') }],
        chat,
        selected: 'dusk.png',
        selectedAtTop: true,
        options: { fitting: 'classic', animatedThumbnails: true, sortOrder: 'az' },
    });
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return { ok: true };
        },
        view: <T,>() => view as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <TabProvider
                value={{
                    id: 'backgrounds',
                    session: () => 's',
                    client,
                    active: () => true,
                    openPage: async () => ({ error: 'no tabs' }),
                }}
            >
                {toElement(
                    viewOf(Backgrounds, {
                        quietPrompt: vi.fn(),
                        prepare: async (file) => file,
                        levels: null,
                        thumbnailSize: null,
                    }),
                )}
            </TabProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const library = () => theOne(host, 'grid', 'Library');
    const items = () => [...library().querySelectorAll<HTMLElement>('[data-item]')];
    return { host, sent, library, items };
}

test('shows the library with the applied background current; Enter on another applies it', async () => {
    const { sent, library, items } = mount();
    expect(items().map(nameOf)).toEqual(['dawn', 'dusk', 'night']);
    expect(items().map((cell) => cell.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    library().focus();
    press(library(), 'Home');
    press(library(), 'Enter');
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'backgrounds.select', payload: { file: 'dawn.png' } }]));
});

test('adds the picked backgrounds to the folders chosen in a dialog', async () => {
    const { host, sent, library, items } = mount();
    library().focus();
    press(library(), 'Home');
    press(library(), ' ', { code: 'Space' });
    press(library(), 'ArrowRight');
    press(library(), 'ArrowRight');
    press(library(), ' ', { code: 'Space' });
    await vi.waitFor(() =>
        expect(
            items()
                .filter((cell) => cell.getAttribute('aria-selected') === 'true')
                .map(nameOf),
        ).toEqual(['dawn', 'dusk']),
    );
    expect(byRole(host, 'status').some((status) => status.textContent.includes('2 selected'))).toBe(true);
    press(theOne(host, 'button', 'Add to folder…'), 'Enter');
    const dialog = await vi.waitFor(() => theOne(document.body, 'dialog', 'Add to folders'));
    // A checkbox's Space presses as it comes up.
    const sky = theOne(dialog, 'checkbox', 'Sky');
    press(sky, ' ', { code: 'Space' });
    sky.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
    flush();
    await vi.waitFor(() => expect(sky.getAttribute('aria-checked')).toBe('true'));
    press(theOne(dialog, 'button', 'Save'), 'Enter');
    await vi.waitFor(() =>
        expect(sent).toEqual([
            { type: 'backgrounds.folders.add', payload: { files: ['dawn.png', 'dusk.png'], folders: ['f1'] } },
        ]),
    );
});

test('says to open a chat for chat images when none is open', async () => {
    const { host } = mount();
    press(theOne(host, 'tab', 'Library'), 'ArrowRight');
    await vi.waitFor(() => expect(host.textContent).toContain('Open a tab with messages to add a background there.'));
});
