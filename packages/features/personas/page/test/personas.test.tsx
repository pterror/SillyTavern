import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { byRole, nameOf, press, theOne } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { Persona, PersonasView } from '../../protocol.ts';
import { Personas } from '../Personas.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const persona = (avatar: string, name: string): Persona => ({
    avatar,
    name: data(name),
    thing: avatar,
    title: data(''),
    description: data(`${name} is {{user}}.`),
    position: 0,
    depth: 2,
    role: 0,
    lorebook: data(''),
    thumbnail: `/thumbnail/${avatar}`,
    image: `User Avatars/${avatar}`,
    crop: null,
});

function mount() {
    const [view] = createSignal<PersonasView>({
        personas: [persona('ann.png', 'Ann'), persona('bo.png', 'Bo'), persona('cy.png', 'Cy')],
        open: 'bo.png',
        inUse: { avatar: 'bo.png', missing: false, level: 'user', atTop: true },
        options: { sortOrder: 'az' },
        chat: false,
        nameStyles: { styles: {}, things: {} },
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
                    id: 'personas',
                    session: () => 's',
                    client,
                    active: () => true,
                    openPage: async () => ({ error: 'no tabs' }),
                }}
            >
                {toElement(
                    viewOf(Personas, {
                        old: {
                            crop: async () => null,
                            imageFile: async (file) => file,
                            attributeMessages: async () => {},
                            countTokens: async () => 7,
                        },
                        levels: null,
                        thumbnailSize: null,
                        worlds: () => [data('Atlas')],
                        openWorld: vi.fn(),
                        openUsageStats: async () => null,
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
    const grid = () => theOne(host, 'grid', 'Personas');
    const items = () => [...grid().querySelectorAll<HTMLElement>('[data-item]')];
    return { host, sent, grid, items };
}

test('shows the personas with the one in use current; Enter on another uses it and opens it', async () => {
    const { sent, grid, items } = mount();
    expect(items().map(nameOf)).toEqual(['Ann', 'Bo', 'Cy']);
    expect(items().map((cell) => cell.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    grid().focus();
    press(grid(), 'Home');
    press(grid(), 'Enter');
    await vi.waitFor(() =>
        expect(sent).toEqual([
            { type: 'personas.view', payload: { open: 'ann.png' } },
            { type: 'personas.use', payload: { avatar: 'ann.png' } },
        ]),
    );
});

test('opens the persona the view names, its description counted', async () => {
    const { host } = mount();
    expect(byRole(host, 'textbox', 'Name').map((field) => (field as HTMLInputElement).value)).toEqual(['Bo']);
    expect(host.textContent).toContain('Bo is {{user}}.');
    await vi.waitFor(() => expect(host.textContent).toContain('~7 tokens'));
});

test('deletes the picked personas together after asking', async () => {
    const { host, sent, grid, items } = mount();
    grid().focus();
    press(grid(), 'Home');
    press(grid(), ' ', { code: 'Space' });
    press(grid(), 'ArrowRight');
    press(grid(), 'ArrowRight');
    press(grid(), ' ', { code: 'Space' });
    await vi.waitFor(() =>
        expect(
            items()
                .filter((cell) => cell.getAttribute('aria-selected') === 'true')
                .map(nameOf),
        ).toEqual(['Ann', 'Bo']),
    );
    press(theOne(host, 'button', 'Delete…'), 'Enter');
    const dialog = await vi.waitFor(() => theOne(document.body, 'dialog', 'Delete personas'));
    expect(dialog.textContent).toContain('Delete 2 personas and their images?');
    press(theOne(dialog, 'button', 'Delete'), 'Enter');
    await vi.waitFor(() =>
        expect(sent).toEqual([{ type: 'personas.delete', payload: { avatars: ['ann.png', 'bo.png'] } }]),
    );
});
