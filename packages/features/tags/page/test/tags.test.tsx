import { flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, nameOf, press, theOne, type } from '@st/kit/testing';
import { data } from '@st/protocol/test-data';
import { AssignTags, createAssigned } from '../Assign.tsx';
import { DeleteTag } from '../Delete.tsx';
import { Maintenance } from '../Maintenance.tsx';
import { TagManager, createManager } from '../Manager.tsx';
import type { ManagerPorts, Row } from '../types.ts';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function stand(draw: () => ReturnType<typeof toElement>) {
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(() => <KitProvider value={kit}>{draw()}</KitProvider>, host);
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return host;
}

const row = (id: string, over: Partial<Row> = {}): Row => ({
    id,
    name: data(id),
    thing: `tag:${id}`,
    count: 2,
    approximate: false,
    pinned: false,
    hidden: false,
    personal: false,
    folder: 'NONE',
    ...over,
});

function ports(over: Partial<ManagerPorts> = {}): ManagerPorts & { calls: unknown[][] } {
    const calls: unknown[][] = [];
    const record =
        (name: string) =>
        (...args: unknown[]) => {
            calls.push([name, ...args]);
            return Promise.resolve();
        };
    const note =
        (name: string) =>
        (...args: unknown[]) => {
            calls.push([name, ...args]);
        };
    return {
        calls,
        move: record('move'),
        search: note('search'),
        sort: note('sort'),
        read: note('read'),
        rename: record('rename'),
        folder: record('folder'),
        hide: record('hide'),
        personal: record('personal'),
        openNameStyle: record('openNameStyle'),
        remove: record('remove'),
        create: async () => {
            calls.push(['create']);
            return 'fresh';
        },
        backup: record('backup'),
        restore: record('restore'),
        prune: record('prune'),
        ...over,
    };
}

test('TagManager lists tags with their looks, counts and states, and edits the chosen one in its detail', async () => {
    const manager = createManager();
    manager.show({
        rows: [row('fantasy', { pinned: true, folder: 'OPEN' }), row('scifi', { hidden: true, approximate: true })],
        sort: 'manual',
        search: '',
        status: 'end',
    });
    const old = ports();
    const host = stand(() => toElement(viewOf(TagManager, { manager, old })));
    const list = theOne(host, 'listbox', 'Tags');
    const options = byRole(list, 'option');
    expect(options.map((option) => option.textContent)).toEqual([
        'fantasyKept at the topOpen folder2',
        'scifiHidden on cards~2',
    ]);
    expect(list.querySelector('[data-thing="tag:fantasy"]')?.textContent).toBe('fantasy');

    press(list, 'Home');
    press(list, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(host.querySelector('[data-kit=section]')).not.toBe(null));
    const name = theOne(host, 'textbox', 'Name');
    type(name, 'Fantasy');
    press(name, 'Enter');
    await vi.waitFor(() => expect(old.calls).toContainEqual(['rename', 'fantasy', 'Fantasy']));
    press(theOne(host, 'switch', 'Show on character cards'), 'Enter');
    await vi.waitFor(() => expect(old.calls).toContainEqual(['hide', 'fantasy', true]));
    press(theOne(host, 'switch', 'Public by default'), 'Enter');
    await vi.waitFor(() => expect(old.calls).toContainEqual(['personal', 'fantasy', true]));
    press(theOne(host, 'button', 'Delete'), 'Enter');
    await vi.waitFor(() => expect(old.calls).toContainEqual(['remove', 'fantasy']));
});

test('TagManager moves a tag by Alt+Arrow, and asks for more at the end of the list', async () => {
    const manager = createManager();
    const rows = Array.from({ length: 3 }, (_, at) => row(`t${at}`));
    manager.show({ rows, sort: 'manual', search: '', status: '' });
    const old = ports();
    const host = stand(() => toElement(viewOf(TagManager, { manager, old })));
    await vi.waitFor(() => expect(old.calls).toContainEqual(['read', 'after']));
    const list = theOne(host, 'listbox', 'Tags');
    press(list, 'Home');
    press(list, 'ArrowDown', { altKey: true });
    await vi.waitFor(() => expect(old.calls.filter((call) => call[0] === 'move')).toHaveLength(1));
});

test('TagManager makes a new tag and shows it in the detail; says why a list is empty or failed', async () => {
    const manager = createManager();
    manager.show({ rows: [], sort: 'manual', search: 'nothing', status: 'end' });
    const old = ports();
    const host = stand(() => toElement(viewOf(TagManager, { manager, old })));
    expect(host.textContent).toContain('No tags match the search.');
    manager.show({ rows: [], sort: 'manual', search: '', status: 'failed' });
    expect(host.textContent).toContain('The tags could not be loaded.');
    press(theOne(host, 'button', 'Try again'), 'Enter');
    expect(old.calls).toContainEqual(['read', 'reload']);

    manager.show({ rows: [row('fresh', { name: data('New Tag') })], sort: 'manual', search: '', status: 'end' });
    press(theOne(host, 'button', 'New tag'), 'Enter');
    await vi.waitFor(() => expect(host.querySelector('[data-kit=section] :is(h2, h3)')?.textContent).toBe('New Tag'));
});

