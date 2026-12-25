import { render } from '@solidjs/web';
import { afterEach, expect, test } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, press, settle, theOne } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { Item } from '../../protocol.ts';
import { Bin } from '../Bin.tsx';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const itemOf = (id: number, over: Partial<Item> = {}): Item => ({
    thing: { entity: String(id) },
    kind: 'character',
    name: data(`Item ${id}`),
    people: [],
    start: data(''),
    time: Date.UTC(2026, 0, 2),
    inside: {},
    bytes: 1500,
    counting: false,
    cursor: String(id),
    ...over,
});

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

async function mount(held: Item[], refusal: string | null = null) {
    const sent: { type: string; payload: unknown }[] = [];
    const reads: { after: string | null; limit: number }[] = [];
    let restored = 0;
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            if (refusal !== null) return { ok: false, error: refusal };
            const { thing } = payload as { thing?: unknown };
            const kept = held.filter((each) => type !== 'bin.emptyAll' && each.thing !== thing);
            held.splice(0, held.length, ...kept);
            return { ok: true };
        },
        view: () => () => undefined,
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
            <KitProvider value={kit}>
                <TabProvider
                    value={{
                        id: 'bin',
                        session: () => 'bin',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    {toElement(
                        viewOf(Bin, {
                            list: async (page) => {
                                reads.push(page);
                                const from = held.findIndex((each) => each.cursor === page.after) + 1;
                                return held.slice(from, from + page.limit);
                            },
                            restored: async () => {
                                restored += 1;
                            },
                        }),
                    )}
                </TabProvider>
            </KitProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    await settle();
    return { host, sent, reads, restored: () => restored };
}

const button = (name: string) => theOne(document.body, 'button', name);
const open = async (host: HTMLElement, name: string) => {
    const cell = [...host.querySelectorAll<HTMLElement>('[data-tree-cell]')].find((each) =>
        each.textContent?.includes(name),
    );
    cell!.click();
    await settle();
};

test('says what each item is and what belongs to it', async () => {
    const { host } = await mount([
        itemOf(1, { name: data('Aria'), inside: { history: 1, line: 2 } }),
        itemOf(2, { kind: 'line', name: null, people: [data('Bo'), data('Cy')], start: data('Hello there') }),
    ]);
    expect(host.textContent).toContain('Character · with 1 chat history, 2 branches of messages · About 2 KB');
    expect(host.textContent).toContain('Messages with Bo, Cy');
    expect(host.textContent).toContain('Messages · About 2 KB · Hello there');
});

test('restores an item, and shows what came back', async () => {
    const { host, sent, restored } = await mount([itemOf(1), itemOf(2)]);
    await open(host, 'Item 1');
    press(button('Restore'), 'Enter');
    await settle();
    expect(sent).toEqual([{ type: 'bin.restore', payload: { thing: { entity: '1' } } }]);
    expect(restored()).toBe(1);
    expect(host.textContent).not.toContain('Item 1');
    expect(host.textContent).toContain('Item 2');
});

test('deletes for good only after asking', async () => {
    const { host, sent } = await mount([itemOf(1)]);
    await open(host, 'Item 1');
    press(button('Delete for good…'), 'Enter');
    await settle();
    expect(sent).toEqual([]);
    press(button('Delete for good'), 'Enter');
    await settle();
    expect(sent).toEqual([{ type: 'bin.empty', payload: { thing: { entity: '1' } } }]);
    expect(host.textContent).toContain('Nothing is here');
});

test('empties the bin only after asking', async () => {
    const { host, sent } = await mount([itemOf(1), itemOf(2)]);
    press(button('Empty the recycle bin'), 'Enter');
    await settle();
    expect(sent).toEqual([]);
    press(button('Delete everything in it'), 'Enter');
    await settle();
    expect(sent).toEqual([{ type: 'bin.emptyAll', payload: {} }]);
    expect(host.textContent).toContain('Nothing is here');
});

test('a refused restore says why and keeps the item', async () => {
    const { host } = await mount([itemOf(1)], 'Restore that first.');
    await open(host, 'Item 1');
    press(button('Restore'), 'Enter');
    await settle();
    expect(document.body.textContent).toContain('Restore that first.');
    expect(byRole(host, 'treegrid')).toHaveLength(1);
});

test('reads a page at a time', async () => {
    const { reads } = await mount(Array.from({ length: 80 }, (_, i) => itemOf(i + 1)));
    expect(reads[0]).toEqual({ after: null, limit: 30 });
    expect(reads.slice(1).every(({ after }) => after !== null)).toBe(true);
});
