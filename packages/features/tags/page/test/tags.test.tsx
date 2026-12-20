import { flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, nameOf, press, theOne, type } from '@st/kit/testing';
import { data } from '@st/protocol/test-data';
import { AssignTags, createAssigned } from '../Assign.tsx';
import { DeleteTag } from '../Delete.tsx';
import { ImportTags } from '../Import.tsx';
import { Maintenance } from '../Maintenance.tsx';
import { TagManager, createManager } from '../Manager.tsx';
import type { ManagerPorts, Row } from '../types.ts';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

// A dialog has opened by the next frame.
const opened = () => new Promise((done) => requestAnimationFrame(done));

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
    await opened();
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

test('Maintenance asks before pruning; ImportTags answers the tags left and the remembered choice', async () => {
    const pruned: boolean[] = [];
    stand(() =>
        toElement(viewOf(Maintenance, { view: { kind: 'prune', count: 3 }, answer: (yes) => pruned.push(yes) })),
    );
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    await opened();
    press(theOne(document.body, 'button', 'Remove 3 tags'), 'Enter');
    await vi.waitFor(() => expect(pruned).toEqual([true]));
    for (const cleanup of cleanups.splice(0)) cleanup();

    const answers: unknown[] = [];
    stand(() =>
        toElement(
            viewOf(ImportTags, {
                view: {
                    name: data('Seraphina'),
                    existing: [{ id: 'x', name: data('Old'), thing: 'tag:x' }],
                    fresh: [
                        { id: 'y', name: data('New'), thing: undefined },
                        { id: 'z', name: data('Unwanted'), thing: undefined },
                    ],
                    folders: [],
                },
                answer: (answer) => answers.push(answer),
            }),
        ),
    );
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    await opened();
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!;
    expect(nameOf(dialog)).toBe('Import tags for Seraphina');
    press(theOne(dialog, 'button', 'Remove Unwanted'), 'Enter');
    // A checkbox takes Space, as it comes up.
    const remember = theOne(dialog, 'checkbox', 'Remember my choice');
    press(remember, ' ', { code: 'Space' });
    remember.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
    await vi.waitFor(() =>
        expect(theOne(dialog, 'checkbox', 'Remember my choice').getAttribute('aria-checked')).toBe('true'),
    );
    press(theOne(dialog, 'button', 'Import these'), 'Enter');
    await vi.waitFor(() => expect(answers).toEqual([{ mode: 'selected', names: ['Old', 'New'], remember: true }]));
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
