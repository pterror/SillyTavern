import * as v from 'valibot';
import { actions, COUNTS_VIEW, EDITS_VIEW, LIST_VIEW, MATCHES_VIEW, VIEWS, greetingPart } from './protocol.ts';
import type { AddOutcome, CardView, EditsView, GreetingOp, Item, ListView, Target, Authorship } from './protocol.ts';
import { contextKey, defineFeature, entity, patch, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, User, ViewContext } from '@st/server-ui';
import { openEdit, sharedDocuments, textStepOf } from '@st/server-ui/documents';
import type { DocumentPorts, History, ReverseReason } from '@st/server-ui/documents';
import type { DraftChange } from '@st/protocol/documents';
import type { Data } from '@st/protocol/text';
import type { NameValues } from '@st/protocol/voice';

export type Swipe = {
    /** Node id; for an unstored card greeting, the id the page assigns. */
    id: string;
    nodeId: string | null;
    /** Card greeting this is (for a stored opening, the greeting it links to). */
    greeting: { character: string; id: number } | null;
    text: string;
    name: string;
    isUser: boolean;
    isSystem: boolean;
    date: number | null;
    /** Name macro values used by the text. */
    macros?: NameValues;
    authorship?: Authorship | null;
};

/** `ids[k]` is the id of `greetings[k]`. */
export type ListedCard = { character: string; ids: number[]; greetings: string[]; defaultPosition: number | null };

export type Listed = {
    swipes: Swipe[];
    current: number | null;
    /** Every card with a greeting among the swipes. */
    cards: ListedCard[];
    /** Card new greetings are added to. */
    addsTo: string | null;
    /**
     * The open chat's openings when the list is of a card the chat offers, else null. `nodeId` is null for a card
     * greeting no stored opening holds.
     */
    firstMessageSwipes: { nodeId: string | null; greeting: { character: string; id: number } | null }[] | null;
};

/** What counts the tokens of a tab's texts, as the server's own code has it: compared by its JSON. */
export type TokenizerState = object;

export type Ports = {
    list(context: ViewContext, target: Target): Promise<Listed | null>;
    hash(text: string): number;
    // `context`: the tab whose settings configure the tokenizer.
    counts: {
        /** What counts for the tab now; null without a connection. */
        tokenizer(context: ViewContext): Promise<TokenizerState | null>;
        stored(context: ViewContext, tokenizer: TokenizerState, texts: string[]): Promise<(number | null)[]>;
        count(
            context: ViewContext,
            tokenizer: TokenizerState,
            texts: string[],
            each: (index: number, count: number | null) => boolean,
        ): Promise<void>;
        /** Another number once counts made before may be only estimates. */
        recoveries(): number;
    };
    match(query: string, texts: string[]): (number[] | null)[];
    greeting(
        context: ActionContext,
        character: string,
        op: GreetingChange,
    ): Promise<
        // `id`: the added greeting's.
        { ok: true; id?: number } | { ok: false; reason: string; same?: { id: number; position: number } }
    >;
    move(
        context: ActionContext,
        nodeId: string,
        insertAt: { after: string } | { first: true },
    ): Promise<{ ok: true } | { ok: false; reason: string }>;
    // A card greeting's text as a shared document (`DocumentPorts`), written with history in the card's greeting
    // queue, the tab as the actor (`writeGreeting` in src/endpoints/characters.js, `LibraryEngine.greetingChange`).
    editGreeting(
        context: ActionContext,
        character: string,
        id: number,
        decide: Parameters<DocumentPorts['edit']>[1],
    ): ReturnType<DocumentPorts['edit']>;
    greetingAround(
        user: User,
        character: string,
        id: number,
        to: string,
        from: string,
    ): ReturnType<DocumentPorts['around']>;
    // From `src/draft-merge.js`.
    baseOf(text: string, changes: DraftChange[]): string | null;
    mergeApart(base: string, current: string, saved: string): string | null;
};

