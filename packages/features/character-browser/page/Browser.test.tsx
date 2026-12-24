import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createCommands } from '@st/page/commands';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { BrowserRows, BrowserPagination, FolderLocation, createBrowser } from './Browser.tsx';
import { createCharacterActions } from './Actions.tsx';
import type { OldPage, Row } from './types.ts';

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
    description: 'Notes',
    version: '',
    filename: '',
    position: 0,
    count: '',
    members: [],
    tags: [],
});
function mount() {
    const browser = createBrowser();
    const actions = createCharacterActions();
    const actionPorts = {
        mode: vi.fn(),
        all: vi.fn(),
        toggle: vi.fn(),
        activate: vi.fn(async () => {}),
        bulk: vi.fn(async () => {}),
    };
    const old: OldPage = { page: vi.fn(async () => {}), size: vi.fn(async () => {}), leaveFolder: vi.fn() };
    const host = document.createElement('div');
    document.body.append(host);
    const ui = { t: (text: string) => text, commands: createCommands() } as unknown as Ui;
    const rowActions = { state: actions, old: actionPorts, menu() {} };
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <FolderLocation browser={browser} old={old} actions={rowActions} list={host} />
                <BrowserPagination browser={browser} old={old} />
                <BrowserRows browser={browser} actions={rowActions} host={host} />
            </UiProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const show = (rows: Row[], page = 1, folder?: { name: string; thing: string }) =>
        browser.show({ rows, page, size: 10, total: 40, approximate: false, ...(folder ? { folder } : {}) });
    return { browser, old, host, show, actions, actionPorts };
}

test('updates rows from a new response without losing bulk selection', async () => {
    const s = mount();
    await s.show([row('a.png', 'First'), row('b.png', 'Second')]);
    const first = s.host.querySelector('[data-avatar="a.png"]')!;
    s.actions.show({ selecting: true, selected: ['a.png'], count: 1, approximate: false, all: false });
    await s.show([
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
    await s.show([row('a.png', 'First'), { ...row('group', 'Group'), type: 'group' }]);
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
    s.actions.show({ selecting: true, selected: ['a.png'], count: 1, approximate: false, all: false });
    s.actionPorts.activate.mockClear();
    s.host.querySelector<HTMLElement>('.group_select')!.click();
    expect(s.actionPorts.activate).not.toHaveBeenCalled();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    expect(s.actionPorts.toggle).toHaveBeenCalledWith('a.png', 0, true);
    const checkbox = first.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(checkbox.checked).toBe(true);
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(s.actionPorts.toggle).toHaveBeenLastCalledWith('a.png', 0, false);
});

test('shows a damaged character and group in their place, offering nothing', async () => {
    const s = mount();
    await s.show([
        row('a.png', 'First'),
        { ...row('b.png', 'Second'), description: '', damaged: true },
        { ...row('g', 'Group'), type: 'group', damaged: true },
        row('c.png', 'Third'),
    ]);
    const rows = [...s.host.querySelectorAll<HTMLElement>('.entity_block')];
    expect(rows.map((one) => one.querySelector('.ch_name')?.textContent)).toEqual([
        'First',
        'Second',
        'Group',
        'Third',
    ]);
    expect(rows[1]!.querySelector('.ch_description')?.textContent).toBe("This character is damaged and can't be read.");
    expect(rows[2]!.querySelector('.ch_description')?.textContent).toBe("This group is damaged and can't be read.");
    expect(rows[1]!.querySelector('img')).toBeNull();
    for (const damaged of rows.slice(1, 3)) {
        damaged.click();
        damaged.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }));
        damaged.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        damaged.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    expect(s.actionPorts.activate).not.toHaveBeenCalled();
    expect(s.actionPorts.mode).not.toHaveBeenCalled();
    s.actions.show({ selecting: true, selected: ['a.png'], count: 1, approximate: false, all: false });
    expect(rows.map((one) => one.querySelector('input[type=checkbox]') !== null)).toEqual([true, false, false, true]);
    rows[1]!.click();
    expect(s.actionPorts.toggle).not.toHaveBeenCalled();
});

test('waits for the repository response before changing the visible page', async () => {
    const s = mount();
    await s.show([row('a.png', 'First')]);
    s.host.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click();
    flush();
    expect(s.old.page).toHaveBeenCalledWith(2);
    expect(s.host.querySelector('.J-paginationjs-nav')?.textContent).toBe('1-10 .. 40');
    await s.show([row('b.png', 'Second')], 2);
    expect(s.host.querySelector('.J-paginationjs-nav')?.textContent).toBe('11-20 .. 40');
});

test('calls the opener on keyboard activation without a synthetic click', async () => {
    const s = mount();
    await s.show([row('a.png', 'First')]);
    const character = s.host.querySelector<HTMLElement>('[data-avatar="a.png"]')!;
    const activated = vi.fn();
    s.host.addEventListener('click', activated);
    character.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(s.actionPorts.activate).toHaveBeenCalledWith('character', 'a.png', false));
    expect(activated).not.toHaveBeenCalled();
});

test('keeps the last response and reports the error of a failed query', async () => {
    const s = mount();
    await s.show([row('a.png', 'First')]);
    flush(() => {
        s.browser.loading(false, 'The server is unavailable.');
    });
    expect(s.host.querySelector('[role="alert"]')?.textContent).toBe('The server is unavailable.');
    expect(s.host.querySelector('[data-avatar="a.png"]')).not.toBeNull();
});

