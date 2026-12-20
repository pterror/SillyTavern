import { flush as flushSync } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { NameStyleState } from '@st/protocol/name-styles';
import type { NameStyleView, EffectiveDeclaration } from '../protocol.ts';
import { changeOf, filterParts, readEffect, withoutEffect } from './effects.ts';
import { NameStyleScreen, glyphDeclarations, supplierOf } from './NameStyleScreen.tsx';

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
    named: { thing: '7', text: 'Ilse Varro', labelKind: 'name' },
    picture: { own: null, image: null, crop: null },
    levels: [
        { kind: 'theme', level: { theme: true } },
        { kind: 'world', level: { thing: '1' }, name: 'The Drowned Coast' },
        { kind: 'shared', level: { shared: { id: 'a', world: '1' } }, name: 'Lantern House regulars', by: 'thing' },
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
    placement: { before: null, after: null, note: { value: 'the innkeeper', level: 3 } },
    own: { wordHover: [{ property: 'filter', value: 'drop-shadow(0 0 12px #ffd27a)' }], note: 'the innkeeper' },
    uses: [{ id: 'a', world: '1', name: 'Lantern House regulars', nameStyle: {} }],
    available: [{ id: 'b', world: null, name: 'Soft glow' }],
    fonts: [{ id: 'noto-sans', name: 'Noto Sans', uploaded: false, family: 'Noto Sans', face: null }],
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

function stand(view: NameStyleView) {
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return { ok: true };
        },
        view: (() => () => view) as Client['view'],
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 1,
    };
    const host = document.createElement('div');
    document.body.append(host);
    render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'look',
                        session: () => 'look',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'none' }),
                    }}
                >
                    <NameStyleScreen />
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    return { host, sent };
}

const byLabel = (host: HTMLElement, label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLElement;

test('names the thing, its uses and each state', () => {
    const { host } = stand(VIEW);
    expect(host.querySelector('.name-style-title')?.textContent).toBe('Ilse Varro');
    expect(host.querySelector('.name-style-uchip')?.textContent).toContain('Lantern House regulars');
    expect(host.querySelector('.name-style-uchip .name-style-uat')?.textContent).toBe('This world');
    expect([...host.querySelectorAll('[role="radio"]')].map((r) => r.getAttribute('title'))).toEqual([
        'Normal',
        'Message hover',
        'Word hover or focus',
        'Selected',
    ]);
    expect((host.querySelector('.name-style-notein') as HTMLInputElement).value).toBe('the innkeeper');
});

test("turns on a dim tool's effect for this name in one action", () => {
    const { host, sent } = stand(VIEW);
    byLabel(host, 'Word hover or focus').click();
    flushSync();
    const outline = byLabel(host, 'Outline');
    expect(outline.classList.contains('name-style-on')).toBe(false);
    outline.click();
    flushSync();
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
    ]);
});

test('moves an effect to the chosen level and resets it', () => {
    const { host, sent } = stand(VIEW);
    byLabel(host, 'Word hover or focus').click();
    flushSync();
    byLabel(host, 'Glow').click();
    flushSync();
    const scope = host.querySelector('select.name-style-scope') as HTMLSelectElement;
    expect([...scope.options].map((o) => o.textContent)).toEqual([
        'Every name',
        'Everything in The Drowned Coast',
        'Lantern House regulars',
        'Just Ilse Varro',
        'New for this world…',
        'New for all worlds…',
    ]);
    expect(scope.value).toBe('3');
    scope.value = '0';
    scope.dispatchEvent(new Event('change'));
    flushSync();
    expect(sent.at(-1)).toEqual({
        type: 'nameStyles.applyTo',
        payload: {
            thing: '7',
            what: { state: 'wordHover', properties: ['filter'] },
            from: { thing: '7' },
            to: { theme: true },
        },
    });
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reset')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({
        type: 'nameStyles.setDeclarations',
        payload: { level: { thing: '7' }, state: 'wordHover', set: [], reset: ['filter'] },
    });
});

test("sends typed CSS for the thing's level", () => {
    const { host, sent } = stand(VIEW);
    byLabel(host, 'Word hover or focus').click();
    flushSync();
    byLabel(host, 'CSS').click();
    flushSync();
    expect(host.querySelector('.name-style-cssfx')?.textContent).toBe('filter: drop-shadow(0 0 12px #ffd27a);');
    const typed = host.querySelector('.name-style-cssta') as HTMLTextAreaElement;
    typed.value = 'word-spacing: 2px;';
    typed.dispatchEvent(new Event('change'));
    flushSync();
    expect(sent.at(-1)).toEqual({
        type: 'nameStyles.writeCss',
        payload: {
            thing: '7',
            state: 'wordHover',
            css: 'word-spacing: 2px;',
            replaces: [],
            newAt: { thing: '7' },
        },
    });
});

test('offers unused shared styles under + shared look', () => {
    const { host, sent } = stand(VIEW);
    (host.querySelector('.name-style-uadd') as HTMLElement).click();
    flushSync();
    const items = [...host.querySelectorAll('.name-style-upop button')].map((b) => b.textContent);
    expect(items).toEqual(['Soft glowAll worlds', 'New for this world…', 'New for all worlds…']);
    (host.querySelector('.name-style-upop button') as HTMLElement).click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'nameStyles.use', payload: { thing: '7', shared: 'b', before: null } });
});

test("opens the theme's mark settings on clicking the marked word", () => {
    const { host, sent } = stand(VIEW);
    (host.querySelector('.name-style-mkbtn') as HTMLElement).click();
    flushSync();
    expect(host.querySelector('.name-style-fixed')?.textContent).toBe('All worlds');
    (
        [...host.querySelectorAll('.name-style-seg button')].find((b) => b.textContent === 'Dashed') as HTMLElement
    ).click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'nameStyles.setMark', payload: { change: { rest: { style: 'dashed' } } } });
});
