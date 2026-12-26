import { render } from '@solidjs/web';
import { createRoot, createSignal, createStore, flush, reconcile } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createCommands } from '@st/page/commands';
import { createFocusActions } from '@st/page/focus-actions';
import { createWindow } from '@st/page/client';
import { UiProvider, untranslated } from '@st/page/context';
import { createNotices } from '@st/page/notices';
import type { ControlPorts, FilterView, SavedState, SearchView, Tag, TagBarView } from './controls.ts';
import { Search } from './Search.tsx';
import { SavedViews } from './SavedViews.tsx';
import { TagFilters } from './TagFilters.tsx';
import { FolderBreadcrumbs } from './FolderBreadcrumbs.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
const view: FilterView = {
    text: '',
    conditions: [],
    tags: { include: [], exclude: [], mode: 'and' },
    fav: undefined,
    sort: { field: 'name', order: 'asc' },
    folderCase: 'none',
};
const saved: SavedState = {
    current: null,
    name: 'All characters',
    dirty: false,
    pending: false,
    open: false,
    filter: '',
    views: [{ id: 'one', name: 'One' }],
    folders: [],
    more: false,
    moreFolders: false,
};

function createControls() {
    const [search, setSearch] = createSignal<SearchView | null>(null);
    const [state, setState] = createStore<{ tags: TagBarView; saved: SavedState }>({
        tags: { tags: [], folders: [], visible: false, more: false },
        saved,
    });
    return {
        search,
        tags: () => state.tags,
        saved: () => state.saved,
        showSearch: (view: SearchView) => {
            flush(() => void setSearch(view));
        },
        showTags: (tags: TagBarView) => {
            flush(() => {
                setState((now) => {
                    reconcile(tags, 'id')(now.tags);
                });
            });
        },
        showSaved: (view: SavedState) => {
            flush(() => {
                setState((now) => {
                    reconcile(view, 'id')(now.saved);
                });
            });
        },
    };
}

function mount() {
    const mounted = createRoot((dispose) => {
        const controls = createControls();
        const changed = vi.fn();
        const ports: ControlPorts = {
            change: changed,
            searchTags: async () => [],
            tagNames: async () => [],
            sort() {},
            reroll() {},
            tagAction() {},
            moreTags() {},
            removeFolder: vi.fn(),
            clearFolders: vi.fn(),
            saved: {
                open: async () => {
                    controls.showSaved({ ...saved, open: true });
                },
                close: () => {
                    controls.showSaved(saved);
                },
                choose() {},
                search: async () => {},
                more: async () => {},
                save: async () => {},
                discard() {},
                keep() {},
                rename: async () => {},
                remove: async () => {},
                move: async () => {},
            },
        };
        const t = untranslated;
        const commands = createCommands();
        const ui = {
            t,
            commands,
            focusActions: createFocusActions(commands, t),
            notices: createNotices().notices,
            client: createWindow({ act: async () => ({ ok: true, at: null }), home: () => 'session' }).home,
        };
        const host = document.createElement('div');
        document.body.append(host);
        const unmount = render(
            () => (
                <UiProvider value={ui}>
                    <Search controls={controls} ports={ports} idPrefix="list" />
                    <SavedViews controls={controls} ports={ports} idPrefix="list" />
                    <TagFilters controls={controls} ports={ports} idPrefix="list" />
                    <FolderBreadcrumbs controls={controls} ports={ports} />
                </UiProvider>
            ),
            host,
        );
        cleanups.push(() => {
            unmount();
            dispose();
            host.remove();
        });
        return { controls, ports, host, changed };
    });
    mounted.controls.showSearch({ view, sort: 'name:asc', searchSort: false, random: false });
    mounted.controls.showSaved(saved);
    return mounted;
}
const click = (element: Element | null) => {
    (element as HTMLElement).click();
    flush();
};
const input = (element: HTMLInputElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    flush();
};

test('sends typed search through the query intent', () => {
    const s = mount();
    input(s.host.querySelector<HTMLInputElement>('#list-character_search_bar')!, 'castle');
    expect(s.changed).toHaveBeenCalledWith({ ...view, text: 'castle' }, true);
    expect(view.text).toBe('');
});

