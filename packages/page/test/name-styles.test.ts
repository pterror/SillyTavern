import { flush as flushSync } from 'solid-js';
import { createRoot } from 'solid-js';
import { afterEach, expect, test } from 'vite-plus/test';
import { NO_NAME_STYLE_ID, markCss } from '@st/protocol/name-styles';
import type { NameStyles, ResolvedNameStyle, ResolvedMark } from '@st/protocol/name-styles';
import { rootKey } from '@st/protocol';
import type { ViewPush } from '@st/protocol';
import { createWindow } from '../src/client.ts';
import { NAME_BASE_CSS, createNameStyleSheet } from '../src/name-styles.ts';

const nameStyle = (color: string, more: Partial<ResolvedNameStyle> = {}): ResolvedNameStyle => ({
    layers: { rest: [{ property: 'color', value: color }] },
    picture: { before: false, after: false, crop: null, image: null },
    note: null,
    fonts: [],
    ...more,
});
const none: ResolvedNameStyle = {
    layers: {},
    picture: { before: false, after: false, crop: null, image: null },
    note: null,
    fonts: [],
};
const nameStylesOf = (things: Record<string, ResolvedNameStyle>): NameStyles => {
    const out: NameStyles = { styles: {}, things: {} };
    for (const [thing, style] of Object.entries(things)) {
        const id = style === none ? NO_NAME_STYLE_ID : JSON.stringify(style);
        out.styles[id] = style;
        out.things[thing] = id;
    }
    return out;
};

const settled = () => new Promise<void>((resolve) => queueMicrotask(resolve));

function sheet() {
    const written: string[] = [];
    const nameStyleSheet = createNameStyleSheet((css) => written.push(css));
    return { nameStyleSheet, written, last: () => written.at(-1) ?? '' };
}

test("takes each thing's style from its newest holder", async () => {
    const { nameStyleSheet, last } = sheet();
    nameStyleSheet.set('a', nameStylesOf({ 1: nameStyle('red'), 2: nameStyle('blue') }));
    flushSync();
    await settled();
    expect(last()).toContain('.name-style-1 { color: red; }');
    expect(last()).toContain('.name-style-2 { color: blue; }');
    nameStyleSheet.set('b', nameStylesOf({ 1: nameStyle('teal') }));
    flushSync();
    await settled();
    expect(last()).toContain('.name-style-1 { color: teal; }');
    expect(last()).not.toContain('color: red');
    nameStyleSheet.set('a', nameStylesOf({ 2: nameStyle('blue') }));
    flushSync();
    await settled();
    expect(last()).toContain('.name-style-1 { color: teal; }');
    nameStyleSheet.drop('b');
    await settled();
    expect(last()).not.toContain('.name-style-1 ');
    expect(last()).toContain('.name-style-2 { color: blue; }');
    nameStyleSheet.drop('a');
    await settled();
    expect(last()).toBe(NAME_BASE_CSS);
});

test('removes an older style when a newer holder has none', async () => {
    const { nameStyleSheet, last } = sheet();
    nameStyleSheet.set('chat', nameStylesOf({ 7: nameStyle('gold') }));
    flushSync();
    nameStyleSheet.set('nameStyles.rendered', nameStylesOf({ 7: none }));
    flushSync();
    await settled();
    expect(last()).not.toContain('.name-style-7');
});

test('writes the stylesheet only when added styles change it', async () => {
    const { nameStyleSheet, written, last } = sheet();
    nameStyleSheet.set('list', nameStylesOf({ 1: nameStyle('red') }));
    flushSync();
    nameStyleSheet.add('list', nameStylesOf({ 2: nameStyle('blue') }));
    await settled();
    expect(written).toHaveLength(1);
    expect(last()).toContain('.name-style-1 { color: red; }');
    expect(last()).toContain('.name-style-2 { color: blue; }');
    nameStyleSheet.set('list', nameStylesOf({ 1: nameStyle('red'), 2: nameStyle('blue') }));
    flushSync();
    await settled();
    expect(written).toHaveLength(1);
});

