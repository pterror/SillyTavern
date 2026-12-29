import { createEffect, createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { voice } from '@st/protocol/voice';
import { data } from '@st/protocol/test-data';
import { slotOf, toElement } from '../src/host.ts';
import type { UserTextEditing } from '../src/host.ts';
import {
    Avatar,
    Button,
    Deck,
    Edit,
    Section,
    Show,
    Stack,
    Tabs,
    Toolbar,
    ToggleButton,
    UndoScope,
    UserTextEditor,
    reference,
    undoScopes,
} from '../src/index.ts';
import type { DocumentEdits, TextDocument } from '../src/index.ts';
import { deferred, mount, nameOf, press, tipOf, view } from './mount.tsx';
import { descriptionOf } from '../src/testing.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function mounted(...args: Parameters<typeof mount>) {
    const m = mount(...args);
    cleanups.push(m.dispose);
    return m;
}

// A document over `stored`, which tells its watchers when the test stores a text.
function documentOf(first: string) {
    let stored = { text: first, includes: undefined as string | undefined };
    const listeners = new Set<() => void>();
    const attached: (DocumentEdits | null)[] = [];
    const [failure, setFailure] = createSignal<ReturnType<typeof text> | null>(null);
    const document: TextDocument = {
        read: () => stored,
        watch: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        attach: (editor) => attached.push(editor),
        detach: () => attached.push(null),
        edited: vi.fn(),
        undo: vi.fn(),
        redo: vi.fn(),
        failure,
    };
    const store = (next: typeof stored) => {
        stored = next;
        for (const listener of listeners) listener();
    };
    return { document, attached, store, setFailure };
}

test('ToggleButton shows its state pressed, and asks for the other on a press', async () => {
    const [on, setOn] = createSignal(false);
    const saving = deferred();
    const m = mounted(() =>
        toElement(
            view(ToggleButton, {
                label: text`Favorite`,
                icon: 'favorite',
                iconOnly: true,
                get value() {
                    return on();
                },
                onChange: (next) => saving.promise.then(() => setOn(next)),
            }),
        ),
    );
    const button = m.host.querySelector('button')!;
    expect(nameOf(button)).toBe('Favorite');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    press(button, 'Enter');
    await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    saving.resolve();
    await vi.waitFor(() => expect(m.host.querySelector('[data-pressed]')).not.toBeNull());
});

test('Tabs show the selected view, and keep a view drawn once shown', async () => {
    const [selected, setSelected] = createSignal('a');
    const drawn: string[] = [];
    const m = mounted(() =>
        toElement(
            view(Tabs, {
                label: text`Fields`,
                tabs: [
                    { id: 'a', label: text`Description` },
                    { id: 'b', label: text`Scenario` },
                ],
                get selected() {
                    return selected();
                },
                onSelect: setSelected,
                panel: (id) => {
                    drawn.push(id);
                    return id === 'a' ? text`About` : text`Where`;
                },
            }),
        ),
    );
    const tabs = [...m.host.querySelectorAll('[role=tab]')];
    expect(tabs.map(nameOf)).toEqual(['Description', 'Scenario']);
    expect(m.host.querySelector('[role=tablist]')?.getAttribute('aria-label')).toBe('Fields');
    press(tabs[0]!, 'ArrowRight');
    await vi.waitFor(() => expect(selected()).toBe('b'));
    await vi.waitFor(() => expect(tabs[1]!.getAttribute('aria-selected')).toBe('true'));
    setSelected('a');
    setSelected('b');
    await vi.waitFor(() => expect(m.host.querySelectorAll('[data-kit=deck-view]')).toHaveLength(2));
    expect(drawn).toEqual(['a', 'b']);
    const shown = [...m.host.querySelectorAll<HTMLElement>('[data-kit=deck-view]')].filter(
        (each) => each.hidden === false,
    );
    expect(shown.map((each) => each.textContent)).toEqual(['Where']);
});

test('Deck draws a view once, though what it read while drawing changes', () => {
    const [word, setWord] = createSignal('About');
    const drawn: string[] = [];
    mounted(() =>
        toElement(
            view(Deck, {
                shown: 'a',
                views: ['a'],
                view: (id) => {
                    drawn.push(`${id} ${word()}`);
                    return word() === 'About' ? text`About` : text`Where`;
                },
            }),
        ),
    );
    setWord('Where');
    flush();
    expect(drawn).toEqual(['a About']);
});