test('ignores late tag search responses', async () => {
    const s = mount();
    const pending: ((tags: Tag[]) => void)[] = [];
    s.ports.searchTags = () =>
        new Promise((resolve) => {
            pending.push(resolve);
        });
    click(s.host.querySelector('.view_pill_add'));
    click(document.querySelector('[data-field="@tag"]'));
    const search = document.querySelector<HTMLInputElement>('.view_pill_popover input')!;
    input(search, 'new');
    pending[1]!([{ id: 'new', name: 'New' }]);
    await vi.waitFor(() => expect(document.querySelector('[data-tag-id="new"]')).not.toBeNull());
    pending[0]!([{ id: 'old', name: 'Old' }]);
    await Promise.resolve();
    flush();
    expect(document.querySelector('[data-tag-id="new"]')).not.toBeNull();
    expect(document.querySelector('[data-tag-id="old"]')).toBeNull();
});

test('keeps the rename draft across a saved-view refresh', async () => {
    const s = mount();
    click(s.host.querySelector('#list-character_view_picker'));
    click(document.querySelector('[data-action="rename"]'));
    const editor = document.querySelector<HTMLInputElement>('.view_picker_rename')!;
    input(editor, 'Half typed');
    s.controls.showSaved({
        ...saved,
        open: true,
        views: [
            { id: 'one', name: 'Renamed elsewhere' },
            { id: 'two', name: 'Two' },
        ],
    });
    expect(document.querySelector('.view_picker_rename')).toBe(editor);
    expect(editor.value).toBe('Half typed');
    expect(document.activeElement).toBe(editor);
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    flush();
    await vi.waitFor(() => expect(document.querySelector('.view_picker_rename')).toBeNull());
    expect(document.querySelector('.view_picker_popover')).not.toBeNull();
});

test('keeps the focused tag-filter chip when its state changes', () => {
    const s = mount();
    const tag = { id: 'used', name: 'Used', icon: '', className: '', title: '', state: 'UNDEFINED', action: false };
    s.controls.showTags({ tags: [tag], folders: [], visible: true, more: false });
    const chip = s.host.querySelector<HTMLElement>('#list-used')!;
    chip.focus();
    s.controls.showTags({
        tags: [{ ...tag, state: 'SELECTED' }],
        folders: [],
        visible: true,
        more: false,
    });
    expect(s.host.querySelector('#list-used')).toBe(chip);
    expect(document.activeElement).toBe(chip);
    expect(chip.classList.contains('selected')).toBe(true);
});

test('keeps folder filter removal buttons focused across updates, and clears them all', () => {
    const s = mount();
    const folder = (id: string) => ({
        id,
        name: id,
        thing: '123',
        className: '',
        title: '',
        icon: '',
        removable: true,
        inactive: false,
        actionable: false,
    });
    const show = (folders: ReturnType<typeof folder>[]) => {
        s.controls.showTags({ tags: [], folders, visible: false, more: false });
    };
    show([folder('first'), folder('second')]);
    // Not a landmark of its own: the line it shares with the breadcrumbs has those as its one landmark.
    expect(s.host.querySelector('nav[aria-label="Folder filters"]')).toBeNull();
    const group = s.host.querySelector('[role="group"][aria-label="Folder filters"]')!;
    const chip = group.querySelector('#second')!;
    const remove = chip.querySelector<HTMLButtonElement>('button')!;
    remove.focus();
    show([folder('first'), { ...folder('second'), name: 'Renamed', thing: '456' }]);
    expect(group.querySelector('#second')).toBe(chip);
    expect(document.activeElement).toBe(remove);
    expect(chip.classList.contains('name-style-456')).toBe(true);
    expect(remove.getAttribute('aria-label')).toBe('Remove Renamed');
    remove.click();
    expect(s.ports.removeFolder).toHaveBeenCalledExactlyOnceWith('second');
    expect(group.querySelectorAll('.tag')).toHaveLength(2);
    show([folder('first')]);
    expect(group.querySelector('#second')).toBeNull();
    [...group.querySelectorAll('button')].find((button) => button.textContent === 'Clear')!.click();
    expect(s.ports.clearFolders).toHaveBeenCalledOnce();
    show([]);
    expect(s.host.querySelector('[aria-label="Folder filters"]')).toBeNull();
});