test('renders picture sides, notes and fonts on the name box', async () => {
    const { nameStyleSheet, last } = sheet();
    const face = { family: 'name-style-font-abc', url: '/fonts/abc.woff2', format: 'woff2' };
    nameStyleSheet.set(
        'a',
        nameStylesOf({
            1: nameStyle('red', {
                picture: { before: true, after: false, crop: null, image: null },
                note: 'the "heir"',
                fonts: [face],
            }),
            2: nameStyle('red', { fonts: [face] }),
        }),
    );
    flushSync();
    await settled();
    expect(last()).toContain('.name-style-box-1 > .name-picture-before { display: inline-block; }');
    expect(last()).not.toContain('name-picture-after { display');
    expect(last()).toContain('.name-style-box-1::after { content: "the \\22 heir\\22 "; }');
    expect(last().match(/@font-face/g)).toHaveLength(1);
});

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

const pushOf = (seq: number, root: string, nameStyles: NameStyles, fresh: boolean): ViewPush => ({
    type: 'views',
    conn: 'c',
    seq,
    entities: [
        {
            k: root,
            h: String(seq),
            ...(fresh ? { v: { value: { nameStyles } } } : { f: { value: { m: { nameStyles } } } }),
        },
    ],
    drop: [],
    read: { [root]: seq },
});

test('applies the styles a view carries and the parts merged into them', async () => {
    const { nameStyleSheet, last } = sheet();
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, at: null }))) as typeof fetch;
    const window = createWindow({ headers: () => ({}), home: () => 'session', nameStyleSheet });
    createRoot(() => window.home.view('v'));
    window.receive(pushOf(1, rootKey('session', 'v'), nameStylesOf({ 1: nameStyle('red') }), true));
    window.receive(pushOf(2, rootKey('session', 'v'), nameStylesOf({ 2: nameStyle('blue') }), false));
    await settled();
    expect(last()).toContain('.name-style-1 { color: red; }');
    expect(last()).toContain('.name-style-2 { color: blue; }');
});

test("keeps each session's styles for one view apart, and drops a view's once it is gone", async () => {
    const { nameStyleSheet, last } = sheet();
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, at: null }))) as typeof fetch;
    const window = createWindow({ headers: () => ({}), home: () => 'home', nameStyleSheet });
    createRoot(() => [window.home.view('v'), window.client('other').view('v')]);
    window.receive(pushOf(1, rootKey('home', 'v'), nameStylesOf({ red: nameStyle('red') }), true));
    window.receive(pushOf(2, rootKey('other', 'v'), nameStylesOf({ blue: nameStyle('blue') }), true));
    await settled();
    expect(last()).toContain('.name-style-red { color: red; }');
    expect(last()).toContain('.name-style-blue { color: blue; }');
    window.receive({ type: 'views', conn: 'c', seq: 3, entities: [], drop: [rootKey('home', 'v')], read: {} });
    await settled();
    expect(last()).not.toContain('.name-style-red');
    expect(last()).toContain('.name-style-blue { color: blue; }');
});

const markOf = (style: 'dotted' | 'dashed' | 'none'): ResolvedMark => ({
    rest: { style, color: 'currentColor', opacity: 1 },
    earlierReply: { style, color: 'currentColor', opacity: 1 },
    messageHover: { style, color: 'currentColor', opacity: 1 },
    wordHover: { style, color: 'currentColor', opacity: 1 },
});

test('renders the newest trigger mark and reports visibility changes', async () => {
    const { nameStyleSheet, last } = sheet();
    const told: boolean[] = [];
    nameStyleSheet.onMarkVisible((visible) => told.push(visible));
    expect(nameStyleSheet.markVisible()).toBe(true);
    nameStyleSheet.set('nameStyles.rendered', { styles: {}, things: {}, mark: markOf('dashed') });
    flushSync();
    await settled();
    expect(last()).toContain(markCss(markOf('dashed')));
    expect(told).toEqual([]);
    nameStyleSheet.set('worldbuilding.overview', nameStylesOf({ '7': nameStyle('red') }));
    flushSync();
    await settled();
    expect(last()).toContain(markCss(markOf('dashed')));
    nameStyleSheet.set('nameStyles.rendered', { styles: {}, things: {}, mark: markOf('none') });
    flushSync();
    await settled();
    expect(nameStyleSheet.markVisible()).toBe(false);
    expect(told).toEqual([false]);
    nameStyleSheet.set('nameStyles.rendered', { styles: {}, things: {}, mark: markOf('dotted') });
    flushSync();
    expect(told).toEqual([false, true]);
});
