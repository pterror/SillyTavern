/** @jsxImportSource @st/kit */
import {
    Badge,
    Button,
    DateTime,
    Dialog,
    Edit,
    Feed,
    Field,
    For,
    MenuButton,
    Note,
    NumberField,
    Row,
    Show,
    Stack,
    Status,
    TextField,
    UserText,
    UserTextEditor,
} from '@st/kit';
import type { Child, MenuAction, Placement, TextEdit, View } from '@st/kit';
import type { CancelOutcome } from '@st/protocol/documents';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { Accessor } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { ActionResult, AppClient } from '@st/page/app';
import { fieldWriter } from '@st/page/shared-document';
import type { FieldWriter, Held } from '@st/page/shared-document';
import {
    COUNTS_VIEW,
    EDITS_VIEW,
    LIST_VIEW,
    MATCHES_VIEW,
    greetingPart,
    greetingVoice,
    swipeVoice,
} from '../protocol.ts';
import type {
    AddOutcome,
    CardView,
    CountsView,
    EditsView,
    GreetingOp,
    Item,
    ListView,
    MatchesView,
    Target,
} from '../protocol.ts';

export type OldPage = {
    tokenizer(): Record<string, unknown> | null;
    /** Why the chat can't show another swipe of message `mesId` now, or null. */
    cantGo(mesId: number): Text | null;
    /** `to`: message to show by node id, or by `card` for a card greeting no stored opening holds. */
    go(mesId: number, to: { nodeId: string | null; card: { character: string; id: number } | null }): Promise<void>;
    remove(mesId: number, index: number, nodeId: string): Promise<void>;
    confirmRemove(): boolean;
    copy(text: string): Promise<void>;
    greetingsChanged(card: CardView, outcome: unknown): void;
    reordered(mesId: number, current: number): void;
};

/**
 * Lists seen before, by target, kept across reloads, so a list opens at once while the server reads it: the root's
 * (it records the views' versions and copies them).
 */
export type SeenLists = {
    find(key: string): Promise<{ list: ListView; counts: CountsView } | null>;
    keep(key: string, list: ListView, counts: CountsView): void;
};

export type OpenedList = { target: Target; mesId: number | null; title: Data; at?: number };

const keyOf = (target: Target) => JSON.stringify(target);

// Prefix for this page's edit ids (`fieldWriter`'s `page`).
const PAGE = Math.random().toString(36).slice(2);

/** A message's swipes, or a character's greetings, as a feed in a dialog; `openedList` null draws nothing. */
export function Swipes(props: {
    client: AppClient;
    openedList: OpenedList | null;
    old: OldPage;
    seen: SeenLists;
    onClose: () => void;
}): View {
    const views = {
        list: props.client.view<ListView>(LIST_VIEW),
        counts: props.client.view<CountsView>(COUNTS_VIEW),
        matches: props.client.view<MatchesView>(MATCHES_VIEW),
        edits: props.client.view<EditsView>(EDITS_VIEW),
    };
    // Keyed by the opening, so another list's opening draws a dialog of its own.
    return (
        <For each={props.openedList === null ? [] : [props.openedList]}>
            {(openedList) => (
                <List
                    client={props.client}
                    openedList={openedList}
                    old={props.old}
                    seen={props.seen}
                    onClose={props.onClose}
                    views={views}
                />
            )}
        </For>
    );
}

// A card greeting's text as the shared document an editor writes: one per greeting while the list is open, so held
// text and a write under way outlive its editor. `held`: the server's refusal of its text, if any. A new greeting's
// writer (`at` null) adds it on its first write and then writes it as any other.
type Writer = {
    at: Accessor<{ character: string; id: number } | null>;
    held: Accessor<Held>;
    writer: FieldWriter;
    /** `writer`'s, whose end closes the editor. */
    edit: TextEdit;
};

