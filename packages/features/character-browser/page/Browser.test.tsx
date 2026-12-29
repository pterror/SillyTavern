import { render } from '@solidjs/web';
import { createSignal, createStore, flush, reconcile } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createCommands } from '@st/page/commands';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { BrowserPagination, BrowserRows, FolderLocation } from './Browser.tsx';
import { createCharacterActions } from './Actions.tsx';
import type { ActionView } from './Actions.tsx';
import type { BrowserView, Row } from './types.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const row = (id: string, name: string): Row => ({
    id: `character:${id}`,
    entity: id,
    type: 'character',
    name,
    thing: '123',
    image: '/avatar.png',
    favorite: false,
    damaged: false,
    description: 'Notes',
    auxiliary: '',
    file: '',
    position: 0,
    count: '',
    open: false,
    collage: [],
    tags: [],
});
function mount() {
    const [state, setState] = createStore<{ view: BrowserView }>({
        view: { rows: [], page: 1, size: 25, total: 0, approximate: false, folder: null },
    });
    const [busy, setBusy] = createSignal(false);
    const browser = { view: () => state.view, busy };
    const [selection, setSelection] = createSignal<ActionView>({
        selecting: false,
        selected: [],
        count: 0,
        approximate: false,
        all: false,
    });
    const actions = createCharacterActions(selection);
    const actionPorts = {
        mode: vi.fn(),
        all: vi.fn(),
        toggle: vi.fn(),
        activate: vi.fn(async () => {}),
        bulk: vi.fn(async () => {}),
    };
    const pages = { page: vi.fn(), size: vi.fn(), leaveFolder: vi.fn() };
    const host = document.createElement('div');
    document.body.append(host);
    const ui = { t: (text: string) => text, commands: createCommands() } as unknown as Ui;
    const menu = vi.fn();
    const rowActions = { state: actions, ports: actionPorts, menu };
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <FolderLocation browser={browser} ports={pages} actions={rowActions} list={() => host} />
                <BrowserPagination browser={browser} ports={pages} idPrefix="list" />
                <BrowserRows rows={browser.view().rows} busy={browser.busy()} actions={rowActions} />
            </UiProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const show = (rows: Row[], page = 1, folder: BrowserView['folder'] = null) => {
        flush(() => {
            setState(reconcile({ view: { rows, page, size: 10, total: 40, approximate: false, folder } }, 'id'));
        });
    };
    const select = (selected: string[]) => {
        flush(() => {
            setSelection({ selecting: true, selected, count: selected.length, approximate: false, all: false });
        });
    };
    return { host, show, select, setBusy, actions, actionPorts, pages, menu };
}

test('a right click opens the menu of the row, or of what is selected, and selects nothing', () => {
    const s = mount();
    s.show([row('a.png', 'First'), row('b.png', 'Second'), row('c.png', 'Third')]);
    const rightClick = (id: string) => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        s.host.querySelector(`[data-avatar="${id}"]`)!.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        flush();
        return s.menu.mock.lastCall!.slice(1) as [{ closed(): void }?];
    };
    // Those drawn as the row of the menu that is open.
    const marked = () => [...s.host.querySelectorAll('.menu_open')].map((one) => one.getAttribute('data-avatar'));
    const [first] = rightClick('a.png');
    expect(first).toEqual({ character: 'a.png', alone: true, closed: expect.any(Function) });
    expect(marked()).toEqual(['a.png']);
    flush(() => first!.closed());
    expect(marked()).toEqual([]);
    s.select(['a.png']);
    expect(rightClick('a.png')).toEqual([{ character: 'a.png', alone: false, closed: expect.any(Function) }]);
    const [other] = rightClick('b.png');
    expect(other).toEqual({ character: 'b.png', alone: true, closed: expect.any(Function) });
    expect(marked()).toEqual(['a.png', 'b.png']);
    s.select(['a.png', 'c.png']);
    expect(rightClick('c.png')).toEqual([]);
    expect(marked()).toEqual(['a.png', 'b.png']);
    expect(s.menu).toHaveBeenCalledTimes(4);
    expect(s.actionPorts.mode).not.toHaveBeenCalled();
    expect(s.actionPorts.toggle).not.toHaveBeenCalled();
});

