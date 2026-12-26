import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, descriptionOf, nameOf, press, theOne, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { createCommands } from '@st/page/commands';
import { TabProvider, UiProvider } from '@st/page/context';
import { createFocusActions } from '@st/page/focus-actions';
import { createNotices } from '@st/page/notices';
import type { NameStyleState } from '@st/protocol/name-styles';
import { data } from '@st/protocol/test-data';
import { textString } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { EffectiveDeclaration, NameStyleView } from '../../protocol.ts';
import { changeOf, filterParts, readEffect, withoutEffect } from '../effects.ts';
import { NameStyleScreen, glyphDeclarations, supplierOf } from '../NameStyleScreen.tsx';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const layer = (entries: [string, string][]) => new Map(entries);

test('keeps other filter parts when writing glow, shadow or blur', () => {
    const filterLayer = layer([['filter', 'blur(0.5px) drop-shadow(2px 2px 3px #000000)']]);
    expect(readEffect('glow', filterLayer)).toBe(null);
    expect(readEffect('shadow', filterLayer)).toEqual({ color: '#000000', distance: 2, softness: 3 });
    expect(changeOf('glow', filterLayer, { color: '#ffd27a', size: 12 })).toEqual({
        set: [
            { property: 'filter', value: 'blur(0.5px) drop-shadow(0 0 12px #ffd27a) drop-shadow(2px 2px 3px #000000)' },
        ],
        cleared: [],
    });
    expect(withoutEffect('shadow', filterLayer)).toEqual({
        set: [{ property: 'filter', value: 'blur(0.5px)' }],
        reset: [],
    });
    expect(withoutEffect('blur', layer([['filter', 'blur(1px)']]))).toEqual({ set: [], reset: ['filter'] });
    expect(filterParts('none')).toEqual({});
});

test('reads a gradient color back as its stops and direction', () => {
    const gradient = layer([
        ['color', '#f6cf86'],
        ['background-image', 'linear-gradient(90deg, #f6cf86, #ec8f6f)'],
        ['background-clip', 'text'],
        ['-webkit-background-clip', 'text'],
        ['-webkit-text-fill-color', 'transparent'],
    ]);
    expect(readEffect('color', gradient)).toEqual({ mode: 'gradient', angle: 90, stops: ['#f6cf86', '#ec8f6f'] });
    const change = changeOf('color', gradient, { mode: 'solid', color: '#b9d9a3' });
    expect(change.set).toEqual([{ property: 'color', value: '#b9d9a3' }]);
    expect(change.cleared.sort()).toEqual(
        ['-webkit-background-clip', '-webkit-text-fill-color', 'background-clip', 'background-image'].sort(),
    );
});

test("previews each tool's effect on its letter", () => {
    expect(glyphDeclarations('glow', layer([]))).toEqual([
        { property: 'color', value: 'currentColor' },
        { property: 'filter', value: 'drop-shadow(0 0 6px #f0965a)' },
    ]);
    expect(glyphDeclarations('color', layer([['color', 'teal']]))).toEqual([{ property: 'color', value: 'teal' }]);
});

const effectiveAt = (property: string, value: string, state: NameStyleState, level: number): EffectiveDeclaration => ({
    property,
    value,
    state,
    level,
});

test('edits an effect at the level that sets it', () => {
    const declarations = [effectiveAt('filter', 'drop-shadow(0 0 4px #9cc3f0)', 'wordHover', 0)];
    expect(supplierOf('glow', 'wordHover', declarations, 2)).toBe(0);
    expect(supplierOf('glow', 'selected', declarations, 2)).toBe(2);
    expect(supplierOf('color', 'wordHover', declarations, 2)).toBe(2);
});