test('UserTextEditor gives the root’s editor its document, worded label and voice, and shows its failure', async () => {
    const { document, attached, setFailure } = documentOf('Hello');
    const editing: UserTextEditing[] = [];
    const edits: DocumentEdits = {
        unincluded: () => ({ text: '', changes: [] }),
        shown: () => '',
        latest: () => undefined,
    };
    const stop = vi.fn();
    const spoken = voice({ reads: 'notes' });
    const m = mounted(
        () =>
            toElement(
                view(UserTextEditor, {
                    label: text`Description`,
                    placeholder: text`Describe them.`,
                    document,
                    voice: spoken,
                }),
            ),
        {},
        {
            userTextEditor: (host, given) => {
                editing.push(given);
                host.append(
                    Object.assign(window.document.createElement('textarea'), { value: given.document.read().text }),
                );
                return { ...edits, stop };
            },
        },
    );
    expect(editing).toEqual([
        { document, voice: spoken, label: 'Description', placeholder: 'Describe them.', find: false },
    ]);
    expect(attached).toHaveLength(1);
    setFailure(text`Not saved.`);
    await vi.waitFor(() => expect(m.host.querySelector('[role=alert]')?.textContent).toBe('Not saved.'));
    m.dispose();
    expect(attached.at(-1)).toBeNull();
    expect(stop).toHaveBeenCalled();
});

test('without the root’s editor, UserTextEditor is a text area whose edit replaces the text it was based on', () => {
    const { document, attached, store } = documentOf('Hello');
    const m = mounted(() => toElement(view(UserTextEditor, { label: text`Description`, document })));
    const area = m.host.querySelector('textarea')!;
    expect(nameOf(area)).toBe('Description');
    expect(area.value).toBe('Hello');
    const editor = attached[0]!;
    area.value = 'Hello there';
    area.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(document.edited).toHaveBeenCalledOnce();
    expect(editor.unincluded()).toEqual({
        text: 'Hello',
        changes: [{ from: 0, to: 5, insert: 'Hello there', deleted: 'Hello' }],
    });
    store({ text: 'Hello there', includes: editor.latest() });
    expect(editor.unincluded().changes).toEqual([]);
    store({ text: 'Changed elsewhere', includes: 'other' });
    flush();
    expect(area.value).toBe('Changed elsewhere');
});

test('a UserTextEditor given `at` is focused with its caret there', async () => {
    const { document } = documentOf('Hello there');
    const given: (number | undefined)[] = [];
    const m = mounted(() => toElement(view(UserTextEditor, { label: text`Greeting`, document, at: 6 })));
    const area = m.host.querySelector('textarea')!;
    await vi.waitFor(() => expect(window.document.activeElement).toBe(area));
    expect([area.selectionStart, area.selectionEnd]).toEqual([6, 6]);
    mounted(
        () => toElement(view(UserTextEditor, { label: text`Greeting`, document: documentOf('Hi').document, at: 2 })),
        {},
        {
            userTextEditor: (_host, editing) => {
                given.push(editing.at);
                return {
                    unincluded: () => ({ text: '', changes: [] }),
                    shown: () => '',
                    latest: () => undefined,
                    stop: () => undefined,
                };
            },
        },
    );
    expect(given).toEqual([2]);
});

