import { createMemo, mapArray, untrack } from 'solid-js';
import type { AppClient } from '@st/page/app';
import { BOX_VIEW, MESSAGES_VIEW } from '../protocol.ts';
import type {
    BoxView,
    Draft,
    KeptMessage,
    MacroValues,
    Message,
    MessagesView,
    Notes,
    Triggers,
    WaitingFile,
} from '../protocol.ts';
import type { NameValues, NamedEntry, TriggerWords } from '@st/protocol/voice';
import { isSameList, keyed } from './keyed.ts';

type Shown = NonNullable<MessagesView>;

/**
 * The unsent text and files of the end the tab is at. `includes`: the newest of this tab's own writes that the text
 * has.
 */
export type Unsent = {
    history: string;
    owner: Draft['owner'];
    text: string;
    files: readonly WaitingFile[];
    includes: string | null;
};

/** Where what depends on more than a message is said of it. */
type Noted = { readonly of: Notes; readonly triggers: Triggers | null; readonly at: number };

type Line = {
    /** The first of the line first. */
    messages: readonly Message[];
    /** By `idOf` their message. */
    notes: ReadonlyMap<string, Noted>;
    isWhole: boolean;
};

const EMPTY: Line = { messages: [], notes: new Map(), isWhole: false };

/** What a message goes by where it is looked up: a greeting that isn't stored is the only one of its line without an id. */
const idOf = ({ message }: Pick<Message, 'message'>): string => message ?? 'greeting';

/** Whose names the macros of a text stand for. */
export type MacroScope = Pick<MacroValues[number], 'speaker' | 'persona' | 'user'>;

const isSameScope = (a: MacroScope, b: MacroScope) =>
    a.speaker === b.speaker && a.persona === b.persona && a.user === b.user;
const scopeKey = ({ speaker, persona, user }: MacroScope) => JSON.stringify([speaker, persona, user]);

const joined = (now: MacroValues, before: MacroValues): MacroValues => [
    ...now.map((scope) => {
        const older = before.find((each) => isSameScope(each, scope));
        return older === undefined ? scope : { ...older, ...scope, values: { ...older.values, ...scope.values } };
    }),
    ...before.filter((scope) => !now.some((each) => isSameScope(each, scope))),
];

/**
 * The line of `history` the tab is at, and its unsent text. What the device kept shows at once. While the server sends
 * the line, newest messages first, those above are the ones the device has.
 */
