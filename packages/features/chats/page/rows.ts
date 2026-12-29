import { untrack } from 'solid-js';
import type { Data } from '@st/protocol/text';
import type { Message } from '../protocol.ts';
import type { RunningReply } from './ports.ts';

/** What stands at one place of the line. `key` names the place: it stays while a swipe or a stored reply takes it. */
export type Row = {
    readonly key: string;
    /** The stored message; with `reply`, the one it adds to or stands in place of. */
    readonly message: Message | null;
    readonly reply: RunningReply | null;
    /** A message of the user's that isn't stored yet. */
    readonly sending: Data | null;
    /** The version the user writes here, with nothing else at the place. */
    readonly writing: Written | null;
};

/**
 * Another version of `beside` that the user writes in its place: it is stored, beside the others, once it is done.
 * Until then only this page has it, and its line ends there.
 */
export type Written = { readonly beside: Message };

/** A message of the user's that isn't stored yet. `isUnderReply`: it goes below the reply at the end, not above. */
export type Unstored = { readonly text: Data; readonly isUnderReply: boolean };

export type Shown = {
    at: string | null;
    messages: readonly Message[];
    isWhole: boolean;
    replies: readonly RunningReply[];
    /** The first sent first. */
    sending: readonly Unstored[];
    /** At the end, under `messages`. */
    writing?: Written | null;
};

/** Whether a row shows the reply's own text: it is being written, or was and couldn't be stored. */
export const isTextShown = (reply: RunningReply | null): reply is RunningReply =>
    reply !== null && (reply.error === null || reply.unsaved);

const REPLACING = new Set(['swipe', 'regenerate', 'continue']);

// From the end, where a reply mostly goes. Not tracked: a message never gets another id.
const indexOf = (messages: readonly Message[], id: string): number =>
    untrack(() => messages.findLastIndex(({ message }) => message === id));

/**
 * Where a reply goes in the line: the number of messages shown above it. null: not in what is shown, which the tab may
 * have left since the reply was told of. One in place of an earlier message that another tab asked for isn't in it
 * either: only that tab's line ends there then, and this one keeps what follows the message.
 */
export const placeOf = (
    { at, messages }: Pick<Shown, 'at' | 'messages'>,
    { after, into, type, here }: RunningReply,
): number | null => {
    const stored = into === null ? -1 : indexOf(messages, into);
    if (stored !== -1) return stored;
    const replaces = REPLACING.has(type);
    const end = replaces ? messages.length - 1 : messages.length;
    if (after === null) return at === null ? Math.max(0, end) : null;
    const index = indexOf(messages, after);
    if (index === -1) return null;
    if (replaces) return here || index === messages.length - 1 ? index : null;
    return index + 1 === messages.length ? end : null;
};

/**
 * The reply at the end of the line that isn't stored, if any: the number of messages above it, and whether the user has seen
 * text of it, reasoning aside.
 */
export function replyAtEnd(
    shown: Pick<Shown, 'at' | 'messages' | 'replies'>,
): { reply: RunningReply; above: number; hasText: boolean } | null {
    const { messages } = shown;
    for (const reply of shown.replies) {
        const above = isTextShown(reply) ? placeOf(shown, reply) : null;
        if (above === null || (reply.into !== null && above < messages.length - 1)) continue;
        const before = reply.type === 'continue' ? (messages[above]?.text ?? '') : '';
        const now = reply.text ?? '';
        return { reply, above, hasText: now.trim() !== '' && now !== before };
    }
    return null;
}

type Place = Omit<Row, 'key'>;

/**
 * What stands at the places from `from` on, and the first place a reply has a part in: those before it hold their
 * stored message and nothing else.
 */