test('Avatar is an image named by its label, drawing its picture, or its still frame while animation is off', () => {
    const [animated, setAnimated] = createSignal(true);
    const of = { images: [{ url: '/thumb/rogue.webp', still: '/thumb/rogue-still.webp' }], collage: false };
    const m = mounted(() =>
        toElement(
            view(Avatar, {
                label: text`Image`,
                of,
                get animated() {
                    return animated();
                },
            }),
        ),
    );
    const avatar = m.host.querySelector('[role=img]')!;
    expect(nameOf(avatar)).toBe('Image');
    expect(avatar.hasAttribute('data-collage')).toBe(false);
    const sources = () => [...avatar.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(sources()).toEqual(['/thumb/rogue.webp']);
    setAnimated(false);
    flush();
    expect(sources()).toEqual(['/thumb/rogue-still.webp']);
});

test('a group’s Avatar shares its box among up to four members’ images; with none it draws an icon', () => {
    const image = (url: string) => ({ url, still: null });
    const [of, setOf] = createSignal({ images: ['/a', '/b', '/c', '/d', '/e'].map(image), collage: true });
    const m = mounted(() =>
        toElement(
            view(Avatar, {
                label: text`Crew`,
                get of() {
                    return of();
                },
                animated: true,
            }),
        ),
    );
    const avatar = m.host.querySelector('[data-kit=avatar]')!;
    expect(avatar.getAttribute('data-collage')).toBe('4');
    expect([...avatar.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual(['/a', '/b', '/c', '/d']);
    setOf({ images: ['/a', '/b'].map(image), collage: true });
    flush();
    expect(avatar.getAttribute('data-collage')).toBe('2');
    setOf({ images: [], collage: true });
    flush();
    expect(avatar.querySelector('img')).toBeNull();
    expect(avatar.querySelector('[data-part=icon][data-icon=no-picture]')).not.toBeNull();
    expect(nameOf(avatar)).toBe('Crew');
});

test('undoScopes reports the part of the innermost UndoScope focus is in, and null outside every one', () => {
    const scopes = undoScopes<string>();
    const [shown, setShown] = createSignal(true);
    const button = (label: ReturnType<typeof text>) => view(Button, { label, onPress: () => undefined });
    const m = mounted(() =>
        toElement(
            view(Stack, {
                get children() {
                    return [
                        button(text`Outside`),
                        view(UndoScope, {
                            of: scopes,
                            part: 'list',
                            children: [
                                button(text`Move`),
                                view(UndoScope, {
                                    of: scopes,
                                    part: 'text',
                                    get children() {
                                        return shown() && button(text`Edit`);
                                    },
                                }),
                            ],
                        }),
                    ];
                },
            }),
        ),
    );
    const named = (name: string) => [...m.host.querySelectorAll('button')].find((each) => nameOf(each) === name)!;
    const seen: (string | null)[] = [];
    createRoot(() => createEffect(scopes.focused, (part) => void seen.push(part)));
    flush();
    named('Move').focus();
    flush();
    named('Edit').focus();
    flush();
    named('Outside').focus();
    flush();
    expect(seen).toEqual([null, 'list', 'text', null]);
    named('Edit').focus();
    flush();
    expect(scopes.focused()).toBe('text');
    setShown(false);
    flush();
    expect(scopes.focused()).toBeNull();
});

test('an Edit with a row draws Done and Cancel in place of its controls while the text is edited, its end kept, inert', async () => {
    const [isOpen, setOpen] = createSignal(false);
    const done = vi.fn();
    const button = (label: ReturnType<typeof text>) => view(Button, { label, onPress: () => undefined });
    const m = mounted(() =>
        toElement(
            view(Edit, {
                of: { isOpen, begin: () => undefined, cancel: () => undefined, done, left: () => undefined },
                get row() {
                    return button(text`Edit`);
                },
                get rowMore() {
                    return button(text`Copy`);
                },
                get rowEnd() {
                    return button(text`Next`);
                },
            }),
        ),
    );
    const end = m.host.querySelector('[data-kit=edit] > [data-part=row] > [data-part=end]')!;
    const pressable = () => [...m.host.querySelectorAll('button')].filter((each) => !end.contains(each)).map(nameOf);
    expect(pressable()).toEqual(['Edit']);
    expect([end.hasAttribute('inert'), nameOf(end.querySelector('button')!)]).toEqual([false, 'Next']);
    setOpen(true);
    flush();
    expect(pressable()).toEqual(['Done', 'Cancel', 'Copy']);
    expect([end.hasAttribute('inert'), nameOf(end.querySelector('button')!)]).toEqual([true, 'Next']);
    // Once the buttons have dropped what the edit before left them with, which they do as an Edit is drawn too.
    await Promise.resolve();
    flush();
    press(
        [...m.host.querySelectorAll('button')].find((each) => nameOf(each) === 'Done')!,
        'Enter',
    );
    expect(done).toHaveBeenCalledWith({ byKey: false });
    setOpen(false);
    flush();
    expect(pressable()).toEqual(['Edit']);
});

test('an Edit whose row end stays keeps it in use while the text is edited', () => {
    const m = mounted(() =>
        toElement(
            view(Edit, {
                of: {
                    isOpen: () => true,
                    begin: () => undefined,
                    cancel: () => undefined,
                    done: () => undefined,
                    left: () => undefined,
                },
                row: null,
                rowEndStays: true,
                get rowEnd() {
                    return view(Button, { label: text`Before`, onPress: () => undefined });
                },
            }),
        ),
    );
    const edit = m.host.querySelector('[data-kit=edit]')!;
    const end = edit.querySelector(':scope > [data-part=row] > [data-part=end]')!;
    expect([edit.hasAttribute('data-end-stays'), end.hasAttribute('inert')]).toEqual([true, false]);
    expect([...m.host.querySelectorAll('button')].map(nameOf)).toEqual(['Done', 'Cancel', 'Before']);
});

test('Toolbar is one tab stop of named tools: a press runs an action, or asks a toggle for its other state', async () => {
    const [bold, setBold] = createSignal(false);
    const saving = deferred();
    const pressed = vi.fn();
    const m = mounted(() =>
        toElement(
            view(Toolbar, {
                label: text`Format`,
                get items() {
                    return [
                        {
                            id: 'bold',
                            label: text`Bold`,
                            sample: text`B`,
                            pressed: bold(),
                            onChange: (next: boolean) => saving.promise.then(() => setBold(next)),
                        },
                        { id: 'clear', label: text`Clear`, icon: 'clear' as const, iconOnly: true, onPress: pressed },
                    ];
                },
            }),
        ),
    );
    expect(nameOf(m.host.querySelector('[role=toolbar]')!)).toBe('Format');
    const tools = [...m.host.querySelectorAll('[role=toolbar] button')] as HTMLElement[];
    expect(tools.map((tool) => nameOf(tool))).toEqual(['Bold', 'Clear']);
    expect(tools.map((tool) => tool.tabIndex)).toEqual([0, -1]);
    expect(tools[0]!.getAttribute('aria-pressed')).toBe('false');
    press(tools[0]!, 'Enter');
    await vi.waitFor(() => expect(tools[0]!.getAttribute('aria-pressed')).toBe('true'));
    saving.resolve();
    await vi.waitFor(() => expect(bold()).toBe(true));
    press(tools[0]!, 'ArrowRight');
    await vi.waitFor(() => expect(document.activeElement).toBe(tools[1]));
    press(tools[1]!, 'Enter');
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledTimes(1));
});

test('Toolbar marks a disclosure tool expanded, and lists the tools past its width in a trailing More menu', async () => {
    const [open, setOpen] = createSignal(false);
    const [count, setCount] = createSignal(3);
    const [wrap, setWrap] = createSignal(false);
    const pressed = vi.fn();
    const m = mounted(() =>
        toElement(
            view(Toolbar, {
                label: text`Effects`,
                get items() {
                    return [
                        { id: 'glow', label: text`Glow`, expanded: open(), onPress: () => void setOpen(!open()) },
                        ...['Outline', 'Shadow', 'Blur'].slice(0, count()).map((name) => ({
                            id: name,
                            label: text`${data(name)}`,
                            onPress: () => pressed(name),
                        })),
                        ...(count() === 4
                            ? [
                                  {
                                      id: 'wrap',
                                      label: text`Wrap`,
                                      pressed: wrap(),
                                      onChange: (on: boolean) => void setWrap(on),
                                  },
                              ]
                            : []),
                    ];
                },
            }),
        ),
    );
    const tools = () => [...m.host.querySelectorAll('[role=toolbar] button')] as HTMLElement[];
    await vi.waitFor(() => expect(tools()[0]!.getAttribute('aria-expanded')).toBe('false'));
    press(tools()[0]!, 'Enter');
    await vi.waitFor(() => expect(tools()[0]!.getAttribute('aria-expanded')).toBe('true'));

    // Tools 30px wide side by side, in a 100px row.
    const row = m.host.querySelector('[role=toolbar]')!;
    Object.defineProperty(row, 'clientWidth', { value: 100 });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const at = this.parentElement === null ? 0 : [...this.parentElement.children].indexOf(this);
        return DOMRect.fromRect({ x: at * 30, y: 0, width: 30, height: 30 });
    });
    setCount(4);
    flush();
    await vi.waitFor(() => expect(tools().map((tool) => nameOf(tool))).toEqual(['Glow', 'Outline', 'More']));
    const more = tools()[2]!;
    expect([more.getAttribute('aria-haspopup'), more.getAttribute('aria-expanded')]).toEqual(['menu', 'false']);
    press(more, 'Enter');
    await vi.waitFor(() => expect(more.getAttribute('aria-expanded')).toBe('true'));
    const listed = () => [...m.host.querySelectorAll('[role=menu] [role^=menuitem]')] as HTMLElement[];
    expect(listed().map((item) => [item.textContent, item.getAttribute('role')])).toEqual([
        ['Shadow', 'menuitem'],
        ['Blur', 'menuitem'],
        ['Wrap', 'menuitemcheckbox'],
    ]);
    press(document.activeElement as HTMLElement, 'ArrowUp');
    const item = document.activeElement as HTMLElement;
    press(item, ' ', { code: 'Space' });
    item.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    flush();
    await vi.waitFor(() => expect(wrap()).toBe(true));
    await vi.waitFor(() => expect(listed()[2]!.getAttribute('aria-checked')).toBe('true'));
    expect(more.getAttribute('aria-expanded')).toBe('true');
    press(document.activeElement as HTMLElement, 'ArrowUp');
    press(document.activeElement as HTMLElement, 'Enter');
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledWith('Blur'));
    await vi.waitFor(() => expect(document.activeElement).toBe(more));
    vi.restoreAllMocks();
});