const history = v.object({
    undo: v.array(textStepOf(v.string())),
    redo: v.array(textStepOf(v.string())),
    includes: v.record(v.string(), v.string()),
    // Missing in what was stored before editing could be canceled.
    edits: v.optional(v.record(v.string(), openEdit)),
});

const NO_CARD = 'No card to change.';
// Wording of a greeting write's or reversal's refusal, by reason.
const REFUSED: Record<Exclude<ReverseReason, 'nothing'> | 'malformed', string> = {
    missing: 'The character is gone.',
    gone: 'The greeting is gone.',
    malformed: 'The changes don’t fit the text.',
    history: 'That change is no longer in the history.',
    blank: 'That would leave the greeting empty.',
    same: 'That would give the greeting the text of another.',
    changed: 'Changed elsewhere since.',
};

/** A `swipes.greeting` op without `character`, or an add (`swipes.add`). */
export type GreetingChange =
    | (GreetingOp extends infer Op ? (Op extends unknown ? Omit<Op, 'character'> : never) : never)
    | { op: 'add'; text: string };

function newOpenList(target: Target, tokenizer: TokenizerState | null): OpenList {
    const openList: OpenList = {
        target,
        tokenizer,
        query: '',
        isListed: false,
        searched: null,
        items: [],
        current: null,
        cards: new Set(),
        addsTo: null,
        tokenCounts: new Map(),
        textsBeingCounted: new Set(),
        countedAt: 0,
        counting: null,
        nextCount: Promise.resolve(),
        tell: () => {},
    };
    waitForCount(openList);
    return openList;
}

function waitForCount(openList: OpenList) {
    openList.nextCount = new Promise((resolve) => {
        openList.tell = () => {
            resolve();
            waitForCount(openList);
        };
    });
}

type OpenList = {
    target: Target;
    tokenizer: TokenizerState | null;
    query: string;
    /** Whether the page was sent the whole list since it opened it. */
    isListed: boolean;
    /** The query whose matches the page was sent, all of them. */
    searched: string | null;
    items: Item[];
    current: number | null;
    /** Cards the list's greeting ops may change. */
    cards: Set<string>;
    addsTo: string | null;
    tokenCounts: Map<string, number>;
    textsBeingCounted: Set<string>;
    /** `Ports.counts.recoveries` that `tokenCounts` are of. */
    countedAt: number;
    counting: Promise<void> | null;
    nextCount: Promise<void>;
    tell: () => void;
};

const MAX_OPEN_LISTS = 32;
export const FIRST_PART = 40;
const GROWTH = 4;
export const SEARCH_STEP = 200;
const COUNTS_PART_MS = 50;
const SEARCH_PART_MS = 30;

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

const sameTarget = (a: Target, b: Target) => JSON.stringify(a) === JSON.stringify(b);

const sameGreeting = (a: { character: string; id: number } | null, b: { character: string; id: number } | null) =>
    a !== null && b !== null && a.character === b.character && a.id === b.id;

export function cardViewOf(card: ListedCard, hash: (text: string) => number): CardView {
    return {
        character: card.character,
        ids: card.ids,
        greetings: card.greetings,
        hashes: card.greetings.map((text) => hash(text)),
        defaultPosition: card.defaultPosition,
    };
}

export function itemsOf(listed: Listed, hash: (text: string) => number): Item[] {
    const cards = new Map(listed.cards.map((card) => [card.character, card]));
    const cardGreetingRefOf = (greeting: Swipe['greeting']) => {
        const card = greeting === null ? undefined : cards.get(greeting.character);
        const position = card?.ids.indexOf(greeting!.id) ?? -1;
        if (card === undefined || position < 0) return null;
        return { character: card.character, id: greeting!.id, position, hash: hash(card.greetings[position]!) };
    };
    return listed.swipes.map((a, index) => {
        const inChat = listed.firstMessageSwipes?.find((swipe) => sameGreeting(swipe.greeting, a.greeting));
        return {
            id: a.id,
            index,
            text: a.text,
            name: a.name as Data,
            role: a.isSystem ? 'system' : a.isUser ? 'user' : 'assistant',
            date: a.date,
            nodeId: a.nodeId,
            card: cardGreetingRefOf(a.greeting),
            inChat: inChat === undefined ? null : { nodeId: inChat.nodeId },
            macros: a.macros ?? null,
            authorship: a.authorship ?? null,
        };
    });
}

