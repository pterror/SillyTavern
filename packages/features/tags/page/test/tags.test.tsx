import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, nameOf, press, reach, theOne, type } from '@st/kit/testing';
import type { ActionResult } from '@st/page/app';
import type { Client } from '@st/page/client';
import { createCommands } from '@st/page/commands';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { createFocusActions } from '@st/page/focus-actions';
import { data } from '@st/protocol/test-data';
import { FOUND_VIEW, ON_VIEW, VIEW } from '../../protocol.ts';
import type { FoundView, ManagerView, OnView, Row, Tag } from '../../protocol.ts';
import { CharacterTags, DraftTags } from '../Assign.tsx';
import { TagManager } from '../Manager.tsx';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };
const nameStyles = { styles: {}, things: {} };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const tag = (name: string, over: Partial<Tag> = {}): Tag => ({
    id: name.toLowerCase(),
    name: data(name),
    thing: `tag:${name.toLowerCase()}`,
    hidden: false,
    personal: false,
    folder: 'NONE',
    ...over,
});
const row = (name: string, over: Partial<Row> = {}): Row => ({ ...tag(name), count: 2, approximate: false, ...over });
const managed = (over: Partial<ManagerView> = {}): ManagerView => ({
    rows: [],
    own: [],
    sort: 'manual',
    search: '',
    more: 'no',
    failed: [],
    nameStyles,
    ...over,
});

// A page over views the test sets. `answer`: what an action resolves to; done, unless it says otherwise.
function stand(
    draw: () => ReturnType<typeof toElement>,
    first: Record<string, unknown>,
    answer: (type: string, payload: never) => ActionResult | undefined = () => undefined,
) {
    const views = new Map([VIEW, ON_VIEW, FOUND_VIEW].map((key) => [key, createSignal<unknown>(first[key])] as const));
    const show = (key: string, value: unknown) => {
        flush(() => views.get(key)![1](() => value));
    };
    const sent: [string, unknown][] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push([type, payload]);
            await Promise.resolve();
            return answer(type, payload as never) ?? { ok: true };
        },
        view: <T,>(key: string) => views.get(key)![0] as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const said: string[] = [];
    const commands = createCommands();
    const notices = {
        show: (notice: { text: Parameters<typeof untranslated>[0] }) => {
            said.push(untranslated(notice.text));
            return () => {};
        },
        failed: (why: Parameters<typeof untranslated>[0]) => void said.push(untranslated(why)),
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <UiProvider
                    value={{
                        client,
                        commands,
                        focusActions: createFocusActions(commands, untranslated),
                        notices,
                        t: untranslated,
                    }}
                >
                    <TabProvider
                        value={{
                            id: 'tab',
                            session: () => 's',
                            client,
                            active: () => true,
                            openPage: async () => ({ error: 'no tabs' }),
                        }}
                    >
                        {draw()}
                    </TabProvider>
                </UiProvider>
            </KitProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, show, said };
}

const manager = () => toElement(viewOf(TagManager, { openNameStyle: async () => undefined }));

