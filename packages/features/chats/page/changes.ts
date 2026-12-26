import { createMemo, createSignal, untrack } from 'solid-js';
import type { ActionResult, AppClient } from '@st/page/app';
import type { Data, Text } from '@st/protocol/text';
import { OUTSIDE_MEDIA, PRESENT } from '../protocol.ts';
import type { About, Change, Changed, Message } from '../protocol.ts';
import { isSameList, keyed } from './keyed.ts';
import type { ChatLine } from './line.ts';
import type { StateQuestions, Way } from './questions.ts';

/** What one state changes under one key. `at`: its message; null for the start. */
export type Place = { readonly at: string | null; readonly key: string };

const NONE: readonly string[] = [];

const stateOf = (at: string | null): string => at ?? 'start';
const idOf = ({ at, key }: Place) => `${stateOf(at)} ${key}`;
const placeOf = (id: string): Place => {
    const [at, key] = [id.slice(0, id.indexOf(' ')), id.slice(id.indexOf(' ') + 1)];
    return { at: at === 'start' ? null : at, key };
};

/** People first, as they are in order. */
const inOrder = (changes: readonly Change[]): Change[] => {
    const orderOf = ({ key, value }: Change) =>
        key.startsWith(PRESENT) ? ((value as { order: number } | undefined)?.order ?? 0) : Number.MAX_VALUE;
    return changes.toSorted((a, b) => orderOf(a) - orderOf(b));
};

const without = <T>(all: ReadonlyMap<string, T>, id: string): ReadonlyMap<string, T> =>
    new Map([...all].filter(([each]) => each !== id));

/**
 * What the states of the line change, whatever it is, and changing it where it is said. A change made here is stored at
 * once; `offerUndo` is told how to take it back.
 */