test('Toolbar describes a disclosure tool by its description, never as pressed', async () => {
    const [on, setOn] = createSignal(false);
    const [open, setOpen] = createSignal(false);
    const m = mounted(() =>
        toElement(
            view(Toolbar, {
                label: text`Effects`,
                get items() {
                    return [
                        {
                            id: 'glow',
                            label: text`Glow`,
                            description: on() ? text`On` : text`Off`,
                            expanded: open(),
                            onPress: () => {
                                setOpen(!open());
                                setOn(true);
                            },
                        },
                        { id: 'css', label: text`CSS`, onPress: () => undefined },
                    ];
                },
            }),
        ),
    );
    const [glow, css] = [...m.host.querySelectorAll('[role=toolbar] button')] as HTMLElement[];
    await vi.waitFor(() => expect(descriptionOf(glow!)).toBe('Off'));
    expect(nameOf(glow!)).toBe('Glow');
    expect(css!.hasAttribute('aria-describedby')).toBe(false);
    press(glow!, 'Enter');
    await vi.waitFor(() => expect(descriptionOf(glow!)).toBe('On'));
    expect(glow!.getAttribute('aria-expanded')).toBe('true');
    expect(glow!.hasAttribute('aria-pressed')).toBe(false);
});

test('Toolbar names the part a disclosure tool shows by its reference, as aria-controls', async () => {
    const [open, setOpen] = createSignal(false);
    const panel = reference();
    const m = mounted(() =>
        toElement(
            view(Stack, {
                get children() {
                    return [
                        view(Toolbar, {
                            label: text`Effects`,
                            get items() {
                                return [
                                    {
                                        id: 'glow',
                                        label: text`Glow`,
                                        expanded: open(),
                                        controls: panel,
                                        onPress: () => void setOpen(!open()),
                                    },
                                ];
                            },
                        }),
                        view(Show, {
                            get when() {
                                return open();
                            },
                            children: view(Section, { id: panel, title: text`Glow settings` }),
                        }),
                    ];
                },
            }),
        ),
    );
    const glow = m.host.querySelector('[role=toolbar] button') as HTMLElement;
    await vi.waitFor(() => expect(glow.getAttribute('aria-controls')).toBeTruthy());
    press(glow, 'Enter');
    await vi.waitFor(() =>
        expect(document.getElementById(glow.getAttribute('aria-controls')!)?.textContent).toBe('Glow settings'),
    );
});

