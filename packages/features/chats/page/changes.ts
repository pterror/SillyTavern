import { createMemo, createSignal, untrack } from 'solid-js';
import type { ActionResult, AppClient } from '@st/page/app';
import type { Text } from '@st/protocol/text';
import { OUTSIDE_MEDIA } from '../protocol.ts';
import type { Change, Message } from '../protocol.ts';
import type { ChatLine } from './line.ts';
import type { StateQuestions, Way } from './questions.ts';

/** What one state changes under one key. `at`: its message; null for the start. */
export type Place = { readonly at: string | null; readonly key: string };

const idOf = ({ at, key }: Place) => `${at ?? 'start'} ${key}`;
const placeOf = (id: string): Place => {
    const [at, key] = [id.slice(0, id.indexOf(' ')), id.slice(id.indexOf(' ') + 1)];
    return { at: at === 'start' ? null : at, key };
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
    offerUndo: (about: Text, run: () => Promise<unknown>) => void;
    questions: StateQuestions;
}) {
    const { client, line, done } = options;
    const byPlace = createMemo(() => new Map((line.changes() ?? []).map((change) => [idOf(change), change])));
    // Begun here, and not stored before something is written.
    const [begun, setBegun] = createSignal<ReadonlyMap<string, unknown>>(new Map());
    // Not stored before the user says which lines they are for.
    const [undecided, setUndecided] = createSignal<ReadonlyMap<string, { readonly value: unknown }>>(new Map());
    const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());

    /** What applies under the key just before the state. */
    const valueAbove = ({ at, key }: Place): unknown => {
        const all = (line.changes() ?? []).filter((change) => change.key === key);
        return all[all.findIndex((change) => change.at === at) - 1]?.value;
    };
    const hold = ({ at, key }: Place, value: unknown, way: Way) => {
        const change = value === undefined ? { unset: [key] } : { set: { [key]: value } };
        return client.send('chats.hold', { history: line.history, at, ...change, ...way });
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

    const applying = createMemo((): readonly string[] => {
        const last = new Map((line.changes() ?? []).map((change) => [change.key, change]));
        return [...last.values()].filter(({ value }) => value !== undefined).map(idOf);
    });
    const outsideFrom = createMemo(() => {
        const own = (line.changes() ?? []).filter(({ key }) => key === OUTSIDE_MEDIA);
        if (own.length === 0) return null;
        const said = new Map(own.map(({ at, value }) => [at, value === true]));
        let loads = said.get(null) ?? false;
        const from = new Map<string | null, boolean>();
        for (const { message } of line.messages()) {
            loads = said.get(message) ?? loads;
            from.set(message, loads);
        }
        return { from, atEnd: loads };
    });

    return {
        /** By id, those of a state, the ones begun here last. */
        at: (at: string | null): readonly string[] => {
            const stored = [...byPlace().values()].filter((change) => change.at === at).map(idOf);
            const own = [...begun().keys()].filter((id) => placeOf(id).at === at && !byPlace().has(id));
            return [...stored, ...own];
        },
        placeOf,
        valueOf: (id: string): unknown => {
            const chosen = undecided().get(id);
            if (chosen !== undefined) return chosen.value;
            return byPlace().has(id) ? byPlace().get(id)!.value : begun().get(id);
        },
        above: (id: string) => valueAbove(placeOf(id)),
        /** By id, what applies at the end of the line, wherever it was set. */
        applying,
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
            if (!isStored && value === undefined) {
                setBegun((now) => without(now, id));
                return;
            }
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
                    send: (way) => hold(place, value, way),
                    made() {
                        const now = { at: stateNow(), key: place.key };
                        dropped();
                        setBegun((all) => without(all, id));
                        if (untrack(opened).has(id)) setOpen(idOf(now), true);
                        options.offerUndo(about, () => done(hold(now, before, { how: 'inPlace' })));
                    },
                    dropped,
                });
            } catch (error) {
                dropped();
                throw error;
            }
        },
        /** Whether what other sites hold loads in the message, or without one at the end of the line. */
        loadsOutside: (message?: Message): boolean => {
            const known = outsideFrom();
            if (known === null) return false;
            return message === undefined ? known.atEnd : (known.from.get(message.message) ?? false);
        },
    };
}

export type LineChanges = ReturnType<typeof lineChanges>;