const VIEW: NameStyleView = {
    thing: '7',
    kind: 'entry',
    world: '1',
    named: { thing: '7', text: data('Ilse Varro'), labelKind: 'name' },
    picture: { own: null, image: null, crop: null },
    levels: [
        { kind: 'theme', level: { theme: true } },
        { kind: 'world', level: { thing: '1' }, name: data('The Drowned Coast') },
        {
            kind: 'shared',
            level: { shared: { id: 'a', world: '1' } },
            name: data('Lantern House regulars'),
            by: 'thing',
        },
        { kind: 'thing', level: { thing: '7' } },
    ],
    effectiveDeclarations: {
        rest: [effectiveAt('color', '#ffcf7a', 'rest', 2)],
        messageHover: [effectiveAt('color', '#ffcf7a', 'rest', 2)],
        wordHover: [
            effectiveAt('color', '#ffcf7a', 'rest', 2),
            effectiveAt('filter', 'drop-shadow(0 0 12px #ffd27a)', 'wordHover', 3),
        ],
        selected: [
            effectiveAt('color', '#ffcf7a', 'rest', 2),
            effectiveAt('filter', 'drop-shadow(0 0 12px #ffd27a)', 'wordHover', 3),
        ],
    },
    placement: { before: null, after: null, note: { value: data('the innkeeper'), level: 3 } },
    own: { wordHover: [{ property: 'filter', value: 'drop-shadow(0 0 12px #ffd27a)' }], note: 'the innkeeper' },
    uses: [{ id: 'a', world: '1', name: data('Lantern House regulars'), nameStyle: {} }],
    available: [{ id: 'b', world: null, name: data('Soft glow') }],
    fonts: [{ id: 'noto-sans', name: data('Noto Sans'), uploaded: false, family: 'Noto Sans', face: null }],
    mark: {
        stored: {},
        effectiveMark: {
            rest: { style: 'dotted', color: 'currentColor', opacity: 1 },
            earlierReply: { style: 'dotted', color: 'currentColor', opacity: 1 },
            messageHover: { style: 'dotted', color: 'currentColor', opacity: 1 },
            wordHover: { style: 'dotted', color: 'currentColor', opacity: 1 },
        },
    },
    nameStyles: { styles: {}, things: {} },
};

function stand(view: NameStyleView, openEntry: (world: string, entry: string) => void = () => {}) {
    const sent: { type: string; payload: unknown }[] = [];
    const client = {
        send: async (type: string, payload: unknown) => {
            sent.push({ type, payload });
            return { ok: true as const };
        },
        view: (() => () => view) as Client['view'],
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 1,
    } as Client;
    const t = (said: string | Text) => (typeof said === 'string' ? said : textString(said));
    const commands = createCommands();
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <UiProvider
                    value={{
                        client,
                        commands,
                        focusActions: createFocusActions(commands, t),
                        notices: createNotices().notices,
                        t,
                    }}
                >
                    <TabProvider
                        value={{
                            id: 'look',
                            session: () => 'look',
                            client,
                            active: () => true,
                            openPage: async () => ({ error: 'none' }),
                        }}
                    >
                        {toElement(viewOf(NameStyleScreen, { openEntry }))}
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
    return { host, sent };
}

// The options of the listbox `combobox` controls.
const optionsOf = (combobox: HTMLElement) => {
    const list = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
    if (!list) throw new Error(`“${nameOf(combobox)}” controls no listbox`);
    return byRole(list, 'option');
};
const optionNames = (combobox: HTMLElement) => optionsOf(combobox).map(nameOf);

// Opens the select named `label` and chooses its option named `option`.
function choose(host: HTMLElement, label: string, option: string) {
    const select = theOne(host, 'combobox', label);
    press(select, 'ArrowDown');
    const names = optionNames(select);
    const at = names.indexOf(option);
    if (at < 0) throw new Error(`no option “${option}” in ${names.join(', ')}`);
    const chosen = optionsOf(select).findIndex((each) => each.getAttribute('aria-selected') === 'true');
    const key = at > chosen ? 'ArrowDown' : 'ArrowUp';
    for (let step = 0; step < Math.abs(at - Math.max(chosen, 0)); step++) press(select, key);
    press(select, 'Enter');
}

test('names the thing, its shared looks and each state', () => {
    const { host } = stand(VIEW);
    expect(theOne(host, 'heading', 'Ilse Varro')).toBeDefined();
    expect(host.querySelector('[data-part=chip]')?.textContent).toContain('Lantern House regulars');
    press(theOne(host, 'combobox', 'State'), 'ArrowDown');
    expect(optionNames(theOne(host, 'combobox', 'State'))).toEqual([
        'Normal',
        'Message hover',
        'Word hover or focus',
        'Selected',
    ]);
    press(theOne(host, 'combobox', 'State'), 'Escape');
    expect((theOne(host, 'textbox', 'Note above the name') as HTMLInputElement).value).toBe('the innkeeper');
});

test("opens a dim tool's panel, whose switch turns its effect on for this name", async () => {
    const { host, sent } = stand(VIEW);
    choose(host, 'State', 'Word hover or focus');
    await vi.waitFor(() => expect(theOne(host, 'toolbar', 'Name look: Word hover or focus')).toBeDefined());
    const outline = theOne(host, 'button', 'Outline');
    expect(outline.getAttribute('aria-expanded')).toBe('false');
    press(outline, 'Enter');
    await vi.waitFor(() => expect(outline.getAttribute('aria-expanded')).toBe('true'));
    const panel = document.getElementById(outline.getAttribute('aria-controls')!)!;
    expect(panel.querySelector('[data-part=title]')?.textContent).toBe('Outline · Word hover or focus');
    expect(sent).toEqual([]);
    const on = theOne(host, 'switch', 'Outline');
    expect(on.getAttribute('aria-checked')).toBe('false');
    press(on, 'Enter');
    await vi.waitFor(() =>
        expect(sent).toEqual([
            {
                type: 'nameStyles.setDeclarations',
                payload: {
                    level: { thing: '7' },
                    state: 'wordHover',
                    set: [
                        { property: '-webkit-text-stroke-width', value: '1px' },
                        { property: '-webkit-text-stroke-color', value: '#2a1208' },
                        { property: 'paint-order', value: 'stroke fill' },
                    ],
                    reset: [],
                },
            },
        ]),
    );
    expect(theOne(host, 'heading', 'Outline · Word hover or focus')).toBeDefined();
});