test('Tabs show icons only while the kit’s iconsOnly setting is on, each label kept as the tab’s name and tooltip', async () => {
    const [iconsOnly, setIconsOnly] = createSignal(false);
    const m = mounted(
        () =>
            toElement(
                view(Tabs, {
                    label: text`Tabs`,
                    tabs: [{ id: 'a', label: text`Description`, icon: 'page' }],
                    selected: 'a',
                    onSelect: () => undefined,
                    panel: () => text`About`,
                }),
            ),
        {},
        { iconsOnly },
    );
    const root = m.host.querySelector('[data-kit=tabs]')!;
    expect(root.hasAttribute('data-icons-only')).toBe(false);
    expect(tipOf(m.host.querySelector('[role=tab]')!)).toBeNull();
    // Drawn cut short, the name is shown whole beside the tab.
    const title = m.host.querySelector('[role=tab] [data-part=title]')!;
    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 120 });
    Object.defineProperty(title, 'clientWidth', { configurable: true, value: 80 });
    expect(tipOf(m.host.querySelector('[role=tab]')!)).toBe('Description');
    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 80 });
    expect(tipOf(m.host.querySelector('[role=tab]')!)).toBeNull();
    setIconsOnly(true);
    await vi.waitFor(() => expect(root.hasAttribute('data-icons-only')).toBe(true));
    expect(tipOf(m.host.querySelector('[role=tab]')!)).toBe('Description');
    expect(nameOf(m.host.querySelector('[role=tab]')!)).toBe('Description');
});