export function lineChanges(options: {
    client: AppClient;
    line: ChatLine;
    done: (answer: Promise<ActionResult>) => Promise<unknown>;
    offerUndo: (about: Text, run: () => Promise<unknown>, history?: string) => void;
    questions: StateQuestions;
}) {
    const { client, line, done } = options;
    const byPlace = createMemo(() => new Map((line.changes() ?? []).map((change) => [idOf(change), change])));
    // Begun here, and not stored before something is written.
    const [begun, setBegun] = createSignal<ReadonlyMap<string, unknown>>(new Map());
    // Not stored before the user says which lines they are for.
    const [undecided, setUndecided] = createSignal<ReadonlyMap<string, { readonly value: unknown }>>(new Map());
    const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
    const [names, setNames] = createSignal<ReadonlyMap<string, Data>>(new Map());

    const byState = createMemo(() => {
        const ids = new Map<string, string[]>();
        const add = (at: string | null, id: string) => {
            const own = ids.get(stateOf(at));
            if (own === undefined) ids.set(stateOf(at), [id]);
            else own.push(id);
        };
        for (const change of inOrder([...byPlace().values()])) add(change.at, idOf(change));
        for (const id of begun().keys()) if (!byPlace().has(id)) add(placeOf(id).at, id);
        return ids;
    });
    const idsAt = keyed<readonly string[]>(byState, (a = NONE, b = NONE) => isSameList(a, b));

    const depths = createMemo(() => new Map(line.ids().map((message, depth) => [message, depth])));
    // Of a state above those loaded yet, only that it is below the start is known.
    const depthOf = (at: string | null) => (at === null ? -1 : (depths().get(at) ?? -0.5));
    /** What applies from the state on: by key, the change that says so. */
    const heldAt = (at: string | null): Change[] => {
        const depth = depthOf(at);
        const reached = (line.changes() ?? []).filter((change) => depthOf(change.at) <= depth);
        const last = new Map(reached.map((change) => [change.key, change]));
        return [...last.values()].filter(({ value }) => value !== undefined);
    };
    const valueAt = (at: string | null, key: string): unknown => heldAt(at).find((change) => change.key === key)?.value;
    /** What applies under the key just before the state. */
    const valueAbove = (place: Place): unknown => {
        const all = (line.changes() ?? []).filter((change) => change.key === place.key);
        const own = all.findIndex((change) => change.at === place.at);
        return own === -1 ? valueAt(place.at, place.key) : all[own - 1]?.value;
    };
    /** Everyone present there, in order. */
    const presentAt = (at: string | null) =>
        heldAt(at)
            .filter(({ key }) => key.startsWith(PRESENT))
            .map(({ key, value }) => ({ key, order: (value as { order: number }).order }))
            .toSorted((a, b) => a.order - b.order);
    /**
     * What stores the value at the state. Who comes before somebody is read off now; `order` may be any number, as only
     * which others have a lower one counts.
     */
    const holding = ({ at: here, key }: Place, value: unknown) => {
        if (key.startsWith(PRESENT)) {
            const character = key.slice(PRESENT.length);
            if (value === undefined)
                return (where: { history: string; at: string | null } & Way) =>
                    client.send('chats.leave', { ...where, character });
            const { order, muted = false } = value as { order?: number; muted?: boolean };
            const place =
                order === undefined
                    ? {}
                    : { place: presentAt(here).filter((other) => other.key !== key && other.order < order).length };
            return (where: { history: string; at: string | null } & Way) =>
                client.send('chats.join', { ...where, character, muted, ...place });
        }
        const change = value === undefined ? { unset: [key] } : { set: { [key]: value } };
        return (where: { history: string; at: string | null } & Way) =>
            client.send('chats.hold', { ...where, ...change });
    };
    /** Tells which message stands where `at` does now: a change to one line only puts another there. */
    const stays = (at: string | null) => {
        const messages = untrack(line.messages);
        // From the end, because messages above may still be loading.
        const fromEnd = messages.findIndex(({ message }) => message === at) - messages.length;
        return () => (at === null ? null : (untrack(line.messages).at(fromEnd)?.message ?? at));
    };
    const setOpen = (id: string, isOpen: boolean) => {
        setOpened((now) => new Set([...[...now].filter((each) => each !== id), ...(isOpen ? [id] : [])]));
    };

    const outsideFrom = createMemo(() => {
        const own = (line.changes() ?? []).filter(({ key }) => key === OUTSIDE_MEDIA);
        if (own.length === 0) return null;
        const said = new Map(own.map(({ at, value }) => [at, value === true]));
        let loads = said.get(null) ?? false;
        const from = new Map<string, boolean>();
        for (const message of line.ids()) {
            loads = said.get(message) ?? loads;
            from.set(stateOf(message), loads);
        }
        return { from, atEnd: loads };
    });
    const loadsFrom = keyed(() => outsideFrom()?.from ?? new Map<string, boolean>());
    const loadsAtEnd = createMemo(() => outsideFrom()?.atEnd ?? false);

    return {
        /** By id, those of a state, the ones begun here last. */
        at: (at: string | null): readonly string[] => idsAt(stateOf(at)) ?? NONE,
        idOf,
        placeOf,
        valueOf: (id: string): unknown => {
            const chosen = undecided().get(id);
            if (chosen !== undefined) return chosen.value;
            return byPlace().has(id) ? byPlace().get(id)!.value : begun().get(id);
        },
        above: (id: string) => valueAbove(placeOf(id)),
        /** What applies under the key from the state on; undefined for nothing. */
        valueAt,
        presentAt,
        /** What takes somebody with `order` past who is next to them there; null without anybody on that side. */
        orderPast({ at, key }: Place, order: number, side: 'earlier' | 'later'): number | null {
            const others = presentAt(at).filter((other) => other.key !== key);
            // Between its neighbors' numbers; the server gives everyone whole ones.
            const past =
                side === 'earlier'
                    ? others.findLast((other) => other.order < order)
                    : others.find((other) => other.order > order);
            return past === undefined ? null : past.order + (side === 'earlier' ? -0.5 : 0.5);
        },
        about: (key: string): About | undefined => {
            const name = names().get(key);
            return line.about(key) ?? (name === undefined ? undefined : { name, isGone: false });
        },
        /** Tells what a key is about before anything is stored under it. */
        named(key: string, name: Data) {
            setNames((now) => new Map(now).set(key, name));
        },
        /** By id, what applies from the state on, wherever it was set. */
        applying: (at: string | null): readonly string[] => inOrder(heldAt(at)).map(idOf),
        isOpen: (id: string) => opened().has(id),
        setOpen,
        /** Shows a new one, open, which is stored with the first change to it. */
        begin(place: Place, value: unknown) {
            const id = idOf(place);
            setBegun((now) => new Map(now).set(id, value));
            setOpen(id, true);
        },
        /**
         * `value` undefined: from there on, nothing under the key applies. Resolves once it is stored, or once the user
         * is asked whether it is for other lines too.
         */
        async set(place: Place, value: unknown, about: Text) {
            const id = idOf(place);
            const isStored = untrack(byPlace).has(id);
            const before = untrack(() => (isStored ? byPlace().get(id)!.value : valueAbove(place)));
            if (!isStored && value === undefined && before === undefined) {
                setBegun((now) => without(now, id));
                return;
            }
            const { history } = line;
            const [send, takeBack] = untrack(() => [holding(place, value), holding(place, before)] as const);
            const stateNow = stays(place.at);
            const own = { value };
            const dropped = () => {
                // A newer value may have taken its place.
                setUndecided((now) => (now.get(id) === own ? without(now, id) : now));
            };
            if (value !== undefined) setUndecided((now) => new Map(now).set(id, own));
            try {
                await options.questions.change({
                    at: place.at,
                    send: (way) => send({ history, at: place.at, ...way }),
                    made(outcome: Changed) {
                        const now = { at: stateNow(), key: place.key };
                        dropped();
                        setBegun((all) => without(all, id));
                        if (untrack(opened).has(id)) setOpen(idOf(now), true);
                        // A change at a start may have taken the tab, and no other line, to another start.
                        const { history: there = history } = outcome;
                        const how = there === history ? 'inPlace' : 'beside';
                        const undo = () => done(takeBack({ history: there, at: now.at, how }));
                        options.offerUndo(about, undo, there);
                    },
                    dropped,
                });
            } catch (error) {
                dropped();
                throw error;
            }
        },
        /** Whether what other sites hold loads in the message, or without one at the end of the line. */
        loadsOutside: (message?: Message): boolean =>
            message === undefined ? loadsAtEnd() : (loadsFrom(stateOf(message.message)) ?? false),
    };
}

export type LineChanges = ReturnType<typeof lineChanges>;
