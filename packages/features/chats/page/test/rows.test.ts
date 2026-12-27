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

// The rows as made without anything of the time before but the keys: every place anew, each time.
function plainMaker(): (
    shown: Shown,
) => { key: string; message: Message | null; reply: RunningReply | null; sending: unknown }[] {
    const REPLACING = new Set(['swipe', 'regenerate', 'continue']);
    const isTextShown = (each: RunningReply) => each.error === null || each.unsaved;
    const byMessage = new Map<string, string>();
    const byAbove = new Map<string, string>();
    let made = 0;
    return ({ at, messages, isWhole, replies, sending }) => {
        const indexOf = (id: string) => messages.findLastIndex((each) => each.message === id);
        const placeOf = ({ after, into, type, here }: RunningReply): number | null => {
            const stored = into === null ? -1 : indexOf(into);
            if (stored !== -1) return stored;
            const replaces = REPLACING.has(type);
            const end = replaces ? messages.length - 1 : messages.length;
            if (after === null) return at === null ? Math.max(0, end) : null;
            const index = indexOf(after);
            if (index === -1) return null;
            if (replaces) return here || index === messages.length - 1 ? index : null;
            return index + 1 === messages.length ? end : null;
        };
        const placed = replies.flatMap((each) => {
            const above = placeOf(each);
            if (above === null) return [];
            const isStored = messages[above]?.message != null && messages[above].message === each.into;
            return [{ reply: each, above, isStored, isUnder: !isStored && !REPLACING.has(each.type) }];
        });
        const replacing = placed.find((each) => !each.isStored && !each.isUnder && isTextShown(each.reply));
        const at_ = new Map(
            placed
                .filter((each) => each.isStored || (!each.isUnder && !isTextShown(each.reply)))
                .map((each) => [each.above, each.reply]),
        );
        const places = messages.slice(0, replacing?.above ?? messages.length).map((each, i) => ({
            message: each as Message | null,
            reply: at_.get(i) ?? null,
            sending: null as unknown,
        }));
        const push = (isUnderReply: boolean) => {
            for (const each of sending)
                if (each.isUnderReply === isUnderReply) places.push({ message: null, reply: null, sending: each.text });
        };
        push(false);
        if (replacing)
            places.push({ message: messages[replacing.above] ?? null, reply: replacing.reply, sending: null });
        else
            for (const each of placed)
                if (each.isUnder) places.push({ message: null, reply: each.reply, sending: null });
        push(true);
        const used = new Set<string>();
        let above = isWhole ? 'start' : null;
        return places.map((place) => {
            const id = place.message?.message ?? null;
            let key = [
                id === null ? undefined : byMessage.get(id),
                above === null ? undefined : byAbove.get(above),
            ].find((each) => each !== undefined && !used.has(each));
            key ??= `place-${++made}`;
            used.add(key);
            if (id !== null) byMessage.set(id, key);
            if (above !== null) byAbove.set(above, key);
            const below = byAbove.get(`under ${key}`);
            if (id !== null && below !== undefined && !byAbove.has(id)) byAbove.set(id, below);
            above = id ?? `under ${key}`;
            return { ...place, key };
        });
    };
}

test('rows made from those of the time before are the rows made anew, whatever changed', () => {
    let seed = 7;
    const random = (below: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % below;
    };
    const [make, plain] = [rowMaker(), plainMaker()];
    let messages: Message[] = [];
    let replies: RunningReply[] = [];
    let sending: Shown['sending'] = [];
    let isWhole = true;
    let ids = 0;
    for (let step = 0; step < 600; step++) {
        const lastId = messages.at(-1)?.message ?? null;
        const anyId = messages.length === 0 ? null : messages[random(messages.length)]!.message;
        const act = random(13);
        if (act <= 2) messages = [...messages, message(`m${++ids}`)];
        else if (act === 3 && messages.length > 0)
            messages = [...messages.slice(0, -1), message(lastId, { index: 1, count: 2 })];
        else if (act === 4) messages = messages.slice(0, -1);
        else if (act === 5) messages = [message(`m${++ids}`), ...messages];
        else if (act === 6) replies = [reply('normal', lastId, { id: `r${step}` })];
        else if (act === 7)
            replies = [
                reply(['swipe', 'regenerate', 'continue'][random(3)]!, anyId, {
                    id: `r${step}`,
                    here: random(2) === 0,
                }),
            ];
        else if (act === 8 && replies.length > 0) {
            const stored = message(`m${++ids}`);
            messages = [...messages, stored];
            replies = replies.map((each) => ({ ...each, into: stored.message }));
        } else if (act === 9 && replies.length > 0)
            replies = replies.map((each) => ({
                ...each,
                error: data('failed') as RunningReply['error'],
                unsaved: random(2) === 0,
            }));
        else if (act === 10) replies = [];
        else if (act === 11) sending = sending.length > 0 ? [] : [{ text: data('Hi'), isUnderReply: random(2) === 0 }];
        else if (act === 12 && random(4) === 0) isWhole = !isWhole;
        const now: Shown = {
            at: random(9) === 0 ? null : (messages.at(-1)?.message ?? null),
            messages,
            isWhole,
            replies,
            sending,
        };
        const rows = make(now).map(({ key, message: of, reply: by, sending: text }) => ({
            key,
            message: of,
            reply: by,
            sending: text,
        }));
        expect(rows, `step ${step}`).toEqual(plain(now));
    }
});

test('a reply at the end leaves the rows above it the ones they were', () => {
    const make = rowMaker();
    const line = shown(['a', 'b', 'c']);
    const before = make(line);
    const during = make({ ...line, replies: [reply('normal', 'c')] });
    expect(during.slice(0, 3).map((row, at) => row === before[at])).toEqual([true, true, true]);
    expect(during).toHaveLength(4);
    const after = make({ ...line, messages: [...line.messages, message('d')], at: 'd' });
    expect(after.slice(0, 3).map((row, at) => row === before[at])).toEqual([true, true, true]);
    expect(after[3]!.key).toBe(during[3]!.key);
});
