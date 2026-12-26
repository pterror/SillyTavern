import { data } from '@st/protocol/test-data';
import { expect, test } from 'vite-plus/test';
import type { Message } from '../../protocol.ts';
import type { RunningReply } from '../ports.ts';
import { replyAtEnd, rowMaker } from '../rows.ts';
import type { Shown } from '../rows.ts';

const message = (id: string | null, more: Partial<Message> = {}): Message => ({
    message: id,
    speaker: '7',
    name: data('Mira'),
    role: 'assistant',
    hidden: false,
    text: data(`text of ${id}`),
    date: null,
    index: 0,
    count: 1,
    bookmarks: [],
    activated: false,
    extra: {},
    ...more,
});
const reply = (type: string, after: string | null, more: Partial<RunningReply> = {}): RunningReply => ({
    id: 'r',
    turn: 0,
    type,
    after,
    into: null,
    here: true,
    speaker: null,
    text: data('so far'),
    reasoning: data(''),
    error: null,
    ...more,
});
const shown = (ids: string[], more: Partial<Shown> = {}): Shown => ({
    at: ids.at(-1) ?? null,
    messages: ids.map((id) => message(id)),
    isWhole: true,
    replies: [],
    sending: [],
    ...more,
});

test('a message keeps its place from being sent to being stored, and so does its reply', () => {
    const make = rowMaker();
    make(shown(['a']));
    const sending = make(shown(['a'], { sending: [{ text: data('Hi'), isUnderReply: false }] }));
    expect(sending.map((row) => row.sending)).toEqual([null, 'Hi']);
    const replying = make(shown(['a', 'b'], { replies: [reply('normal', 'b')] }));
    const stored = make(shown(['a', 'b', 'c']));
    expect(replying[1]!.key).toBe(sending[1]!.key);
    expect(replying[2]!.reply?.text).toBe('so far');
    expect(stored.map((row) => row.key)).toEqual(replying.map((row) => row.key));
});

const saysOf = (rows: ReturnType<ReturnType<typeof rowMaker>>) =>
    rows.map((row) => row.sending ?? row.reply?.text ?? row.message?.message);

test('a message sent under a reply being written keeps that place, and so does the reply', () => {
    const make = rowMaker();
    const under = [{ text: data('Go on'), isUnderReply: true }];
    const sending = make(shown(['a'], { replies: [reply('normal', 'a')], sending: under }));
    expect(saysOf(sending)).toEqual(['a', 'so far', 'Go on']);
    const kept = make(shown(['a', 'b'], { replies: [reply('normal', 'a', { into: 'b' })], sending: under }));
    expect(saysOf(kept)).toEqual(['a', 'so far', 'Go on']);
    const stored = make(shown(['a', 'b', 'c'], { replies: [reply('normal', 'a', { into: 'b' })] }));
    expect(saysOf(stored)).toEqual(['a', 'so far', 'c']);
    const whole = make(shown(['a', 'b', 'c']));
    expect(saysOf(whole)).toEqual(['a', 'b', 'c']);
    for (const rows of [kept, stored, whole]) expect(rows.map(({ key }) => key)).toEqual(sending.map(({ key }) => key));
});

test('a message sent before anything of the reply shows above it, in place of the version it was to replace', () => {
    const above = [{ text: data('Wait'), isUnderReply: false }];
    const nothing = { text: null };
    expect(saysOf(rowMaker()(shown(['a'], { replies: [reply('normal', 'a', nothing)], sending: above })))).toEqual([
        'a',
        'Wait',
        undefined,
    ]);
    const swiping = rowMaker()(shown(['a', 'b'], { replies: [reply('swipe', 'b', nothing)], sending: above }));
    expect(swiping.map((row) => [row.message?.message, row.sending])).toEqual([
        ['a', null],
        [undefined, 'Wait'],
        ['b', null],
    ]);
});

test('the reply at the end has text once more than reasoning shows', () => {
    const at = (type: string, more: Partial<RunningReply>, ids = ['a', 'b']) =>
        replyAtEnd(shown(ids, { replies: [reply(type, 'b', more)] }));
    expect(at('normal', { text: null })).toMatchObject({ above: 2, hasText: false });
    expect(at('normal', { text: data(''), reasoning: data('Hm') })).toMatchObject({ hasText: false });
    expect(at('normal', {})).toMatchObject({ hasText: true });
    expect(at('swipe', { text: null })).toMatchObject({ above: 1, hasText: false });
    expect(at('continue', { text: data('text of b') })).toMatchObject({ above: 1, hasText: false });
    expect(at('continue', { text: data('text of b and more') })).toMatchObject({ hasText: true });
    expect(at('normal', { error: data('No model') })).toBeNull();
    expect(at('normal', { into: 'c' }, ['a', 'b', 'c', 'd'])).toBeNull();
    expect(at('normal', { into: 'c' }, ['a', 'b', 'c'])).toMatchObject({ above: 2, hasText: true });
});

test('another version stands in the same place', () => {
    const make = rowMaker();
    const first = make(shown(['a', 'b']));
    const swiped = make(shown(['a', 'c']));
    expect(swiped.map((row) => row.key)).toEqual(first.map((row) => row.key));
});

test('a reply in place of a message hides it and what is below, until it fails', () => {
    const make = rowMaker();
    const replacing = make(shown(['a', 'b', 'c'], { replies: [reply('swipe', 'b')] }));
    expect(replacing.map((row) => row.message?.message)).toEqual(['a', 'b']);
    expect(replacing[1]!.reply?.type).toBe('swipe');
    const failed = make(shown(['a', 'b', 'c'], { replies: [reply('swipe', 'b', { error: data('No model') })] }));
    expect(failed.map((row) => [row.message?.message, row.reply?.error])).toEqual([
        ['a', undefined],
        ['b', 'No model'],
        ['c', undefined],
    ]);
});

test('a reply written on another line of the chat is not shown', () => {
    const rows = rowMaker()(shown(['a', 'b'], { replies: [reply('normal', 'elsewhere', { here: false })] }));
    expect(rows.every((row) => row.reply === null)).toBe(true);
});

test('a reply under the start gives its place to the message it is stored as', () => {
    const make = rowMaker();
    const writing = make(shown([], { replies: [reply('normal', null)] }));
    const stored = make(shown(['a'], { replies: [reply('normal', null)] }));
    expect(writing.map((row) => row.reply?.text)).toEqual(['so far']);
    expect(stored.map((row) => [row.key, row.message?.message, row.reply])).toEqual([[writing[0]!.key, 'a', null]]);
});

test('messages are numbered once the line is known up to its start', () => {
    const make = rowMaker();
    expect(make(shown(['b', 'c'], { isWhole: false })).map((row) => row.number)).toEqual([null, null]);
    expect(make(shown(['a', 'b', 'c'])).map((row) => row.number)).toEqual([1, 2, 3]);
});

test('messages loaded above leave the keys of those below', () => {
    const make = rowMaker();
    const part = make(shown(['b', 'c'], { isWhole: false }));
    const whole = make(shown(['a', 'b', 'c']));
    expect(whole.slice(1).map((row) => row.key)).toEqual(part.map((row) => row.key));
});
