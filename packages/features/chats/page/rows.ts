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

export type Shown = {
    at: string | null;
    messages: readonly Message[];
    isWhole: boolean;
    replies: readonly RunningReply[];
    /** Messages of the user's that aren't stored yet, the first sent first. */
    sending: readonly Data[];
};

const REPLACING = new Set(['swipe', 'regenerate', 'continue']);

/**
 * Where a reply goes in the line: the number of messages shown above it. null: not in what is shown, which the tab may
 * have left since the reply was told of. One this tab asked for at the start is shown at the end until the message it
 * answers is.
 */
export const placeOf = (
    { at, messages }: Pick<Shown, 'at' | 'messages'>,
    { after, type, here }: RunningReply,
): number | null => {
    const replaces = REPLACING.has(type);
    const end = replaces ? messages.length - 1 : messages.length;
    if (after === null) return here || at === null ? Math.max(0, end) : null;
    const index = messages.findIndex((message) => message.message === after);
    if (index === -1) return null;
    if (replaces) return index;
    return index + 1 === messages.length ? end : null;
};

type Place = Omit<Row, 'key' | 'number' | 'isNewest'>;

function placesOf(shown: Shown): Place[] {
    const { messages, sending } = shown;
    const placed = shown.replies.flatMap((reply) => {
        const above = placeOf(shown, reply);
        return above === null ? [] : [{ reply, above, isUnder: !REPLACING.has(reply.type) }];
    });
    const replacing = placed.find(({ reply, isUnder }) => !isUnder && reply.error === null);
    const stored = messages.slice(0, replacing?.above ?? messages.length);
    // A failed reply leaves the message it was to replace.
    const failed = new Map(
        placed
            .filter(({ reply, isUnder }) => !isUnder && reply.error !== null)
            .map(({ reply, above }) => [above, reply]),
    );
    const places: Place[] = stored.map((message, at) => ({ message, reply: failed.get(at) ?? null, sending: null }));
    if (replacing) {
        places.push({ message: messages[replacing.above] ?? null, reply: replacing.reply, sending: null });
        return places;
    }
    for (const each of sending) places.push({ message: null, reply: null, sending: each });
    for (const { reply, isUnder } of placed) if (isUnder) places.push({ message: null, reply, sending: null });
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
            above = id ?? `under ${key}`;
            return {
                ...place,
                key,
                number: shown.isWhole ? at + 1 : null,
                isNewest: at === places.length - 1,
            };
        });
    };
}
