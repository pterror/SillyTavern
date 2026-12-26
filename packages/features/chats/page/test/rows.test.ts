import { data } from '@st/protocol/test-data';
import { expect, test } from 'vite-plus/test';
import type { Message } from '../../protocol.ts';
import type { RunningReply } from '../ports.ts';
import { rowMaker } from '../rows.ts';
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
    unsaved: false,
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

test('a reply in place of an earlier message that another tab asked for leaves the line as it is', () => {
    const elsewhere = { here: false };
    const earlier = rowMaker()(shown(['a', 'b', 'c'], { replies: [reply('swipe', 'b', elsewhere)] }));
    expect(earlier.map((row) => [row.message?.message, row.reply])).toEqual([
        ['a', null],
        ['b', null],
        ['c', null],
    ]);
    const last = rowMaker()(shown(['a', 'b', 'c'], { replies: [reply('swipe', 'c', elsewhere)] }));
    expect(last[2]!.reply?.type).toBe('swipe');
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

test('a row that says the same is the same', () => {
    const make = rowMaker();
    const line = shown(['a', 'b']);
    const before = make(line);
    const replying = make({ ...line, replies: [reply('continue', 'b')] });
    expect(replying[0]).toBe(before[0]);
    expect(replying[1]).toMatchObject({ key: before[1]!.key, reply: { type: 'continue' } });
});

test('messages loaded above leave the keys of those below', () => {
    const make = rowMaker();
    const part = make(shown(['b', 'c'], { isWhole: false }));
    const whole = make(shown(['a', 'b', 'c']));
    expect(whole.slice(1).map((row) => row.key)).toEqual(part.map((row) => row.key));
});