export function swipesFeature(ports: Ports) {
    const openLists = new Map<string, OpenList>();
    const openListOf = (context: ViewContext) => openLists.get(context.session) ?? null;

    const state = sessionState<History<never>>('swipes', history);
    const documents = sharedDocuments<never>({
        baseOf: (text, changes) => ports.baseOf(text, changes),
        mergeApart: (base, current, saved) => ports.mergeApart(base, current, saved),
        isText: () => true,
        read: (session) => state.get(session),
        update: (session, change) =>
            state.set(session, change(state.get(session) ?? { undo: [], redo: [], includes: {} })),
    });
    // The greeting's text, for a card the open list may change; null for any other.
    const greetingOf = (context: ActionContext, character: string, id: number): DocumentPorts | null => {
        if (openListOf(context)?.cards.has(character) !== true) return null;
        return {
            edit: (_part, decide) => ports.editGreeting(context, character, id, decide),
            around: (_part, to, from) => ports.greetingAround(context.user, character, id, to, from),
        };
    };
    const reverse = (
        context: ActionContext,
        { character, id, edit }: { character: string; id: number; edit?: string | undefined },
        from: 'undo' | 'redo',
    ) =>
        documents.inLane(context.session, async (): Promise<ActionResult> => {
            const greeting = greetingOf(context, character, id);
            if (greeting === null) return { rejected: NO_CARD };
            const done = await documents.reverse(context.session, greeting, greetingPart(character, id), from, edit);
            if ('done' in done) return { changed: [EDITS_VIEW], own: [...VIEWS, EDITS_VIEW] };
            if (done.rejected === 'nothing')
                return { rejected: from === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.' };
            return { rejected: REFUSED[done.rejected], changed: done.dropped ? [EDITS_VIEW] : [] };
        });

    const readEdits = async ({ session }: ViewContext): Promise<EditsView> => {
        const now = state.get(session);
        return {
            includes: now?.includes ?? {},
            undo: documents.newestFirst(now?.undo ?? []),
            redo: documents.newestFirst(now?.redo ?? []),
        };
    };

    const empty: ListView = {
        target: null,
        items: [],
        total: 0,
        complete: true,
        current: null,
        cards: [],
        addsTo: null,
        chatOpen: false,
    };

    // Reads the list's rows from the store and caches them on `openList`. Each view calls this itself so store changes
    // mark every view derived from the rows.
    const readRows = async (context: ViewContext, openList: OpenList) => {
        const listed = await ports.list(context, openList.target);
        if (!listed) {
            openList.items = [];
            openList.current = null;
            openList.cards = new Set();
            openList.addsTo = null;
            return null;
        }
        const hash = (text: string) => ports.hash(text);
        // A row's content besides its message (position, card, chat openings, macro scope) depends on the target and the
        // tab's chat, so both go into the entity key.
        const scope = contextKey([openList.target, context.chat?.tree ?? null]);
        const items = itemsOf(listed, hash).map((item) => entity(`swipes.item:${scope}:${item.id}`, item));
        openList.items = items;
        openList.current = listed.current;
        openList.cards = new Set(listed.cards.map((card) => card.character));
        openList.addsTo = listed.addsTo;
        return { listed, items, hash };
    };

    async function* readList(context: ViewContext): AsyncGenerator<ListView, void, undefined> {
        const openList = openListOf(context);
        if (!openList) {
            yield empty;
            return;
        }
        const rows = await readRows(context, openList);
        if (!rows) {
            yield { ...empty, target: openList.target };
            return;
        }
        const { listed, items, hash } = rows;
        const view: ListView = {
            target: openList.target,
            items,
            total: items.length,
            complete: true,
            current: listed.current,
            cards: listed.cards.map((card) => entity(`swipes.card:${card.character}`, cardViewOf(card, hash))),
            addsTo: listed.addsTo,
            chatOpen: listed.firstMessageSwipes !== null,
        };
        // Once the page has the whole list, a part of it would take away rows it shows, one being edited among them.
        for (let size = FIRST_PART; !openList.isListed && size < items.length; size *= GROWTH) {
            const from = Math.max(0, Math.min(items.length - size, (listed.current ?? 0) - size / 2));
            yield { ...view, items: items.slice(from, from + size), complete: false };
            await turn();
        }
        openList.isListed = true;
        yield view;
    }

    const countMisses = async (context: ViewContext, openList: OpenList, texts: string[]) => {
        const tokenizer = openList.tokenizer;
        if (!tokenizer) return;
        const { countedAt } = openList;
        await ports.counts.count(context, tokenizer, texts, (index, count) => {
            if (openList.countedAt !== countedAt) return false;
            const text = texts[index];
            if (text !== undefined && typeof count === 'number') openList.tokenCounts.set(text, count);
            openList.tell();
            return openLists.get(context.session) === openList;
        });
    };

    const countsOf = (openList: OpenList, sent: Set<string>) => {
        const counts: Record<string, number> = {};
        for (const item of openList.items) {
            const count = openList.tokenCounts.get(item.text);
            if (count === undefined || sent.has(item.id)) continue;
            counts[item.id] = count;
            sent.add(item.id);
        }
        return counts;
    };

    async function* readCounts(context: ViewContext): AsyncGenerator<unknown, void, undefined> {
        const openList = openListOf(context);
        if (!openList?.tokenizer) {
            yield { counts: {} };
            return;
        }
        await readRows(context, openList);
        const recoveries = ports.counts.recoveries();
        if (openList.countedAt !== recoveries) {
            openList.countedAt = recoveries;
            openList.tokenCounts.clear();
            openList.textsBeingCounted.clear();
        }
        const unknown = [...new Set(openList.items.map((item) => item.text))].filter(
            (text) => !openList.tokenCounts.has(text) && !openList.textsBeingCounted.has(text),
        );
        if (unknown.length > 0) {
            const stored = await ports.counts.stored(context, openList.tokenizer, unknown);
            const misses: string[] = [];
            unknown.forEach((text, i) => {
                const count = stored[i];
                if (typeof count === 'number') openList.tokenCounts.set(text, count);
                else misses.push(text);
                openList.textsBeingCounted.add(text);
            });
            if (misses.length > 0) {
                const current = openList.current ?? 0;
                const distanceOf = new Map(openList.items.map((item, index) => [item.text, Math.abs(index - current)]));
                misses.sort((a, b) => (distanceOf.get(a) ?? 0) - (distanceOf.get(b) ?? 0));
                const before = openList.counting ?? Promise.resolve();
                const counting = before
                    .then(() => countMisses(context, openList, misses))
                    .catch((error: unknown) => console.error('[swipes] token counting failed:', error))
                    .finally(() => {
                        if (openList.counting === counting) openList.counting = null;
                        openList.tell();
                    });
                openList.counting = counting;
            }
        }
        const sent = new Set<string>();
        yield { counts: countsOf(openList, sent) };
        let last = performance.now();
        while (openList.counting && openListOf(context) === openList) {
            await openList.nextCount;
            const wait = last + COUNTS_PART_MS - performance.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            const fresh = countsOf(openList, sent);
            if (Object.keys(fresh).length > 0) yield patch({ counts: fresh });
            last = performance.now();
        }
        const rest = countsOf(openList, sent);
        if (Object.keys(rest).length > 0) yield patch({ counts: rest });
    }

    async function* readMatches(context: ViewContext): AsyncGenerator<unknown, void, undefined> {
        const openList = openListOf(context);
        if (!openList || openList.query.trim() === '') {
            yield { query: openList?.query ?? '', matches: null, checked: 0, total: 0 };
            return;
        }
        await readRows(context, openList);
        const { query, items } = openList;
        const step = (from: number) => {
            const part = items.slice(from, from + SEARCH_STEP);
            const found = ports.match(
                query,
                part.map((item) => item.text),
            );
            const matches: Record<string, number[]> = {};
            part.forEach((item, i) => {
                const spans = found[i];
                if (spans) matches[item.id] = spans;
            });
            return { matches, checked: Math.min(items.length, from + SEARCH_STEP) };
        };
        const first = { query, total: items.length, ...step(0) };
        // As with the list: the page has all matches of this query already, so it gets them all at once.
        const isKnown = openList.searched === query;
        if (!isKnown) yield first;
        for (let from = SEARCH_STEP; from < items.length;) {
            await turn();
            if (openListOf(context) !== openList || openList.query !== query) {
                if (isKnown) yield first;
                return;
            }
            const found: Record<string, number[]> = {};
            let checked = from;
            const until = performance.now() + SEARCH_PART_MS;
            do {
                const next = step(from);
                Object.assign(found, next.matches);
                checked = next.checked;
                from += SEARCH_STEP;
            } while (from < items.length && performance.now() < until);
            if (isKnown) {
                Object.assign(first.matches, found);
                first.checked = checked;
            } else yield patch({ matches: found, checked });
        }
        openList.searched = query;
        if (isKnown) yield first;
    }

    const all: ActionResult = { changed: [...VIEWS] };
    // Store writes mark the views via `storeChanged`, so `changed` is empty; `own` pushes them before the answer.
    const wrote: ActionResult = { changed: [], own: [...VIEWS] };

    return defineFeature({
        schemas: actions,
        saves: {
            'swipes.write': 'steps',
            'swipes.add': 'steps',
            'swipes.undo': 'steps',
            'swipes.redo': 'steps',
            'swipes.cancel': 'steps',
            'swipes.finish': 'steps',
        },
        views: {
            [LIST_VIEW]: readList,
            [COUNTS_VIEW]: readCounts,
            [MATCHES_VIEW]: readMatches,
            [EDITS_VIEW]: readEdits,
        },
        state,
        sessionClosed: (session) => void openLists.delete(session),
        actions: {
            'swipes.open': async (context, { target }) => {
                const tokenizer = await ports.counts.tokenizer(context);
                const before = openLists.get(context.session);
                const keep =
                    before !== undefined &&
                    sameTarget(before.target, target) &&
                    JSON.stringify(before.tokenizer) === JSON.stringify(tokenizer);
                openLists.delete(context.session);
                openLists.set(
                    context.session,
                    keep ? { ...before, query: '', isListed: false, searched: null } : newOpenList(target, tokenizer),
                );
                for (const session of openLists.keys()) {
                    if (openLists.size <= MAX_OPEN_LISTS) break;
                    openLists.delete(session);
                }
                return all;
            },
            'swipes.close': async (context) => {
                openLists.delete(context.session);
                return all;
            },
            'swipes.search': async (context, { query }) => {
                const openList = openListOf(context);
                if (!openList) return { rejected: 'Nothing to search.' };
                openList.query = query;
                return { changed: [MATCHES_VIEW] };
            },
            'swipes.greeting': async (context, { character, ...op }) => {
                const openList = openListOf(context);
                if (openList === null || !openList.cards.has(character)) return { rejected: NO_CARD };
                const result = await ports.greeting(context, character, op);
                if (!result.ok) {
                    return {
                        rejected: result.reason,
                        ...(result.same === undefined ? {} : { outcome: { same: result.same } }),
                    };
                }
                return wrote;
            },
            'swipes.write': (context, { character, id, ...payload }) =>
                documents.inLane(context.session, async (): Promise<ActionResult> => {
                    const greeting = greetingOf(context, character, id);
                    if (greeting === null) return { rejected: NO_CARD };
                    const written = await documents.write(
                        context.session,
                        greeting,
                        greetingPart(character, id),
                        payload,
                    );
                    if ('rejected' in written) return { rejected: REFUSED[written.rejected] };
                    const { outcome } = written;
                    if ('stored' in outcome) return { changed: [EDITS_VIEW], own: [...VIEWS, EDITS_VIEW], outcome };
                    return { changed: [], own: 'stale' in outcome ? [LIST_VIEW] : [], outcome };
                }),
            'swipes.add': (context, { character, text, change }) =>
                documents.inLane(context.session, async (): Promise<ActionResult> => {
                    const openList = openListOf(context);
                    if (openList === null || character !== openList.addsTo || !openList.cards.has(character))
                        return { rejected: 'No card to add to.' };
                    if (text.trim() === '') return { changed: [], outcome: { blank: true } satisfies AddOutcome };
                    const added = await ports.greeting(context, character, { op: 'add', text });
                    if ('reason' in added) {
                        if (added.same === undefined) return { rejected: added.reason };
                        return { changed: [], outcome: { same: added.same.id } satisfies AddOutcome };
                    }
                    if (!('id' in added)) return { rejected: REFUSED.gone };
                    const now = state.get(context.session) ?? { undo: [], redo: [], includes: {} };
                    const includes = { ...now.includes, [greetingPart(character, added.id)]: change };
                    state.set(context.session, { ...now, includes });
                    const outcome: AddOutcome = { stored: text, id: added.id };
                    return { changed: [EDITS_VIEW], own: [...VIEWS, EDITS_VIEW], outcome };
                }),
            'swipes.cancel': (context, { character, id, ...payload }) =>
                documents.inLane(context.session, async (): Promise<ActionResult> => {
                    const greeting = greetingOf(context, character, id);
                    if (greeting === null) return { rejected: NO_CARD };
                    const part = greetingPart(character, id);
                    const done = await documents.cancel(context.session, greeting, part, payload);
                    if ('rejected' in done) return { rejected: REFUSED[done.rejected] };
                    if ('refused' in done) return { rejected: REFUSED['blank' in done.refused ? 'blank' : 'same'] };
                    return { changed: [EDITS_VIEW], own: [...VIEWS, EDITS_VIEW], outcome: done.outcome };
                }),
            'swipes.finish': (context, { character, id, edit }) =>
                documents.inLane(context.session, async (): Promise<ActionResult> => {
                    documents.finish(context.session, greetingPart(character, id), edit);
                    return { changed: [] };
                }),
            'swipes.undo': (context, payload) => reverse(context, payload, 'undo'),
            'swipes.redo': (context, payload) => reverse(context, payload, 'redo'),
            'swipes.move': async (context, { nodeId, side, target }) => {
                const openList = openListOf(context);
                if (!openList || !('message' in openList.target))
                    return { rejected: 'Only a message’s swipes can be reordered.' };
                const at = openList.items.findIndex((item) => item.nodeId === target);
                if (at < 0 || nodeId === target) return { rejected: 'Swipe not found.' };
                const above = openList.items
                    .slice(0, at)
                    .reverse()
                    .find((item) => item.nodeId !== nodeId)?.nodeId;
                const insertAt =
                    side === 'after'
                        ? { after: target }
                        : above === undefined || above === null
                          ? ({ first: true } as const)
                          : { after: above };
                const currentNode =
                    openList.current === null ? null : (openList.items[openList.current]?.nodeId ?? null);
                const result = await ports.move(context, nodeId, insertAt);
                if (!result.ok) return { rejected: result.reason };
                const order = openList.items.map((item) => item.nodeId).filter((id) => id !== nodeId);
                order.splice('first' in insertAt ? 0 : order.indexOf(insertAt.after) + 1, 0, nodeId);
                return { ...wrote, outcome: { current: currentNode === null ? null : order.indexOf(currentNode) } };
            },
        },
    });
}
