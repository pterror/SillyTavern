import { createMemo } from 'solid-js';
import type { AppClient } from '@st/page/app';
import { BOX_VIEW, MESSAGES_VIEW } from '../protocol.ts';
import type {
    BoxView,
    Draft,
    KeptMessage,
    MacroValues,
    Message,
    MessagesView,
    NamedEntry,
    Notes,
    WaitingFile,
} from '../protocol.ts';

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

type Line = {
    /** The first of the line first. */
    messages: readonly Message[];
    notes: ReadonlyMap<Message, { of: Notes; at: number }>;
    isWhole: boolean;
};

const EMPTY: Line = { messages: [], notes: new Map(), isWhole: false };

const isSameScope = (a: MacroValues[number], b: MacroValues[number]) =>
    a.speaker === b.speaker && a.persona === b.persona && a.user === b.user;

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
            get activated() {
                return of.activated;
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

    const lineOf = (view: Shown): Line => {
        const messages: Message[] = [];
        const notes = new Map<Message, { of: Notes; at: number }>();
        const add = (each: readonly KeptMessage[], of: Notes | undefined) => {
            for (const [at, one] of each.entries()) {
                const message = messageOf(one);
                messages.push(message);
                if (of) notes.set(message, { of, at });
            }
        };
        for (const [i, block] of view.blocks.entries()) add(block.messages, view.notes.blocks[i]);
        add(view.end, view.notes.end);
        return { messages, notes, isWhole: !view.more };
    };
    const line = createMemo((): Line => {
        const [got, had] = [now(), before()];
        if (got === null) return had === null ? EMPTY : lineOf(had);
        const latest = lineOf(got);
        if (had === null) return latest;
        const older = lineOf(had);
        const from = older.messages.indexOf(latest.messages[0]!);
        if (from < 0) return latest;
        return {
            messages: [...older.messages.slice(0, from), ...latest.messages],
            notes: new Map([...older.notes, ...latest.notes]),
            isWhole: true,
        };
    });
    const macros = createMemo((): MacroValues => joined(now()?.macros ?? [], before()?.macros ?? []));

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
        at: () => newest()?.at ?? null,
        /** The messages there are, the first of the line first. */
        messages: () => line().messages,
        /** Whether they go up to the start. */
        isWhole: () => line().isWhole,
        present: () => newest()?.present ?? [],
        speaker,
        macros,
        /** null while they are counted. */
        tokens: (message: Message): number | null => {
            const notes = line().notes.get(message);
            return notes?.of.tokens[notes.at] ?? null;
        },
        /** Names of lorebook entries in its text. */
        links: (message: Message): NamedEntry[] => {
            const notes = line().notes.get(message);
            return (notes?.of.links?.[notes.at] ?? []).flatMap(([from, to, entry]) => {
                const known = notes?.of.entries?.[entry];
                return known === undefined ? [] : [{ from, to, entry, world: known.world, picture: known.picture }];
            });
        },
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
        draftMacros: () => unsent()?.macros ?? null,
    };
}

export type ChatMessages = ReturnType<typeof chatMessages>;