test('turns an effect off at the level supplying it, neutral where another level supplies it too', async () => {
    const { host, sent } = stand(VIEW);
    choose(host, 'State', 'Word hover or focus');
    await vi.waitFor(() => theOne(host, 'toolbar', 'Name look: Word hover or focus'));
    press(theOne(host, 'button', 'Glow'), 'Enter');
    const on = await vi.waitFor(() => theOne(host, 'switch', 'Glow'));
    expect(on.getAttribute('aria-checked')).toBe('true');
    press(on, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'nameStyles.setDeclarations',
            payload: { level: { thing: '7' }, state: 'wordHover', set: [], reset: ['filter'] },
        }),
    );
    press(theOne(host, 'button', 'Color'), 'Enter');
    press(await vi.waitFor(() => theOne(host, 'switch', 'Color')), 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'nameStyles.setDeclarations',
            payload: {
                level: { thing: '7' },
                state: 'wordHover',
                set: [{ property: 'color', value: 'unset' }],
                reset: ['background-image', 'background-clip', '-webkit-background-clip', '-webkit-text-fill-color'],
            },
        }),
    );
});

test('moves an effect to the chosen level and resets it', async () => {
    const { host, sent } = stand(VIEW);
    choose(host, 'State', 'Word hover or focus');
    await vi.waitFor(() => theOne(host, 'toolbar', 'Name look: Word hover or focus'));
    press(theOne(host, 'button', 'Glow'), 'Enter');
    const scope = await vi.waitFor(() => theOne(host, 'combobox', 'Applies to'));
    expect(scope.textContent).toContain('Just Ilse Varro');
    press(scope, 'ArrowDown');
    expect(optionNames(scope)).toEqual([
        'Every name',
        'Everything in The Drowned Coast',
        'Lantern House regulars',
        'Just Ilse Varro',
        'New shared look for this world…',
        'New shared look for all worlds…',
    ]);
    press(scope, 'Escape');
    choose(host, 'Applies to', 'Every name');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'nameStyles.applyTo',
            payload: {
                thing: '7',
                what: { state: 'wordHover', properties: ['filter'] },
                from: { thing: '7' },
                to: { theme: true },
            },
        }),
    );
    press(theOne(host, 'button', 'Reset'), 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'nameStyles.setDeclarations',
            payload: { level: { thing: '7' }, state: 'wordHover', set: [], reset: ['filter'] },
        }),
    );
});

test("shows the state's CSS that the tools write apart from the CSS typed", async () => {
    const { host } = stand(VIEW);
    choose(host, 'State', 'Word hover or focus');
    await vi.waitFor(() => theOne(host, 'toolbar', 'Name look: Word hover or focus'));
    press(theOne(host, 'button', 'CSS'), 'Enter');
    const generated = await vi.waitFor(() => theOne(host, 'textbox', 'Generated CSS'));
    expect(generated.textContent).toBe('filter: drop-shadow(0 0 12px #ffd27a);');
    expect(theOne(host, 'textbox', 'Custom CSS').textContent).toBe('');
});

test('offers the shared looks not used, and makes one by its typed name for this world', async () => {
    const { host, sent } = stand(VIEW);
    const field = theOne(host, 'combobox', 'Shared looks');
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(optionNames(field)).toContain('Soft glow'));
    type(field, 'Soft');
    press(field, 'ArrowDown');
    press(field, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({ type: 'nameStyles.use', payload: { thing: '7', shared: 'b', before: null } }),
    );
    type(field, 'Harbor folk');
    await vi.waitFor(() => expect(optionNames(field)).toEqual(['Use “Harbor folk”']));
    press(field, 'ArrowDown');
    press(field, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'nameStyles.makeShared',
            payload: { name: 'Harbor folk', world: '1', usedBy: '7' },
        }),
    );
});

test("edits the theme's key highlight from its tool", async () => {
    const { host, sent } = stand(VIEW);
    press(theOne(host, 'button', 'Key highlight'), 'Enter');
    await vi.waitFor(() => expect(host.textContent).toContain('For every name, in all worlds.'));
    choose(host, 'Line', 'Dashed');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({ type: 'nameStyles.setMark', payload: { change: { rest: { style: 'dashed' } } } }),
    );
});