test('keeps the page-size chooser open during a cache refresh', async () => {
    const s = mount();
    await s.show([row('a.png', 'First')]);
    const trigger = s.host.querySelector<HTMLButtonElement>('#character-page-size')!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    flush();
    await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('true'));
    flush(() => {
        s.browser.loading(true);
    });
    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
});

test('updates row chips in place and keeps their expansion', async () => {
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
    await s.show([{ ...row('a.png', 'First'), tags }]);
    const chip = s.host.querySelector('#tag-0');
    expect(s.host.querySelectorAll('.tag_name')).toHaveLength(51);
    s.host.querySelector<HTMLButtonElement>('.placeholder-expander')!.click();
    flush();
    expect(s.host.querySelectorAll('.tag_name')).toHaveLength(55);
    await s.show([{ ...row('a.png', 'First'), tags: tags.map((tag) => ({ ...tag, name: `Updated ${tag.name}` })) }]);
    expect(s.host.querySelector('#tag-0')).toBe(chip);
    expect(chip?.textContent).toBe('Updated Tag 0');
    expect(s.host.querySelector('.placeholder-expander')).toBeNull();
    await s.show([]);
    await s.show([{ ...row('a.png', 'First'), tags }]);
    expect(s.host.querySelector('#tag-0')).not.toBe(chip);
    expect(s.host.querySelector('.placeholder-expander')).not.toBeNull();
});

test('shows the chosen creator subtitle even when the card has no version', async () => {
    const s = mount();
    const card = { ...row('a.png', 'A card'), creator: 'A creator', version: '', auxiliary: 'creator' };
    await s.show([card]);
    const subtitle = s.host.querySelector('.character_version')!;
    expect(subtitle.textContent).toBe('A creator');
    expect(subtitle.classList.contains('displayNone')).toBe(false);
    await s.show([{ ...card, version: 'v2', auxiliary: 'character_version' }]);
    expect(subtitle.textContent).toBe('v2');
});

test('draws a folder with members as a group collage, and keeps the icon for an empty folder', async () => {
    const s = mount();
    const folder = (entity: string, images?: string[]): Row => ({
        ...row(entity, entity),
        id: `folder:${entity}`,
        type: 'folder',
        image: '',
        ...(images ? { groupAvatar: { images, custom: false } } : {}),
    });
    await s.show([
        folder('filled', ['/a.png', '/b.png']),
        folder('empty'),
        {
            ...row('g', 'Group'),
            id: 'group:g',
            type: 'group',
            image: '',
            groupAvatar: { images: ['/a.png', '/b.png'], custom: false },
        },
    ]);
    const avatarOf = (selector: string) => s.host.querySelector(selector)!.querySelector('.avatar')!;
    for (const selector of ['[data-folder-case="filled"]', '[data-grid="g"]']) {
        const avatar = avatarOf(selector);
        expect(avatar.className).toBe('avatar avatar_collage collage_2');
        expect([...avatar.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual(['/a.png', '/b.png']);
        expect(avatar.querySelector('.bogus_folder_icon')).toBeNull();
    }
    expect(avatarOf('[data-folder-case="empty"]').querySelector('.bogus_folder_icon.fa-folder-closed')).not.toBeNull();
    expect(avatarOf('[data-folder-case="empty"]').querySelector('img')).toBeNull();
});

test('says which folder the list shows, and goes back by the link, Backspace, or Escape with nothing selected', async () => {
    const s = mount();
    await s.show([row('a.png', 'First')]);
    const bar = s.host.querySelector('nav[aria-label="Breadcrumbs"]')!;
    const atTop = () => {
        expect(bar.textContent).toBe('All characters');
        expect(bar.querySelector('ol > li[aria-current="location"]')?.textContent).toBe('All characters');
        expect(bar.querySelector('button')).toBeNull();
    };
    atTop();
    await s.show([row('a.png', 'First')], 1, { name: 'Closed A', thing: '77' });
    expect(s.host.querySelector('nav[aria-label="Breadcrumbs"]')).toBe(bar);
    expect(bar.textContent).toBe('All characters›Closed A');
    expect(bar.querySelector('ol > li > button')?.textContent).toBe('All characters');
    expect(bar.querySelector('ol > li[aria-current="location"] [data-thing="77"]')?.textContent).toBe('Closed A');
    expect(s.host.querySelector('[data-folder-case]')).toBeNull();
    bar.querySelector<HTMLButtonElement>('button')!.click();
    expect(s.old.leaveFolder).toHaveBeenCalledTimes(1);

    const character = s.host.querySelector<HTMLElement>('[data-avatar="a.png"]')!;
    character.focus();
    const press = (key: string) =>
        character.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press('Backspace');
    expect(s.old.leaveFolder).toHaveBeenCalledTimes(2);
    press('Escape');
    expect(s.old.leaveFolder).toHaveBeenCalledTimes(3);
    s.actions.show({ selecting: true, selected: ['a.png'], count: 1, approximate: false, all: false });
    press('Escape');
    expect(s.old.leaveFolder).toHaveBeenCalledTimes(3);

    await s.show([row('a.png', 'First')]);
    atTop();
    press('Backspace');
    expect(s.old.leaveFolder).toHaveBeenCalledTimes(3);
});