export function chatMessages(client: AppClient, history: string) {
    const kept = client.keptView<Shown>(MESSAGES_VIEW, history, (view) =>
        view.history !== history ? 'other' : view.more ? 'part' : 'whole',
    );
    const now = () => {
        const view = kept.now();
        return view != null && view.history === history ? view : null;
    };
    const before = () => (now()?.more === false ? null : (kept.before() ?? null));
    const newest = () => now() ?? before();

    // One object per message for as long as the page has it, so that a list of them keeps its rows.
    const made = new WeakMap<KeptMessage, Message>();
    const messageOf = (of: KeptMessage): Message => {
        const found = made.get(of);
        if (found) return found;
        const message = {
            get message() {
                return of.message;
            },
            get greeting() {
                return of.greeting;
            },
            get speaker() {
                return of.speaker;
            },
            get name() {
                return of.name ?? speaker(of.speaker)?.name ?? '';
            },
            get role() {
                return of.role;
            },
            get hidden() {
                return of.hidden;
            },
            get text() {
                return of.text;
            },
            get title() {
                return of.title;
            },
            get date() {
                return of.date;
            },
            get index() {
                return of.index;
            },
            get count() {
                return of.count;
            },
            get bookmarks() {
                return of.bookmarks;
            },
            get entriesUsed() {
                return of.entriesUsed;
            },
            get damaged() {
                return of.damaged;
            },
            get authorship() {
                return of.authorship;
            },
            get extra() {
                return of.extra;
            },
        } as Message;
        made.set(of, message);
        return message;
    };
    const speaker = (id: string): Shown['speakers'][string] | undefined =>
        now()?.speakers[id] ?? before()?.speakers[id];

    /** Reads the line of a view, a block only when that block changed. */
    const lineIn = (view: () => Shown | null) => {
        const blocks = mapArray(
            () => view()?.blocks ?? [],
            (block) => createMemo(() => block.messages.map(messageOf)),
        );
        const end = createMemo(() => view()?.end.map(messageOf) ?? []);
        return createMemo((): Line | null => {
            const shown = view();
            if (shown === null) return null;
            const messages: Message[] = [];
            const notes = new Map<string, Noted>();
            const add = (each: readonly Message[], of: Notes | undefined, triggers: Triggers | null) => {
                for (const [at, message] of each.entries()) {
                    messages.push(message);
                    if (of)
                        notes.set(
                            untrack(() => idOf(message)),
                            { of, triggers, at },
                        );
                }
            };
            for (const [i, block] of blocks().entries())
                add(block(), shown.notes.blocks[i], shown.triggers.blocks[i] ?? null);
            add(end(), shown.notes.end, shown.triggers.end);
            return { messages, notes, isWhole: !shown.more };
        });
    };
    const lineNow = lineIn(now);
    const lineBefore = lineIn(before);
    const line = createMemo((): Line => {
        const [latest, older] = [lineNow(), lineBefore()];
        if (latest === null) return older ?? EMPTY;
        if (older === null) return latest;
        const from = older.messages.indexOf(latest.messages[0]!);
        if (from < 0) return latest;
        return {
            messages: [...older.messages.slice(0, from), ...latest.messages],
            notes: new Map([...older.notes, ...latest.notes]),
            isWhole: true,
        };
    });
    const notesOf = keyed(
        () => line().notes,
        (a, b) => a?.of === b?.of && a?.triggers === b?.triggers && a?.at === b?.at,
    );
    const messages = createMemo(() => line().messages, { equals: isSameList });
    const byId = keyed(() => new Map(messages().map((message) => [untrack(() => idOf(message)), message])));
    const ids = createMemo(() => {
        const all = messages();
        return untrack(() => all.map(({ message }) => message));
    });
    const at = () => newest()?.at ?? null;
    const isEnd = keyed(() => new Map([[at() ?? '', true]]));
    const lastReply = createMemo(() => messages().findLast(({ role, hidden }) => role !== 'user' && !hidden) ?? null);
    const isLastReply = keyed(() => new Map([[lastReply()?.message ?? '', true]]));
    // As text, because a view's objects change in place.
    const macrosIn = keyed(
        () =>
            new Map(
                joined(now()?.macros ?? [], before()?.macros ?? []).map((scope) => [
                    scopeKey(scope),
                    JSON.stringify({ values: scope.values, about: scope.about }),
                ]),
            ),
    );

    const box = client.view<BoxView>(BOX_VIEW);
    const unsent = () => {
        const text = box();
        return text != null && text.history === history ? text : null;
    };

    return {
        history,
        /** Whether anything of the line is there. */
        isLoaded: () => newest() !== null,
        /** Whether the server has said where the tab is; until then, the line ends where the device last saw it end. */
        isCurrent: () => now() !== null,
        /** The message the line ends at; null at a start, where only a greeting can be shown. */
        at,
        /** Whether the line ends at the message. */
        isAt: (message: string): boolean => isEnd(message) === true,
        /** The messages there are, the first of the line first. */
        messages,
        /** The ids of `messages`: reading them here doesn't depend on each message. */
        ids,
        /** The stored message with that id, if it is there. */
        message: byId,
        /** Whether they go up to the start. */
        isWhole: () => line().isWhole,
        present: () => newest()?.present ?? [],
        speaker,
        /** What the names in a text stand for; null while that isn't known. */
        macros: (scope: MacroScope): NameValues | null => {
            const known = macrosIn(scopeKey(scope));
            return known === undefined ? null : (JSON.parse(known) as NameValues);
        },
        /** null while they are counted. */
        tokens: (message: Message): number | null => {
            const notes = notesOf(idOf(message));
            return notes?.of.tokens[notes.at] ?? null;
        },
        /** Names of lorebook entries in its text. */
        links: (message: Message): NamedEntry[] => {
            const notes = notesOf(idOf(message));
            return (notes?.of.links?.[notes.at] ?? []).flatMap(([from, to, entry]) => {
                const known = notes?.of.entries?.[entry];
                return known === undefined ? [] : [{ from, to, entry, world: known.world, picture: known.picture }];
            });
        },
        /** The words in its text that set off lorebook entries. */
        triggers: (message: Message): TriggerWords[] => {
            const { triggers = null, at: place = 0 } = notesOf(idOf(message)) ?? {};
            return (triggers?.words[place] ?? []).map(([from, to, of, entries]) => {
                const reply = triggers!.replies[of]!;
                return { from, to, reply, entries: [...entries], isLatest: isLastReply(reply) === true };
            });
        },
        /** The last message the user didn't write, those left out of prompts aside; null if there is none. */
        lastReply,
        unsent: (): Unsent | null => {
            const draft = unsent();
            if (draft === null) return null;
            // Copied out of the view, whose objects change in place.
            const { owner, files } = JSON.parse(JSON.stringify({ owner: draft.owner, files: draft.files })) as Pick<
                Unsent,
                'owner' | 'files'
            >;
            return { history, owner, text: draft.text, files, includes: draft.includes };
        },
        /** Copied out of the view, whose objects change in place. */
        draftMacros: (): NameValues | null => JSON.parse(JSON.stringify(unsent()?.macros ?? null)) as NameValues | null,
    };
}

export type ChatMessages = ReturnType<typeof chatMessages>;