test('Tabs over one body close by Delete or the middle button, move by Ctrl+Shift+Page Down, keep on a double press, and open a menu of a tab', async () => {
    const [order, setOrder] = createSignal(['a', 'b', 'c']);
    const closed: string[] = [];
    const kept: string[] = [];
    const moved: unknown[] = [];
    const pinned = vi.fn();
    const body = document.createElement('section');
    body.textContent = 'The body';
    const m = mounted(() =>
        toElement(
            view(Tabs, {
                label: text`Tabs`,
                get tabs() {
                    return order().map((id) => ({
                        id,
                        label: text`${data(`Tab ${id}`)}`,
                        icon: 'chat' as const,
                        pinned: id === 'c',
                        tentative: id === 'b',
                    }));
                },
                selected: 'a',
                manual: true,
                onSelect: () => {},
                body: slotOf(body),
                onClose: (id) => {
                    closed.push(id);
                },
                onKeep: (id) => kept.push(id),
                onReorder: async (id, placement) => {
                    moved.push([id, placement]);
                    setOrder(['a', 'c', 'b']);
                },
                actions: (id) => [{ label: text`Pin`, onPress: () => pinned(id) }],
                end: view(Button, { label: text`New tab`, icon: 'add', iconOnly: true, onPress: () => {} }),
            }),
        ),
    );
    const tabs = () => [...m.host.querySelectorAll<HTMLElement>('[role=tab]')];
    expect(tabs().map(nameOf)).toEqual(['Tab a', 'Tab b', 'Tab c']);
    expect(m.host.querySelector('[role=tabpanel] section')).toBe(body);
    expect(tabs()[1]!.querySelector('[data-tentative]')).not.toBeNull();
    expect(tabs()[2]!.querySelector('[data-part=pinned]')).not.toBeNull();
    expect(nameOf(m.host.querySelector('[data-part=end] button')!)).toBe('New tab');

    press(tabs()[0]!, 'Delete');
    tabs()[1]!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    await vi.waitFor(() => expect(closed).toEqual(['a', 'b']));

    tabs()[1]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(kept).toEqual(['b']);

    press(tabs()[1]!, 'PageDown', { ctrlKey: true, shiftKey: true });
    // Delete leaves focus on the next tab, which moves; a swap of neighbors is told as the later one moving.
    await vi.waitFor(() => expect(moved).toEqual([['c', { before: 'b' }]]));
    await vi.waitFor(() => expect(tabs().map(nameOf)).toEqual(['Tab a', 'Tab c', 'Tab b']));

    tabs()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const pin = await vi.waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>('[data-kit=popover] button')].find(
            (button) => nameOf(button) === 'Pin',
        );
        expect(found).toBeDefined();
        return found!;
    });
    press(pin, 'Enter');
    await vi.waitFor(() => expect(pinned).toHaveBeenCalledWith('c'));
});