test('DeleteTag searches merge targets on the server, leaving out the tag itself, and answers the chosen one', async () => {
    const searched: string[] = [];
    const answers: unknown[] = [];
    stand(() =>
        toElement(
            viewOf(DeleteTag, {
                tag: { id: 'a', name: data('Alpha'), thing: 'tag:a' },
                old: {
                    search: async (term) => {
                        searched.push(term);
                        return [
                            { id: 'a', name: data('Alpha'), thing: 'tag:a' },
                            { id: 'b', name: data('Beta'), thing: 'tag:b' },
                        ];
                    },
                },
                answer: (answer) => answers.push(answer),
            }),
        ),
    );
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!;
    expect(nameOf(dialog)).toBe('Delete tag');
    const field = theOne(dialog, 'combobox', 'Merge into');
    type(field, 'Be');
    await vi.waitFor(() => expect(searched).toContain('Be'));
    await vi.waitFor(() =>
        expect(byRole(document.body, 'option').map((option) => option.textContent)).toEqual(['Beta']),
    );
    press(field, 'Enter');
    press(theOne(dialog, 'button', 'Delete'), 'Enter');
    await vi.waitFor(() => expect(answers).toEqual([{ mergeInto: { id: 'b', name: 'Beta', thing: 'tag:b' } }]));
});

test('Maintenance asks before pruning', async () => {
    const pruned: boolean[] = [];
    stand(() =>
        toElement(viewOf(Maintenance, { view: { kind: 'prune', count: 3 }, answer: (yes) => pruned.push(yes) })),
    );
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    press(theOne(document.body, 'button', 'Remove 3 tags'), 'Enter');
    await vi.waitFor(() => expect(pruned).toEqual([true]));
});

test('AssignTags shows the assigned tags as chips, assigns a found one, makes one from what is typed, removes one', async () => {
    const list = createAssigned();
    list.show({ tags: [{ id: '1', name: data('Fantasy'), thing: 'tag:1' }], skipped: 0 });
    const chosen: string[] = [];
    const removed: string[] = [];
    const host = stand(() =>
        toElement(
            viewOf(AssignTags, {
                list,
                input: {
                    search: async () => [{ value: data('Horror'), thing: 'tag:2' }],
                    choose: async (name) => {
                        chosen.push(name);
                    },
                },
                tags: { remove: (id) => removed.push(id), expand: () => undefined },
            }),
        ),
    );
    await vi.waitFor(() =>
        expect(host.querySelector('[data-part=chip] [data-thing="tag:1"]')?.textContent).toBe('Fantasy'),
    );
    const field = theOne(host, 'combobox', 'Tags');
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(byRole(host, 'option').map((option) => option.textContent)).toEqual(['Horror']));
    press(field, 'Enter');
    await vi.waitFor(() => expect(chosen).toEqual(['Horror']));
    type(field, 'Brand new');
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(byRole(host, 'option').at(-1)?.textContent).toBe('Use “Brand new”'));
    press(field, 'End');
    press(field, 'Enter');
    await vi.waitFor(() => expect(chosen).toEqual(['Horror', 'Brand new']));
    press(theOne(host, 'button', 'Remove Fantasy'), 'Enter');
    await vi.waitFor(() => expect(removed).toEqual(['1']));
});

test('AssignTags shows whether each use is public or personal, and its chip menu switches it', async () => {
    const list = createAssigned();
    list.show({
        tags: [
            { id: '1', name: data('Fantasy'), thing: undefined, use: { public: true, switched: false } },
            { id: '2', name: data('Mine'), thing: undefined, use: { public: false, switched: true } },
        ],
        skipped: 0,
    });
    const uses: unknown[] = [];
    const host = stand(() =>
        toElement(
            viewOf(AssignTags, {
                list,
                input: { search: async () => [], choose: async () => undefined },
                tags: {
                    remove: () => undefined,
                    expand: () => undefined,
                    use: async (id, isPublic) => {
                        uses.push([id, isPublic]);
                    },
                },
            }),
        ),
    );
    const menu = await vi.waitFor(() => theOne(host, 'button', 'Fantasy: public'));
    expect(theOne(host, 'button', 'Mine: personal on this character').querySelector('[data-icon=personal]')).not.toBe(
        null,
    );
    press(menu, 'Enter');
    await vi.waitFor(() =>
        expect([...menu.closest('[data-kit=menu-button]')!.querySelectorAll('[role=menuitem]')].map(nameOf)).toEqual([
            'Make personal on this character',
        ]),
    );
    press(document.activeElement!, 'Enter');
    await vi.waitFor(() => expect(uses).toEqual([['1', false]]));
});

test('AssignTags takes the last tag off on Backspace in the empty field, and draws long lists behind "…"', async () => {
    const list = createAssigned();
    const tags = Array.from({ length: 52 }, (_, at) => ({ id: String(at), name: data(`Tag ${at}`), thing: undefined }));
    list.show({ tags, skipped: 0 });
    const removed: string[] = [];
    const host = stand(() =>
        toElement(
            viewOf(AssignTags, {
                list,
                input: { search: async () => [], choose: async () => undefined },
                tags: { remove: (id) => removed.push(id), expand: () => undefined },
            }),
        ),
    );
    await vi.waitFor(() => expect(host.querySelectorAll('[data-part=chip][data-item]')).toHaveLength(50));
    press(theOne(host, 'button', 'Show 2 more'), 'Enter');
    await vi.waitFor(() => expect(host.querySelectorAll('[data-part=chip][data-item]')).toHaveLength(52));
    press(theOne(host, 'combobox', 'Tags'), 'Backspace');
    await vi.waitFor(() => expect(removed).toEqual(['51']));
});