function List(props: {
    client: AppClient;
    openedList: OpenedList;
    old: OldPage;
    seen: SeenLists;
    onClose: () => void;
    views: {
        list: Accessor<ListView | undefined>;
        counts: Accessor<CountsView | undefined>;
        matches: Accessor<MatchesView | undefined>;
        edits: Accessor<EditsView | undefined>;
    };
}): View {
    let active = true;
    onCleanup(() => {
        active = false;
    });
    const target = props.openedList.target;
    const key = keyOf(target);
    const greetingsList = 'greetings' in target;
    const valuesCard = 'greetings' in target ? target.greetings : null;
    const mesId = props.openedList.mesId;

    const isOurs = (list: ListView | undefined) => !!list?.target && keyOf(list.target) === key;
    const [seen, setSeen] = createSignal<{ list: ListView; counts: CountsView } | null>(null);
    void props.seen.find(key).then((found) => {
        if (active) setSeen(found);
    });
    const list = createMemo(() => {
        const live = props.views.list();
        if (isOurs(live) && (live!.complete || !seen())) return live!;
        return seen()?.list ?? null;
    });
    const items = () => list()?.items ?? [];
    const total = () => list()?.total ?? 0;
    const byId = createMemo(() => new Map(items().map((item) => [item.id, item])));
    const itemAt = (index: number) => items().find((item) => item.index === index);
    const counts = () => (isOurs(props.views.list()) ? props.views.counts()?.counts : seen()?.counts.counts) ?? {};
    const current = () => list()?.current ?? null;
    // A search just cleared shows every swipe at once, not once the server answers it.
    const matches = () => (query() === '' ? null : (props.views.matches()?.matches ?? null));
    const searching = () => {
        const view = props.views.matches();
        return matches() !== null && view !== undefined && view.checked < view.total;
    };

    const [opened, setOpened] = createSignal(false);
    const open = () =>
        void props.client.send('swipes.open', { target, tokenizer: props.old.tokenizer() }).then(() => {
            if (active) setOpened(true);
        });
    open();
    createEffect(
        () => opened() && props.views.list()?.target === null,
        (reopen) => {
            if (reopen) {
                setOpened(false);
                open();
            }
        },
    );
    onCleanup(() => {
        const live = props.views.list();
        if (isOurs(live) && live!.complete) props.seen.keep(key, live!, props.views.counts() ?? { counts: {} });
        void props.client.send('swipes.close', {});
    });

    const [query, setQuery] = createSignal('');
    const [notice, setNotice] = createSignal<Text | null>(null);
    const search = (typed: string) => {
        setQuery(typed);
        void props.client.send('swipes.search', { query: typed }).then((result) => {
            if (!result.ok) setNotice(text`${result.error as Data}`);
        });
    };
    const found = () => {
        const all = matches();
        return all === null ? 0 : Object.keys(all).length;
    };
    // While searching, only the matches are drawn.
    const shown = createMemo(() => {
        const all = matches();
        return all === null ? items() : items().filter((item) => item.id in all);
    });
    const isShown = (item: Item) => {
        const all = matches();
        return all === null || item.id in all;
    };

    const [reveal, setReveal] = createSignal<{ id: string } | null>(null);
    const [picked, setPicked] = createSignal<number | null>(untrack(() => props.openedList.at ?? null));
    const selected = () => picked() ?? current();
    const select = (n: number) => {
        if (!Number.isInteger(n) || n < 1 || n > total()) return;
        setPicked(n - 1);
        const item = itemAt(n - 1);
        if (!item) return;
        if (!isShown(item)) search('');
        setReveal({ id: item.id });
    };
    const toFirstMatch = () => {
        const first = matches() === null ? undefined : shown()[0];
        if (!first) return;
        setPicked(first.index);
        setReveal({ id: first.id });
    };

    const cardOf = (character: string | undefined) => list()?.cards.find((card) => card.character === character);
    const isCardRow = (item: Item) => item.card !== null && cardOf(item.card.character) !== undefined;
    const isDefault = (item: Item) => {
        const card = item.card === null ? undefined : cardOf(item.card.character);
        return card !== undefined && card.defaultPosition !== null && card.ids[card.defaultPosition] === item.card!.id;
    };
    const reorders = 'message' in target;
    const canReorder = (item: Item) => isCardRow(item) || (reorders && item.nodeId !== null);
    // A card orders its own greetings, so a card row only moves among its card's rows.
    const reordersWith = (item: Item, other: Item) =>
        reorders ? other.nodeId !== null : isCardRow(other) && other.card!.character === item.card?.character;
    const canRemove = (item: Item) => !greetingsList && item.nodeId !== null && total() > 1;

    const cannotGo = (item: Item): Text | null => {
        if (greetingsList) {
            if (list()?.chatOpen !== true) return text`Go to a tab where this character is first.`;
            if (item.inChat === null) return text`The tab can’t show this greeting.`;
            return null;
        }
        if (item.index === current()) return text`Already shown.`;
        return mesId === null ? null : props.old.cantGo(mesId);
    };
    const go = async (item: Item | undefined) => {
        if (!item) throw text`Select one first.`;
        const why = cannotGo(item);
        if (why !== null) throw why;
        props.onClose();
        if (greetingsList) await props.old.go(0, { nodeId: item.inChat!.nodeId, card: item.card });
        else await props.old.go(mesId!, { nodeId: item.nodeId, card: item.card });
    };
    const goLabel = greetingsList ? text`Show in the tab` : text`Switch`;
    const goSelected = () => go(selected() === null ? undefined : itemAt(selected()!));

    // Old code keeps each card's greetings too: it hears every change the list sees, by whomever (an op's outcome
    // also carries the chat's first message, so `greeting` tells it again with that).
    const cardsSeen = new Map<string, string>();
    createEffect(
        () =>
            (list()?.cards ?? []).map(
                (card) => [card, JSON.stringify([card.ids, card.greetings, card.defaultPosition])] as const,
            ),
        (cards) => {
            for (const [card, now] of cards) {
                const was = cardsSeen.get(card.character);
                cardsSeen.set(card.character, now);
                if (was !== undefined && was !== now) props.old.greetingsChanged(card, null);
            }
        },
    );
    const greeting = async (op: GreetingOp) => {
        const result = await props.client.send('swipes.greeting', op);
        if (!result.ok) throw text`${result.error as Data}`;
        const card = cardOf(op.character);
        if (card) props.old.greetingsChanged(card, result.outcome);
    };
    const setDefault = (item: Item) => {
        const { character, id, hash } = item.card!;
        return greeting({ op: isDefault(item) ? 'undefault' : 'default', character, id, hash });
    };
    const move = async (item: Item, placement: Placement) => {
        const [targetId, side] =
            'before' in placement ? [placement.before, 'before' as const] : [placement.after, 'after' as const];
        const other = byId().get(targetId);
        if (!other || other.id === item.id || !reordersWith(item, other)) return;
        if (reorders) {
            if (item.nodeId === null || other.nodeId === null) return;
            const result = await props.client.send('swipes.move', { nodeId: item.nodeId, side, target: other.nodeId });
            if (!result.ok) throw text`Not moved: ${result.error as Data}`;
            const now = (result.outcome as { current?: unknown } | undefined)?.current;
            if (typeof now === 'number' && mesId !== null) props.old.reordered(mesId, now);
            return;
        }
        await greeting({
            op: 'move',
            character: item.card!.character,
            id: item.card!.id,
            hash: item.card!.hash,
            side,
            target: other.card!.id,
            targetHash: other.card!.hash,
        });
    };
    // Moves among the rows `item` reorders with: `to(at, last)` gives the row to move by and the side.
    const moveBy = (item: Item, to: (at: number, last: number) => readonly [number, 'before' | 'after']) => {
        const rows = items().filter((each) => each.id === item.id || reordersWith(item, each));
        const [at, side] = to(
            rows.findIndex((each) => each.id === item.id),
            rows.length - 1,
        );
        const other = rows[at];
        if (!other || other.id === item.id) return undefined;
        return move(item, side === 'before' ? { before: other.id } : { after: other.id });
    };

    // A deletion asked about in the article it deletes: the list's dialog takes a press on another dialog for a press
    // outside it, and closes.
    const [asking, setAsking] = createSignal<{ id: string; question: Text; run: () => Promise<unknown> } | null>(null);
    const removeSwipe = (item: Item) => {
        const run = () => props.old.remove(mesId!, item.index, item.nodeId!);
        if (!props.old.confirmRemove()) return run();
        setAsking({ id: item.id, question: text`Delete swipe #${item.index + 1}?`, run });
        return undefined;
    };
    const removeGreeting = (item: Item) => {
        const { character, id, hash } = item.card!;
        setAsking({
            id: item.id,
            question: text`Delete this greeting from the card?`,
            run: () => greeting({ op: 'delete', character, id, hash }),
        });
    };

    // Writers by greeting part, and the new greeting's while one is drafted.
    const writers = new Map<string, Writer>();
    const writerFor = (first: { character: string; id: number } | null): Writer => {
        const [at, setAt] = createSignal(first);
        const [held, setHeld] = createSignal<Held>(null);
        // The editing that added the greeting.
        let addedIn: string | undefined;
        const writer = fieldWriter({
            page: PAGE,
            read: () => {
                const now = at();
                if (now === null) return { text: '', includes: undefined };
                const item = items().find((each) => each.card?.character === now.character && each.card.id === now.id);
                const part = greetingPart(now.character, now.id);
                return item ? { text: item.text, includes: props.views.edits()?.includes[part] } : null;
            },
            send: async (payload) => {
                const now = at();
                if (now !== null) return props.client.send('swipes.write', { ...now, ...payload });
                const character = list()?.addsTo ?? null;
                if (character === null) return { ok: false, error: 'No card to add to.' } as const;
                const sent = await props.client.send('swipes.add', {
                    character,
                    text: payload.text,
                    change: payload.change,
                });
                const outcome = sent.ok ? (sent.outcome as AddOutcome) : null;
                if (outcome && 'id' in outcome) {
                    const added = { character, id: outcome.id };
                    addedIn = payload.edit;
                    setAt(added);
                    writers.set(greetingPart(character, outcome.id), made);
                }
                return sent;
            },
            cancel: async (payload) => {
                const now = at();
                // Nothing of it was stored.
                if (now === null) return { ok: true, outcome: undefined };
                if (payload.edit !== addedIn) return props.client.send('swipes.cancel', { ...now, ...payload });
                const item = items().find((each) => each.card?.character === now.character && each.card.id === now.id);
                if (!item) return { ok: true, outcome: undefined };
                const { character, id, hash } = item.card!;
                await greeting({ op: 'delete', character, id, hash });
                const change = `${payload.edit}/again`;
                setCanceled({
                    part: null,
                    overwrote: false,
                    undo: () => props.client.send('swipes.add', { character, text: item.text, change }),
                });
                return { ok: true, outcome: undefined };
            },
            canceled: (outcome) => {
                const now = at();
                if (now === null || outcome === undefined) return;
                setCanceled({
                    part: greetingPart(now.character, now.id),
                    overwrote: (outcome as CancelOutcome).overwrote,
                    undo: () => props.client.send('swipes.undo', now),
                });
            },
            finish: (edit) => void props.client.send('swipes.finish', { ...at()!, edit }),
            undo: () => reverse('undo'),
            redo: () => reverse('redo'),
            held: setHeld,
        });
        const reverse = (which: 'undo' | 'redo') => {
            const now = at();
            const edit = writer.undoneIn();
            if (now) void props.client.send(`swipes.${which}`, { ...now, ...(edit === null ? {} : { edit }) });
        };
        const close = () => {
            const now = untrack(at);
            if (untrack(draft) === made) {
                setDraft(null);
                const item = now && items().find((each) => partOf(each) === greetingPart(now.character, now.id));
                if (item) setReveal({ id: item.id });
            } else if (now !== null)
                setEditing((shown) => (shown?.part === greetingPart(now.character, now.id) ? null : shown));
        };
        const finish = async () => {
            if (await writer.editing.done()) close();
        };
        const edit: TextEdit = {
            isOpen: writer.editing.isOpen,
            begin() {
                setCanceled(null);
                writer.editing.begin();
            },
            async cancel() {
                await writer.editing.cancel();
                close();
            },
            done: finish,
            left: (pressed) => void pressed.then(finish),
        };
        const made: Writer = { at, held, writer, edit };
        if (first !== null) writers.set(greetingPart(first.character, first.id), made);
        return made;
    };
    const writerOf = (item: Item) =>
        writers.get(greetingPart(item.card!.character, item.card!.id)) ??
        writerFor({ character: item.card!.character, id: item.card!.id });
    createEffect(
        () => [items(), props.views.edits()] as const,
        () => {
            for (const each of writers.values()) each.writer.heard();
        },
    );

    // The greeting edited, by part, with where its caret starts (a pressed word; else where the editor puts it), and the
    // new one drafted.
    const [editing, setEditing] = createSignal<{ part: string; at?: number } | null>(null);
    const isEditing = (item: Item) => isCardRow(item) && editing()?.part === partOf(item);
    const [draft, setDraft] = createSignal<Writer | null>(null);
    // The editing canceled last, until another begins; `part` null: of a new greeting, which is gone.
    const [canceled, setCanceled] = createSignal<{
        part: string | null;
        overwrote: boolean;
        undo: () => Promise<ActionResult>;
    } | null>(null);
    const Canceled = (p: { part: string | null }): View => (
        <Show when={canceled()?.part === p.part ? canceled() : null}>
            {(now) => (
                <Status
                    tone={now().overwrote ? 'warning' : 'info'}
                    text={
                        now().overwrote
                            ? text`Another window had changed the same words, and canceling took that back too. Undo brings it back.`
                            : text`The edit was canceled.`
                    }
                    action={{
                        label: text`Undo`,
                        async onPress() {
                            const result = await now().undo();
                            if (!result.ok) throw text`Not done: ${result.error as Data}`;
                            setCanceled(null);
                        },
                    }}
                />
            )}
        </Show>
    );
    // The one drafted is in the list from its first words on, and is edited where it was begun: two editors can't have one
    // writer.
    const edit = (item: Item, at: number) => {
        const part = partOf(item)!;
        if (draft() === null || writers.get(part) !== draft()) setEditing({ part, at });
    };
    const partOf = (item: Item) => (item.card === null ? null : greetingPart(item.card.character, item.card.id));
    const showGreeting = (id: number) => {
        const shown = items().find((each) => each.card?.id === id && cardOf(each.card.character) !== undefined);
        if (!shown) return;
        setEditing(null);
        setDraft(null);
        if (!isShown(shown)) search('');
        setPicked(shown.index);
        setReveal({ id: shown.id });
    };

    const title = (): Text =>
        greetingsList
            ? text`Greetings`
            : props.openedList.title === ('' as Data)
              ? text`Swipes`
              : text`${props.openedList.title}`;
    const place = (): Text => {
        if (!list()) return text`Loading…`;
        const now = current();
        if (now !== null) return text`#${now + 1} of ${total()}`;
        if (greetingsList) return total() === 1 ? text`${total()} greeting` : text`${total()} greetings`;
        return total() === 1 ? text`${total()} swipe` : text`${total()} swipes`;
    };

    const actionsOf = (item: Item): MenuAction[] => {
        const actions: MenuAction[] = [{ label: text`Copy`, icon: 'copy', onPress: () => props.old.copy(item.text) }];
        if (isCardRow(item)) {
            actions.push(
                {
                    label: isDefault(item) ? text`Not the default greeting` : text`Default greeting`,
                    icon: 'favorite',
                    onPress: () => setDefault(item),
                },
                {
                    label: text`Edit`,
                    icon: 'edit',
                    onPress: () => edit(item, item.text.length),
                },
                { label: text`Delete from card`, icon: 'delete', tone: 'danger', onPress: () => removeGreeting(item) },
            );
        }
        if (canRemove(item))
            actions.push({
                label: text`Delete the message`,
                icon: 'delete',
                tone: 'danger',
                onPress: () => removeSwipe(item),
            });
        if (canReorder(item)) {
            actions.push(
                { label: text`Move up`, icon: 'earlier', onPress: () => moveBy(item, (at) => [at - 1, 'before']) },
                { label: text`Move down`, icon: 'later', onPress: () => moveBy(item, (at) => [at + 1, 'after']) },
                { label: text`Move to the top`, onPress: () => moveBy(item, () => [0, 'before']) },
                { label: text`Move to the bottom`, onPress: () => moveBy(item, (_, last) => [last, 'after']) },
            );
        }
        return actions;
    };

    const heading = (id: string): Child => {
        const item = byId().get(id);
        if (!item) return null;
        const size = () => {
            const count = counts()[item.id];
            return count === undefined
                ? text`${item.text.length} chars`
                : text`${item.text.length} chars, ${count} tokens`;
        };
        return (
            <Row>
                {text`#${item.index + 1}`}
                <Show when={item.index === current()}>
                    <Badge text={greetingsList ? text`Default` : text`Current`} />
                </Show>
                <Show when={!greetingsList && item.card}>
                    {(card) => <Badge text={text`Card greeting #${card().position + 1}`} />}
                </Show>
                <Show when={!greetingsList && item.name !== ('' as Data)}>{text`${item.name}`}</Show>
                <Show when={item.date}>{(date) => <DateTime at={date()} />}</Show>
                <Note text={size()} />
            </Row>
        );
    };

    const Held = (p: { held: Held }): View => (
        <Show when={p.held}>
            {(now) => {
                const same = () => {
                    const was = now();
                    return 'same' in was ? items().find((each) => each.card?.id === was.same) : undefined;
                };
                return (
                    <Show
                        when={same()}
                        fallback={
                            <Status
                                tone="warning"
                                text={
                                    'blank' in now()
                                        ? text`Not saved: a greeting can’t be empty. Delete it instead.`
                                        : text`Not saved: the same as another greeting.`
                                }
                            />
                        }
                    >
                        {(other) => (
                            <Status
                                tone="warning"
                                text={text`Not saved: the same as greeting ${other().card!.position + 1}.`}
                                action={{
                                    label: text`Show greeting ${other().card!.position + 1}`,
                                    onPress: () => showGreeting(other().card!.id),
                                }}
                            />
                        )}
                    </Show>
                );
            }}
        </Show>
    );

    const article = (id: string): Child => {
        const item = byId().get(id);
        if (!item) return null;
        const marks = () => {
            const spans = matches()?.[item.id] ?? [];
            const all = [];
            for (let at = 0; at + 1 < spans.length; at += 2) all.push({ from: spans[at]!, to: spans[at + 1]! });
            return all;
        };
        return (
            <Stack>
                <Show
                    when={isEditing(item)}
                    fallback={
                        <UserText
                            source={item.text as Data}
                            voice={swipeVoice(item, valuesCard)}
                            marks={marks()}
                            onPress={isCardRow(item) ? (at) => edit(item, at) : undefined}
                        />
                    }
                >
                    {(() => {
                        const writer = writerOf(item);
                        return (
                            <Edit of={writer.edit}>
                                <UserTextEditor
                                    at={untrack(editing)?.at}
                                    label={text`Greeting`}
                                    document={writer.writer.document}
                                    voice={greetingVoice(item.card!.character)}
                                    find
                                />
                                <Held held={writer.held()} />
                            </Edit>
                        );
                    })()}
                </Show>
                <Canceled part={partOf(item) ?? ''} />
                <Show when={asking()?.id === item.id ? asking() : null}>
                    {(asked) => (
                        <Row>
                            <Status
                                tone="warning"
                                text={asked().question}
                                action={{
                                    label: text`Delete`,
                                    onPress: async () => {
                                        await asked().run();
                                        setAsking(null);
                                    },
                                }}
                            />
                            <Button label={text`Cancel`} onPress={() => void setAsking(null)} />
                        </Row>
                    )}
                </Show>
                <Row>
                    <Button label={goLabel} onPress={() => go(item)} />
                    <MenuButton label={text`Actions`} icon="more" iconOnly items={actionsOf(item)} />
                </Row>
            </Stack>
        );
    };

    const marks = () => {
        const all = matches();
        const now = current();
        const currentItem = now === null ? undefined : itemAt(now);
        return [
            ...(all === null ? [] : Object.keys(all).map((id) => ({ id }))),
            ...(currentItem && isShown(currentItem) ? [{ id: currentItem.id, current: true }] : []),
        ];
    };
    // The row the feed starts at, as its rows first come.
    const start = () => itemAt(props.openedList.at ?? current() ?? 0)?.id ?? null;

    return (
        <Dialog title={title()} onClose={props.onClose}>
            <Stack>
                <Note text={place()} />
                <Row>
                    <TextField
                        kind="search"
                        label={text`Search`}
                        value={query()}
                        onChange={search}
                        onConfirm={toFirstMatch}
                    />
                    <Field label={text`Select by number`}>
                        <NumberField
                            value={(selected() ?? 0) + 1}
                            min={1}
                            max={Math.max(1, total())}
                            step={1}
                            onChange={select}
                            onConfirm={() => void goSelected().catch((why: unknown) => setNotice(why as Text))}
                        />
                    </Field>
                    <Button label={goLabel} onPress={goSelected} />
                </Row>
                <Show when={notice()}>{(said) => <Status tone="error" text={said()} />}</Show>
                <Show when={matches() !== null}>
                    <Status
                        tone={searching() ? 'busy' : 'info'}
                        text={
                            searching()
                                ? text`Searching… ${props.views.matches()?.checked ?? 0} of ${props.views.matches()?.total ?? 0} checked, ${found()} found`
                                : found() === 0
                                  ? text`Nothing matches.`
                                  : found() === 1
                                    ? text`${found()} match`
                                    : text`${found()} matches`
                        }
                    />
                </Show>
                <Show when={items().length > 0}>
                    <Feed
                        label={title()}
                        items={shown().map((item) => item.id)}
                        title={heading}
                        article={article}
                        start={start()}
                        reveal={reveal()}
                        marks={marks()}
                        reorder={{
                            can: (id) => {
                                const item = byId().get(id);
                                return item !== undefined && canReorder(item);
                            },
                            onto: (id, other) => {
                                const item = byId().get(id);
                                const to = byId().get(other);
                                return item !== undefined && to !== undefined && reordersWith(item, to);
                            },
                            move: (id, placement) => {
                                const item = byId().get(id);
                                return item
                                    ? move(item, placement).catch((why: unknown) => setNotice(why as Text))
                                    : undefined;
                            },
                        }}
                    />
                </Show>
                <Show when={list()?.addsTo}>
                    <Show
                        when={draft()}
                        fallback={
                            <Row>
                                <Canceled part={null} />
                                <Button
                                    label={text`New greeting`}
                                    icon="add"
                                    onPress={() => {
                                        setEditing(null);
                                        setDraft(writerFor(null));
                                    }}
                                />
                            </Row>
                        }
                    >
                        {(adding) => (
                            <Edit of={adding().edit}>
                                <UserTextEditor
                                    at={0}
                                    label={text`New greeting`}
                                    placeholder={text`New greeting…`}
                                    document={adding().writer.document}
                                    voice={greetingVoice(list()!.addsTo!)}
                                    grows
                                />
                                <Held held={adding().held()} />
                            </Edit>
                        )}
                    </Show>
                </Show>
            </Stack>
        </Dialog>
    );
}