test('updates rows from a new response without losing bulk selection', () => {
    const s = mount();
    s.show([row('a.png', 'First'), row('b.png', 'Second')]);
    const first = s.host.querySelector('[data-avatar="a.png"]')!;
    s.select(['a.png']);
    s.show([
        { ...row('b.png', 'Second'), position: 0 },
        { ...row('a.png', 'Renamed'), favorite: true, position: 1 },
    ]);
    expect(s.host.querySelector('[data-avatar="a.png"]')).toBe(first);
    expect(first.classList.contains('character_selected')).toBe(true);
    expect(first.classList.contains('is_fav')).toBe(true);
    expect(first.querySelector('.ch_name')?.textContent).toBe('Renamed');
    expect(first.getAttribute('data-list-position')).toBe('1');
});

test('sends intents for row activation and keyboard selection', async () => {
    const s = mount();
    s.show([row('a.png', 'First'), { ...row('folder', 'Folder'), type: 'folder' }]);
    const first = s.host.querySelector<HTMLElement>('[data-avatar="a.png"]')!;
    first.click();
    await vi.waitFor(() => expect(s.actionPorts.activate).toHaveBeenCalledWith('character', 'a.png', false));
    // Ctrl-click and middle-click open a permanent tab.
    await vi.waitFor(() => expect(s.actions.busy()).toBe(false));
    first.dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }));
    await vi.waitFor(() => expect(s.actionPorts.activate).toHaveBeenLastCalledWith('character', 'a.png', true));
    await vi.waitFor(() => expect(s.actions.busy()).toBe(false));
    first.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }));
    await vi.waitFor(() => expect(s.actionPorts.activate).toHaveBeenCalledTimes(3));
    expect(s.actionPorts.activate).toHaveBeenLastCalledWith('character', 'a.png', true);
    s.select(['a.png']);
    s.actionPorts.activate.mockClear();
    s.host.querySelector<HTMLElement>('.bogus_folder_select')!.click();
    expect(s.actionPorts.activate).not.toHaveBeenCalled();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    expect(s.actionPorts.toggle).toHaveBeenCalledWith('a.png', 0, true);
    const checkbox = first.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(checkbox.checked).toBe(true);
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(s.actionPorts.toggle).toHaveBeenLastCalledWith('a.png', 0, false);
});

test('shows a damaged character in its place, offering nothing', () => {
    const s = mount();
    s.show([
        row('a.png', 'First'),
        { ...row('b.png', 'Second'), description: '', damaged: true },
        row('c.png', 'Third'),
    ]);
    const rows = [...s.host.querySelectorAll<HTMLElement>('.entity_block')];
    expect(rows.map((one) => one.querySelector('.ch_name')?.textContent)).toEqual(['First', 'Second', 'Third']);
    expect(rows[1]!.querySelector('.ch_description')?.textContent).toBe("This character is damaged and can't be read.");
    expect(rows[1]!.querySelector('img')).toBeNull();
    for (const damaged of rows.slice(1, 2)) {
        damaged.click();
        damaged.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }));
        damaged.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        damaged.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    expect(s.actionPorts.activate).not.toHaveBeenCalled();
    expect(s.actionPorts.mode).not.toHaveBeenCalled();
    s.select(['a.png']);
    expect(rows.map((one) => one.querySelector('input[type=checkbox]') !== null)).toEqual([true, false, true]);
    rows[1]!.click();
    expect(s.actionPorts.toggle).not.toHaveBeenCalled();
});

test('waits for the answer before changing the visible page', () => {
    const s = mount();
    s.show([row('a.png', 'First')]);
    s.host.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click();
    flush();
    expect(s.pages.page).toHaveBeenCalledWith(2);
    expect(s.host.querySelector('.J-paginationjs-nav')?.textContent).toBe('1-10 .. 40');
    s.show([row('b.png', 'Second')], 2);
    expect(s.host.querySelector('.J-paginationjs-nav')?.textContent).toBe('11-20 .. 40');
});

test('calls the opener on keyboard activation without a synthetic click', async () => {
    const s = mount();
    s.show([row('a.png', 'First')]);
    const character = s.host.querySelector<HTMLElement>('[data-avatar="a.png"]')!;
    const activated = vi.fn();
    s.host.addEventListener('click', activated);
    character.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(s.actionPorts.activate).toHaveBeenCalledWith('character', 'a.png', false));
    expect(activated).not.toHaveBeenCalled();
});

test('keeps the page-size chooser open during a cache refresh', async () => {
    const s = mount();
    s.show([row('a.png', 'First')]);
    const trigger = s.host.querySelector<HTMLButtonElement>('#list-character-page-size')!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    flush();
    await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('true'));
    flush(() => {
        s.setBusy(true);
    });
    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
});