function placesOf(
    shown: Shown,
    from: (firstWithReply: number) => number,
): { places: Place[]; from: number; first: number } {
    const { messages, sending } = shown;
    const placed = shown.replies.flatMap((reply) => {
        const above = placeOf(shown, reply);
        if (above === null) return [];
        const isStored = messages[above]?.message != null && messages[above].message === reply.into;
        return [{ reply, above, isStored, isUnder: !isStored && !REPLACING.has(reply.type) }];
    });
    const replacing = placed.find(({ reply, isStored, isUnder }) => !isStored && !isUnder && isTextShown(reply));
    const end = replacing?.above ?? messages.length;
    // A failed reply leaves the message it was to replace.
    const at = new Map(
        placed
            .filter(({ reply, isStored, isUnder }) => isStored || (!isUnder && !isTextShown(reply)))
            .map(({ reply, above }) => [above, reply]),
    );
    const first = Math.min(end, ...at.keys());
    const start = Math.min(from(first), first);
    const places: Place[] = [];
    const none = { reply: null, sending: null, writing: null };
    for (let i = start; i < end; i++) places.push({ ...none, message: messages[i]!, reply: at.get(i) ?? null });
    const pushSending = (isUnderReply: boolean) => {
        for (const each of sending)
            if (each.isUnderReply === isUnderReply) places.push({ ...none, message: null, sending: each.text });
    };
    pushSending(false);
    if (replacing) places.push({ ...none, message: messages[replacing.above] ?? null, reply: replacing.reply });
    else for (const { reply, isUnder } of placed) if (isUnder) places.push({ ...none, message: null, reply });
    pushSending(true);
    if (shown.writing != null) places.push({ ...none, message: null, writing: shown.writing });
    return { places, from: start, first };
}

/**
 * Makes the rows of what a page shows, one time after another, keeping the keys of places that stay, and each row that
 * says the same.
 *
 * A time costs what changed since the one before: the rows of the messages both begin with, up to the first place a
 * reply has or had a part in, are the ones made before, and only those after them are made. Looking for where the
 * two lists of messages part is all that is done for each message.
 */
export function rowMaker(): (shown: Shown) => Row[] {
    const byMessage = new Map<string, string>();
    const byAbove = new Map<string, string>();
    // As made the time before: the rows in order, and where each one's key is.
    let list: Row[] = [];
    const indexOfKey = new Map<string, number>();
    let before: { messages: readonly Message[]; isWhole: boolean; first: number } | null = null;
    let made = 0;
    return (shown) => {
        const { messages } = shown;
        const last = before;
        const { places, from, first } = placesOf(shown, (firstNow) => {
            if (last === null || last.isWhole !== shown.isWhole) return 0;
            const most = Math.min(firstNow, last.first, messages.length, last.messages.length, list.length);
            let same = 0;
            while (same < most && messages[same] === last.messages[same]) same++;
            return same;
        });
        before = { messages, isWhole: shown.isWhole, first };
        const were = list.slice(from);
        for (const { key } of were) {
            indexOfKey.delete(key);
        }
        const wereByKey = new Map(were.map((row) => [row.key, row]));
        const used = new Set<string>();
        // A key of the rows kept is taken; `indexOfKey` holds only those by now.
        const isFree = (key: string) => !used.has(key) && !indexOfKey.has(key);
        const keyOf = (message: string | null, above: string | null) => {
            const known = [
                message === null ? undefined : byMessage.get(message),
                above === null ? undefined : byAbove.get(above),
            ];
            let key = known.find((each) => each !== undefined && isFree(each));
            if (key === undefined) {
                made++;
                key = `place-${made}`;
            }
            used.add(key);
            if (message !== null) byMessage.set(message, key);
            if (above !== null) byAbove.set(above, key);
            return key;
        };
        const next = list.slice(0, from);
        let above: string | null = shown.isWhole ? 'start' : null;
        if (from > 0) {
            const kept = next[from - 1]!;
            above = untrack(() => kept.message?.message ?? null) ?? `under ${kept.key}`;
        }
        for (const place of places) {
            const id = untrack(() => place.message?.message ?? null);
            const key = keyOf(id, above);
            const unstored = `under ${key}`;
            // What stands under it stays there once it is stored.
            const below = byAbove.get(unstored);
            if (id !== null && below !== undefined && !byAbove.has(id)) byAbove.set(id, below);
            above = id ?? unstored;
            const was = wereByKey.get(key);
            const isSame =
                was?.message === place.message &&
                was.reply === place.reply &&
                was.sending === place.sending &&
                was.writing === place.writing;
            const row = isSame ? was : { ...place, key };
            indexOfKey.set(key, next.length);
            next.push(row);
        }
        list = next;
        return [...next];
    };
}