test("saves the state's custom CSS once the editor is left, replacing the custom declarations it showed", async () => {
    const view: NameStyleView = {
        ...VIEW,
        own: { ...VIEW.own, wordHover: [...(VIEW.own.wordHover ?? []), { property: 'opacity', value: '0.8' }] },
    };
    const { host, sent } = stand(view);
    choose(host, 'State', 'Word hover or focus');
    await vi.waitFor(() => theOne(host, 'toolbar', 'Name look: Word hover or focus'));
    press(theOne(host, 'button', 'CSS'), 'Enter');
    const custom = await vi.waitFor(() => theOne(host, 'textbox', 'Custom CSS'));
    expect(custom.textContent).toBe('opacity: 0.8;');
    type(custom, 'opacity: 0.5;\nletter-spacing: 0.1em;');
    expect(sent).toEqual([]);
    custom.blur();
    await vi.waitFor(() =>
        expect(sent).toEqual([
            {
                type: 'nameStyles.writeCss',
                payload: {
                    thing: '7',
                    state: 'wordHover',
                    css: 'opacity: 0.5;\nletter-spacing: 0.1em;',
                    replaces: ['opacity'],
                    newAt: { thing: '7' },
                },
            },
        ]),
    );
});

test("describes which effects are on in the state's toolbar, each tool one disclosure", async () => {
    const { host } = stand(VIEW);
    choose(host, 'State', 'Word hover or focus');
    await vi.waitFor(() => theOne(host, 'toolbar', 'Name look: Word hover or focus'));
    expect(descriptionOf(theOne(host, 'button', 'Glow'))).toBe('On');
    expect(descriptionOf(theOne(host, 'button', 'Color'))).toBe('On');
    expect(descriptionOf(theOne(host, 'button', 'Outline'))).toBe('Off');
    expect(descriptionOf(theOne(host, 'button', 'CSS'))).toBe('');
    for (const tool of byRole(theOne(host, 'toolbar', 'Name look: Word hover or focus'), 'button'))
        expect(tool.hasAttribute('aria-pressed')).toBe(false);
});

test('shows the name in a chat sentence as a matched key, on a card, and still where its style moves', async () => {
    const { host } = stand(VIEW);
    const shows = theOne(host, 'heading', 'Where it shows').closest('section')!;
    expect(shows.textContent).toContain('Then we go to Ilse Varro. She still has my ledger page.');
    expect([...shows.querySelectorAll('[data-kit=key-highlight]')].map((each) => each.textContent)).toEqual([
        'Ilse Varro',
        'ledger',
    ]);
    const ledger = theOne(shows, 'button', 'ledger');
    expect(ledger.getAttribute('aria-expanded')).toBe('false');
    press(ledger, 'Enter');
    await vi.waitFor(() => expect(host.textContent).toContain('For every name, in all worlds.'));
    expect(ledger.getAttribute('aria-expanded')).toBe('true');
    const mark = document.getElementById(ledger.getAttribute('aria-controls')!)!;
    expect(mark.querySelector('[data-part=title]')?.textContent).toContain('Key highlight');
    expect(shows.querySelector('[data-kit=card]')?.textContent).toBe('Ilse VarroThe Drowned Coast');
    expect(shows.querySelector('[data-still]')).toBeNull();
    const moving: NameStyleView = {
        ...VIEW,
        effectiveDeclarations: {
            ...VIEW.effectiveDeclarations,
            rest: [
                ...VIEW.effectiveDeclarations.rest,
                effectiveAt('animation-name', 'breathe', 'rest', 3),
                effectiveAt('animation-duration', '4s', 'rest', 3),
            ],
        },
    };
    const again = stand(moving).host;
    const still = theOne(again, 'heading', 'Where it shows').closest('section')!.querySelector('[data-still]');
    expect(still?.textContent).toBe('Ilse Varro');
    expect(still?.classList.contains('name-style-still')).toBe(true);
});

test("the chat sentence's name is a link opening its entry, as chat links an entry's name, and plain otherwise", () => {
    const opened: [string, string][] = [];
    const { host } = stand(VIEW, (world, entry) => opened.push([world, entry]));
    const shows = theOne(host, 'heading', 'Where it shows').closest('section')!;
    const link = theOne(shows, 'link', 'Ilse Varro');
    press(link, 'Enter');
    link.click();
    expect(opened).toEqual([
        ['1', '7'],
        ['1', '7'],
    ]);
    const character = stand({ ...VIEW, kind: 'character', world: null }).host;
    expect(byRole(theOne(character, 'heading', 'Where it shows').closest('section')!, 'link')).toEqual([]);
});