test('updates row chips in place and keeps their expansion', () => {
    const s = mount();
    const tags = Array.from({ length: 55 }, (_, index) => ({
        id: `tag-${index}`,
        name: `Tag ${index}`,
        thing: undefined,
        className: '',
        title: '',
        icon: '',
        removable: false,
        inactive: false,
        actionable: false,
    }));
    s.show([{ ...row('a.png', 'First'), tags }]);
    const chip = s.host.querySelector('#tag-0');
    expect(s.host.querySelectorAll('.tag_name')).toHaveLength(51);
    s.host.querySelector<HTMLButtonElement>('.placeholder-expander')!.click();
    flush();
    expect(s.host.querySelectorAll('.tag_name')).toHaveLength(55);
    s.show([{ ...row('a.png', 'First'), tags: tags.map((tag) => ({ ...tag, name: `Updated ${tag.name}` })) }]);
    expect(s.host.querySelector('#tag-0')).toBe(chip);
    expect(chip?.textContent).toBe('Updated Tag 0');
    expect(s.host.querySelector('.placeholder-expander')).toBeNull();
    s.show([]);
    s.show([{ ...row('a.png', 'First'), tags }]);
    expect(s.host.querySelector('#tag-0')).not.toBe(chip);
    expect(s.host.querySelector('.placeholder-expander')).not.toBeNull();
});

test('shows the creator or version beside the name, if there is one', () => {
    const s = mount();
    const card = { ...row('a.png', 'A card'), auxiliary: 'A creator' };
    s.show([card]);
    const subtitle = s.host.querySelector('.character_version')!;
    expect(subtitle.textContent).toBe('A creator');
    expect(subtitle.classList.contains('displayNone')).toBe(false);
    s.show([{ ...card, auxiliary: '' }]);
    expect(subtitle.classList.contains('displayNone')).toBe(true);
});

test('draws a folder as a collage of its characters, and an empty one as an icon', () => {
    const s = mount();
    const folder = (entity: string, images?: string[]): Row => ({
        ...row(entity, entity),
        id: `folder:${entity}`,
        type: 'folder',
        image: '',
        ...(images ? { collage: images } : {}),
    });
    s.show([folder('filled', ['/a.png', '/b.png']), folder('empty')]);
    const avatarOf = (selector: string) => s.host.querySelector(selector)!.querySelector('.avatar')!;
    const avatar = avatarOf('[data-folder-case="filled"]');
    expect(avatar.className).toBe('avatar avatar_collage collage_2');
    expect([...avatar.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual(['/a.png', '/b.png']);
    expect(avatar.querySelector('.bogus_folder_icon')).toBeNull();
    expect(avatarOf('[data-folder-case="empty"]').querySelector('.bogus_folder_icon.fa-folder-closed')).not.toBeNull();
    expect(avatarOf('[data-folder-case="empty"]').querySelector('img')).toBeNull();
});

test('says which folder the list shows, and goes back by the link, Backspace, or Escape with nothing selected', () => {
    const s = mount();
    s.show([row('a.png', 'First')]);
    const bar = s.host.querySelector('nav[aria-label="Breadcrumbs"]')!;
    const atTop = () => {
        expect(bar.textContent).toBe('All characters');
        expect(bar.querySelector('ol > li[aria-current="location"]')?.textContent).toBe('All characters');
        expect(bar.querySelector('button')).toBeNull();
    };
    atTop();
    s.show([row('a.png', 'First')], 1, { name: 'Closed A', thing: '77' });
    expect(s.host.querySelector('nav[aria-label="Breadcrumbs"]')).toBe(bar);
    expect(bar.textContent).toBe('All characters›Closed A');
    expect(bar.querySelector('ol > li > button')?.textContent).toBe('All characters');
    expect(bar.querySelector('ol > li[aria-current="location"] [data-thing="77"]')?.textContent).toBe('Closed A');
    expect(s.host.querySelector('[data-folder-case]')).toBeNull();
    bar.querySelector<HTMLButtonElement>('button')!.click();
    expect(s.pages.leaveFolder).toHaveBeenCalledTimes(1);

    const character = s.host.querySelector<HTMLElement>('[data-avatar="a.png"]')!;
    character.focus();
    const press = (key: string) =>
        character.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press('Backspace');
    expect(s.pages.leaveFolder).toHaveBeenCalledTimes(2);
    press('Escape');
    expect(s.pages.leaveFolder).toHaveBeenCalledTimes(3);
    s.select(['a.png']);
    press('Escape');
    expect(s.pages.leaveFolder).toHaveBeenCalledTimes(3);

    s.show([row('a.png', 'First')]);
    atTop();
    press('Backspace');
    expect(s.pages.leaveFolder).toHaveBeenCalledTimes(3);
});
