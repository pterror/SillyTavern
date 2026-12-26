import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { byRole, nameOf, press, theOne, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { InUseView, Persona, PersonasView } from '../../protocol.ts';
import { Personas } from '../Personas.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const persona = (character: string, name: string): Persona => ({
    character,
    name: data(name),
    title: data(''),
    description: data(`${name} is {{user}}.`),
    position: 'prompt',
    depth: 2,
    role: 'system',
    lorebook: null,
    thumbnail: null,
    elsewhere: false,
});

function mount() {
    const list: PersonasView = {
        personas: [persona('1', 'Ann'), persona('2', 'Bo'), persona('3', 'Cy')],
        sortOrder: 'az',
    };
    const inUse: InUseView = { character: '2', name: 'Bo', missing: false, level: 'user', atTop: true };
    const views: Record<string, unknown> = { personas: list, 'personas.inUse': inUse };
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            if (type === 'personas.tokens') return { ok: true, outcome: { count: 7 } };
            sent.push({ type, payload });
            return { ok: true, ...(type === 'personas.create' ? { outcome: { character: '3' } } : {}) };
        },
        view: <T,>(name: string) => createSignal(views[name])[0] as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const remove = vi.fn(async (_characters: readonly string[]) => {});
    const nothing = async () => {};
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
                        characters: {
                            rename: nothing,
                            duplicate: nothing,
                            remove,
                            changePicture: nothing,
                            cropPicture: nothing,
                            linkLorebook: nothing,
                            listed: async () => null,
                            edit: () => {},
                        },
                        levels: null,
                        thumbnailSize: null,
                        sortOrder: null,
                        worlds: () => [{ id: '20', name: data('Atlas') }],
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
    const names = () => byRole(host, 'textbox', 'Name').map((field) => (field as HTMLInputElement).value);
    return { host, sent, remove, grid, items, names };
}

test('opens the one in use; Enter on another uses it and opens it', async () => {
    const { host, sent, grid, items, names } = mount();
    expect(items().map(nameOf)).toEqual(['Ann', 'Bo', 'Cy']);
    expect(items().map((cell) => cell.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    expect(names()).toEqual(['Bo']);
    await vi.waitFor(() => expect(host.textContent).toContain('~7 tokens'));
    grid().focus();
    press(grid(), 'Home');
    press(grid(), 'Enter');
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'personas.use', payload: { character: '1' } }]));
    await vi.waitFor(() => expect(names()).toEqual(['Ann']));
});

test('deletes the picked personas together', async () => {
    const { host, remove, grid, items } = mount();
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
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(['1', '2']));
});

test('Enter in the name of a new persona makes it and opens it; without a name it says so', async () => {
    const { host, sent, names } = mount();
    press(theOne(host, 'button', 'New persona'), 'Enter');
    const dialog = await vi.waitFor(() => theOne(document.body, 'dialog', 'New persona'));
    const name = theOne(dialog, 'textbox', 'Name') as HTMLInputElement;
    press(name, 'Enter');
    await vi.waitFor(() => expect(dialog.textContent).toContain('Give it a name.'));
    type(name, ' Cy ');
    press(name, 'Enter');
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'personas.create', payload: { name: 'Cy' } }]));
    await vi.waitFor(() => expect(names()).toEqual(['Cy']));
    expect(byRole(document.body, 'dialog', 'New persona')).toEqual([]);
});