test('TagManager lists tags with their looks, counts and states, and edits the chosen one in its detail', async () => {
    const { host, sent } = stand(manager, {
        [VIEW]: managed({
            own: [row('Fantasy', { folder: 'OPEN' })],
            rows: [row('Scifi', { hidden: true, approximate: true })],
        }),
    });
    const list = theOne(host, 'listbox', 'Tags');
    expect(byRole(list, 'option').map((option) => option.textContent)).toEqual([
        'FantasyKept at the topOpen folder2',
        'ScifiHidden on cards~2',
    ]);
    expect(list.querySelector('[data-thing="tag:fantasy"]')?.textContent).toBe('Fantasy');

    press(list, 'Home');
    press(list, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(host.querySelector('[data-kit=section]')).not.toBe(null));
    const name = theOne(host, 'textbox', 'Name');
    type(name, 'High fantasy');
    press(name, 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.edit', { id: 'fantasy', name: 'High fantasy' }]));
    press(theOne(host, 'switch', 'Show on character cards'), 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.edit', { id: 'fantasy', hidden: true }]));
    press(theOne(host, 'switch', 'Public by default'), 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.edit', { id: 'fantasy', personal: true }]));
});

test('TagManager searches for just what is typed, also while a search runs', async () => {
    const { host, sent } = stand(manager, { [VIEW]: managed({ rows: [row('A')] }) });
    const field = theOne(host, 'searchbox', 'Search tags');
    type(field, 'ro');
    type(field, 'rog');
    type(field, 'rogue');
    await vi.waitFor(() =>
        expect(sent.filter(([each]) => each === 'tags.search')).toEqual([
            ['tags.search', { search: 'ro' }],
            ['tags.search', { search: 'rogue' }],
        ]),
    );
});

test('TagManager moves a tag by Alt+Arrow, and reads on at the end of the list only while more follow', async () => {
    const rows = ['A', 'B', 'C'].map((name) => row(name));
    const { host, sent, show } = stand(manager, { [VIEW]: managed({ rows, more: 'yes' }) });
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.more', {}]));
    show(VIEW, managed({ rows, more: 'no' }));
    const list = theOne(host, 'listbox', 'Tags');
    press(list, 'Home');
    press(list, 'ArrowDown', { altKey: true });
    await vi.waitFor(() =>
        expect(sent.filter(([type]) => type === 'tags.move')).toEqual([
            ['tags.move', { id: 'b', anchor: 'a', side: 'before' }],
        ]),
    );
});

test('TagManager shows a new tag in the detail, and says why a list is empty or a move failed', async () => {
    const { host, show } = stand(manager, { [VIEW]: managed({ search: 'nothing' }) }, (type) =>
        type === 'tags.create' ? { ok: true, outcome: { id: 'new tag' } } : undefined,
    );
    expect(host.textContent).toContain('No tags match the search.');
    show(VIEW, managed({ own: [row('New Tag')], failed: ['It wasn’t moved.'] }));
    expect(host.textContent).toContain('It wasn’t moved.');
    press(theOne(host, 'button', 'New tag'), 'Enter');
    await vi.waitFor(() => expect(host.querySelector('[data-kit=section] :is(h2, h3)')?.textContent).toBe('New Tag'));
});

test('deleting a tag offers the others to merge it into, and a refusal stays in the dialog', async () => {
    let refuse = true;
    const { host, sent, said, show } = stand(manager, { [VIEW]: managed({ rows: [row('Alpha')] }) }, (type) => {
        if (type === 'tags.find')
            show(FOUND_VIEW, {
                search: 'Be',
                tags: [tag('Alpha'), tag('Beta')],
                exact: false,
                nameStyles,
            } satisfies FoundView);
        if (type !== 'tags.delete') return undefined;
        return refuse ? { ok: false, error: 'That tag is gone.' } : { ok: true, outcome: { into: 'Beta' } };
    });
    const list = theOne(host, 'listbox', 'Tags');
    press(list, 'Home');
    press(list, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(host.querySelector('[data-kit=section]')).not.toBe(null));
    press(theOne(host, 'button', 'Delete'), 'Enter');
    const dialog = await vi.waitFor(() => theOne(document.body, 'dialog', 'Delete tag'));
    const field = theOne(dialog, 'combobox', 'Merge into');
    type(field, 'Be');
    await vi.waitFor(() =>
        expect(byRole(document.body, 'option').map((option) => option.textContent)).toContain('Beta'),
    );
    expect(byRole(dialog, 'option').map((option) => option.textContent)).toEqual(['Beta']);
    press(field, 'Enter');
    press(theOne(dialog, 'button', 'Delete'), 'Enter');
    await vi.waitFor(() => expect(document.body.textContent).toContain('That tag is gone.'));
    refuse = false;
    press(theOne(dialog, 'button', 'Delete'), 'Enter');
    await vi.waitFor(() => expect(byRole(document.body, 'dialog', 'Delete tag')).toEqual([]));
    expect(sent.at(-1)).toEqual(['tags.delete', { id: 'alpha', mergeInto: 'beta' }]);
    expect(said).toEqual(['“Alpha” deleted and merged into “Beta”.']);
});

test('removing unused tags asks first, then removes them in batches', async () => {
    const { host, sent } = stand(manager, { [VIEW]: managed() }, (type, payload: { limit: number }) => {
        if (type === 'tags.unused') return { ok: true, outcome: 700 };
        return type === 'tags.prune' ? { ok: true, outcome: payload.limit } : undefined;
    });
    press(theOne(host, 'button', 'Remove unused tags'), 'Enter');
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    expect(sent.map(([type]) => type)).not.toContain('tags.prune');
    press(theOne(document.body, 'button', 'Remove 700 tags'), 'Enter');
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBe(null));
    expect(sent.filter(([type]) => type === 'tags.prune')).toEqual([
        ['tags.prune', { limit: 500 }],
        ['tags.prune', { limit: 200 }],
    ]);
});

const on = (tags: NonNullable<OnView>['tags'], of: string | null = '7'): OnView => ({ of, tags, nameStyles });
const usual = { public: true, switched: false };
const characterTags = () => toElement(viewOf(CharacterTags, { character: '7' }));

test('the tags of a character are chips; a found one or a typed name is added, and one can be taken off', async () => {
    const { host, sent, show } = stand(
        characterTags,
        { [ON_VIEW]: on([{ tag: tag('Fantasy'), use: usual }]) },
        (type, payload: { search: string }) => {
            if (type === 'tags.find')
                show(FOUND_VIEW, {
                    search: payload.search,
                    tags: [tag('Horror')],
                    exact: false,
                    nameStyles,
                } satisfies FoundView);
            return undefined;
        },
    );
    expect(sent[0]).toEqual(['tags.show', { of: { character: '7' } }]);
    await vi.waitFor(() =>
        expect(host.querySelector('[data-part=chip] [data-thing="tag:fantasy"]')?.textContent).toBe('Fantasy'),
    );
    const field = theOne(host, 'combobox', 'Tags');
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(byRole(host, 'option').map((option) => option.textContent)).toEqual(['Horror']));
    press(field, 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.assign', { character: '7', name: 'Horror' }]));
    type(field, 'Brand new');
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(byRole(host, 'option').at(-1)?.textContent).toBe('Use “Brand new”'));
    press(field, 'End');
    press(field, 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.assign', { character: '7', name: 'Brand new' }]));
    press(theOne(host, 'button', 'Remove Fantasy'), 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.unassign', { character: '7', id: 'fantasy' }]));
});

test('a chip shows whether the use is public or personal, and its menu switches it', async () => {
    const { host, sent } = stand(characterTags, {
        [ON_VIEW]: on([
            { tag: tag('Fantasy'), use: usual },
            { tag: tag('Mine'), use: { public: false, switched: true } },
        ]),
    });
    const menu = await vi.waitFor(() => theOne(host, 'button', 'Fantasy: public'));
    theOne(host, 'button', 'Mine: personal on this character');
    await reach(menu);
    press(menu, 'Enter');
    await vi.waitFor(() =>
        expect([...menu.closest('[data-kit=menu-button]')!.querySelectorAll('[role=menuitem]')].map(nameOf)).toEqual([
            'Make personal on this character',
        ]),
    );
    press(document.activeElement!, 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['tags.use', { character: '7', id: 'fantasy', public: false }]));
});

test('a draft keeps its tags and what it uses otherwise than usual', async () => {
    const [ids, setIds] = createSignal<string[]>(['fantasy']);
    const [uses, setUses] = createSignal<Record<string, boolean>>({});
    const { host } = stand(
        () =>
            toElement(
                viewOf(DraftTags, {
                    get ids() {
                        return ids();
                    },
                    get uses() {
                        return uses();
                    },
                    set: (next) => void setIds(next),
                    setUses: (next) => void setUses(next),
                }),
            ),
        { [ON_VIEW]: on([{ tag: tag('Fantasy'), use: usual }], null) },
        (type) => (type === 'tags.named' ? { ok: true, outcome: { id: 'new' } } : undefined),
    );
    const switchUse = async (from: string) => {
        const menu = await vi.waitFor(() => theOne(host, 'button', from));
        await reach(menu);
        press(menu, 'Enter');
        await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'));
        press(document.activeElement!, 'Enter');
    };
    await switchUse('Fantasy: public');
    await vi.waitFor(() => expect(uses()).toEqual({ fantasy: false }));
    await switchUse('Fantasy: personal on this character');
    await vi.waitFor(() => expect(uses()).toEqual({}));
    const field = theOne(host, 'combobox', 'Tags');
    type(field, 'New');
    await vi.waitFor(() => expect(byRole(host, 'option').at(-1)?.textContent).toBe('Use “New”'));
    press(field, 'End');
    press(field, 'Enter');
    await vi.waitFor(() => expect(ids()).toEqual(['fantasy', 'new']));
    press(theOne(host, 'button', 'Remove Fantasy'), 'Enter');
    await vi.waitFor(() => expect(ids()).toEqual(['new']));
});
