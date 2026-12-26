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
    /** Its place in the line, from 1; null while messages above are still loading. */
    readonly number: number | null;
    readonly isNewest: boolean;
};

/** A message of the user's that isn't stored yet. `isUnderReply`: it goes below the reply at the end, not above. */
export type Unstored = { readonly text: Data; readonly isUnderReply: boolean };

export type Shown = {
    at: string | null;
    messages: readonly Message[];
    isWhole: boolean;
    replies: readonly RunningReply[];
    /** The first sent first. */
    sending: readonly Unstored[];
};

/** Whether a row shows the reply's own text: it is being written, or was and couldn't be stored. */
export const isTextShown = (reply: RunningReply | null): reply is RunningReply =>
    reply !== null && (reply.error === null || reply.unsaved);

const REPLACING = new Set(['swipe', 'regenerate', 'continue']);

/**
 * Where a reply goes in the line: the number of messages shown above it. null: not in what is shown, which the tab may
 * have left since the reply was told of.
 */
export const placeOf = (
    { at, messages }: Pick<Shown, 'at' | 'messages'>,
    { after, into, type }: RunningReply,
): number | null => {
    const stored = into === null ? -1 : messages.findIndex((message) => message.message === into);
    if (stored !== -1) return stored;
    const replaces = REPLACING.has(type);
    const end = replaces ? messages.length - 1 : messages.length;
    if (after === null) return at === null ? Math.max(0, end) : null;
    const index = messages.findIndex((message) => message.message === after);
    if (index === -1) return null;
    if (replaces) return index;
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

type Place = Omit<Row, 'key' | 'number' | 'isNewest'>;

function placesOf(shown: Shown): Place[] {
    const { messages, sending } = shown;
    const placed = shown.replies.flatMap((reply) => {
        const above = placeOf(shown, reply);
        if (above === null) return [];
        const isStored = messages[above]?.message != null && messages[above].message === reply.into;
        return [{ reply, above, isStored, isUnder: !isStored && !REPLACING.has(reply.type) }];
    });
    const replacing = placed.find(({ reply, isStored, isUnder }) => !isStored && !isUnder && isTextShown(reply));
    const stored = messages.slice(0, replacing?.above ?? messages.length);
    // A failed reply leaves the message it was to replace.
    const at = new Map(
        placed
            .filter(({ reply, isStored, isUnder }) => isStored || (!isUnder && !isTextShown(reply)))
            .map(({ reply, above }) => [above, reply]),
    );
    const places: Place[] = stored.map((message, i) => ({ message, reply: at.get(i) ?? null, sending: null }));
    const pushSending = (isUnderReply: boolean) => {
        for (const each of sending)
            if (each.isUnderReply === isUnderReply) places.push({ message: null, reply: null, sending: each.text });
    };
    pushSending(false);
    if (replacing) places.push({ message: messages[replacing.above] ?? null, reply: replacing.reply, sending: null });
    else for (const { reply, isUnder } of placed) if (isUnder) places.push({ message: null, reply, sending: null });
    pushSending(true);
    return places;
}

/** Makes the rows of what a page shows, one time after another, keeping the keys of places that stay. */
export function rowMaker(): (shown: Shown) => Row[] {
    const byMessage = new Map<string, string>();
    const byAbove = new Map<string, string>();
    let made = 0;
    return (shown) => {
        const used = new Set<string>();
        const keyOf = (message: string | null, above: string | null) => {
            const known = [
                message === null ? undefined : byMessage.get(message),
                above === null ? undefined : byAbove.get(above),
            ];
            let key = known.find((each) => each !== undefined && !used.has(each));
            if (key === undefined) {
                made++;
                key = `place-${made}`;
            }
            used.add(key);
            if (message !== null) byMessage.set(message, key);
            if (above !== null) byAbove.set(above, key);
            return key;
        };
        const places = placesOf(shown);
        let above = shown.isWhole ? 'start' : null;
        return places.map((place, at) => {
            const id = place.message?.message ?? null;
            const key = keyOf(id, above);
            const unstored = `under ${key}`;
            // What stands under it stays there once it is stored.
            const below = byAbove.get(unstored);
            if (id !== null && below !== undefined && !byAbove.has(id)) byAbove.set(id, below);
            above = id ?? unstored;
            return {
                ...place,
                key,
                number: shown.isWhole ? at + 1 : null,
                isNewest: at === places.length - 1,
            };
        });
    };
}
