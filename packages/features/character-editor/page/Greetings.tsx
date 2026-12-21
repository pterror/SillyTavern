/** @jsxImportSource @st/kit */
import { createEffect, createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';
import {
    Button,
    Deck,
    Dialog,
    Field,
    Note,
    NumberField,
    Row,
    Show,
    Stack,
    Status,
    UndoScope,
    UserTextEditor,
} from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { EDITS_VIEW, GREETINGS_PART, GREETINGS_VIEW, NEW_CHARACTER, cardVoice, greetingKey } from '../protocol.ts';
import type { EditsView, Greeting, GreetingOutcome, GreetingsView, Part } from '../protocol.ts';
import type { Editing } from './editing.ts';
import { fieldWriter } from '@st/page/shared-document';
import type { FieldWriter, Held } from '@st/page/shared-document';

// A greeting the pager edits: a stored one by id, or a new one (`id` null) that is added on its first write and keeps
// its slot, and so its editor, afterward. `held`: the server's refusal of its text, if any. `key`: its view's id in
// the pager's Deck, fixed for the slot's life. `part`: what undo acts on in its editor; a new greeting's add is in the
// greeting list's history.
type Slot = {
    key: string;
    id: Accessor<number | null>;
    part: Accessor<Part>;
    held: Accessor<Held>;
    writer: FieldWriter;
};

// Greeting pager: page, edit, add, delete and move greetings. Each shown greeting keeps its editor while it is in the
// list, so unsaved state (held text, a stale write being retried) survives paging away and back. `reveal`: greeting
// to page to once it is in the list; `revealed` is then called to clear it.
export function Greetings(props: {
    editing: Editing;
    name: Data | undefined;
    count: (position: number) => number | null;
    reveal: number | null;
    revealed: () => void;
}) {
    const view = props.editing.client.view<GreetingsView>(GREETINGS_VIEW);
    const edits = props.editing.client.view<EditsView>(EDITS_VIEW);
    const list = (): Greeting[] => view()?.greetings?.list ?? [];
    // Order of the latest pager move (`showGreeting` keeps the highest). Monotonic, including across reloads, by
    // flooring at `Date.now()`.
    let lastOrder = 0;
    const nextOrder = () => (lastOrder = Math.max(lastOrder + 1, Date.now()));

    // Locally paged greeting, until the view reflects the move.
    const [paged, setPaged] = createSignal<number | null>(null);
    createEffect(
        () => view()?.shown,
        () => {
            setPaged(null);
        },
    );
    const [draft, setDraft] = createSignal<Slot | null>(null);

    const shownId = () => {
        const wanted = paged() ?? view()?.shown ?? null;
        return list().some((each) => each.id === wanted) ? wanted : (list()[0]?.id ?? null);
    };
    const position = () => {
        if (draft()) return list().length;
        return Math.max(
            0,
            list().findIndex((each) => each.id === shownId()),
        );
    };
    const total = () => list().length + (draft() ? 1 : 0);

    const show = async (greeting: Greeting | undefined) => {
        setDraft(null);
        if (!greeting) return;
        setPaged(greeting.id);
        const move = { id: greeting.id, hash: greeting.hash, order: nextOrder() };
        const result = await props.editing.client.send('characterEditor.showGreeting', move);
        if (!result.ok) throw text`Not shown: ${result.error as Data}`;
    };
    const pageTo = (to: number) => {
        const all = list();
        if (all.length === 0) return undefined;
        return show(all[((to % all.length) + all.length) % all.length]);
    };

    let made = 0;
    const slots = new Map<number, Slot>();
    const slotFor = (first: number | null): Slot => {
        const [id, setId] = createSignal(first);
        const [held, setHeld] = createSignal<Held>(null);
        const part = () => {
            const now = id();
            return now === null ? GREETINGS_PART : greetingKey(now);
        };
        const writer = fieldWriter({
            page: props.editing.page,
            read: () => {
                const now = id();
                if (now === null) return { text: '', includes: undefined };
                const greeting = list().find((each) => each.id === now);
                return greeting ? { text: greeting.text, includes: edits()?.includes[greetingKey(greeting.id)] } : null;
            },
            send: async (payload) => {
                const now = id();
                if (now !== null)
                    return props.editing.client.send('characterEditor.greetingWrite', { id: now, ...payload });
                const sent = await props.editing.client.send('characterEditor.greetingAdd', {
                    text: payload.text,
                    change: payload.change,
                });
                const outcome = sent.ok ? (sent.outcome as GreetingOutcome) : null;
                if (outcome && 'id' in outcome) {
                    setId(outcome.id);
                    slots.set(outcome.id, slot);
                    setPaged(outcome.id);
                    setDraft(null);
                    const added = list().find((each) => each.id === outcome.id);
                    if (added) {
                        const move = { id: added.id, hash: added.hash, order: nextOrder() };
                        void props.editing.client.send('characterEditor.showGreeting', move);
                    }
                }
                return sent;
            },
            undo: props.editing.undo,
            redo: props.editing.redo,
            edited: () => props.editing.touched(part()),
            held: setHeld,
            track: (run) => props.editing.writing(run),
        });
        const slot: Slot = { key: String(made++), id, part, held, writer };
        if (first !== null) slots.set(first, slot);
        return slot;
    };
    const current = (): Slot | null => {
        const making = draft();
        if (making) return making;
        const id = shownId();
        return id === null ? null : (slots.get(id) ?? slotFor(id));
    };
    // Slots whose editors stay drawn: each shown since mount, while it is the draft or still in the list.
    const [drawn, setDrawn] = createSignal<Slot[]>([]);
    createEffect(
        () => [current(), draft(), list()] as const,
        ([shown, making, all]) => {
            const kept = (slot: Slot) => {
                const id = slot.id();
                return slot === shown || slot === making || (id !== null && all.some((each) => each.id === id));
            };
            for (const [id, slot] of slots) if (!kept(slot)) slots.delete(id);
            setDrawn((before) => {
                const now = before.filter(kept);
                return shown && !now.includes(shown) ? [...now, shown] : now;
            });
        },
    );
    createEffect(
        () => (props.reveal === null ? undefined : list().find((each) => each.id === props.reveal)),
        (greeting) => {
            if (!greeting) return;
            props.revealed();
            show(greeting).catch(props.editing.failed);
        },
    );

    const shownGreeting = () => list().find((each) => each.id === shownId());
    const add = () => {
        if (!draft()) setDraft(slotFor(null));
    };
    const [deleting, setDeleting] = createSignal<Greeting | null>(null);
    const remove = () => {
        if (draft()) {
            setDraft(null);
            return;
        }
        const greeting = shownGreeting();
        if (greeting) setDeleting(greeting);
    };
    const confirmRemove = async (greeting: Greeting) => {
        props.editing.touched(GREETINGS_PART);
        const all = list();
        const at = all.indexOf(greeting);
        const next = all[at + 1] ?? all[at - 1];
        const result = await props.editing.client.send('characterEditor.greeting', {
            op: 'delete',
            id: greeting.id,
            hash: greeting.hash,
        });
        if (!result.ok) throw text`Not deleted: ${result.error as Data}`;
        setDeleting(null);
        await show(next);
    };
    const move = async (by: -1 | 1) => {
        props.editing.touched(GREETINGS_PART);
        const greeting = shownGreeting();
        const all = list();
        const target = all[all.indexOf(greeting!) + by];
        if (!greeting || !target) return;
        const result = await props.editing.client.send('characterEditor.greeting', {
            op: 'move',
            id: greeting.id,
            hash: greeting.hash,
            side: by < 0 ? 'before' : 'after',
            target: target.id,
            targetHash: target.hash,
        });
        if (!result.ok) throw text`Not moved: ${result.error as Data}`;
    };
    const held = () => current()?.held() ?? null;
    const sameAt = () => {
        const now = held();
        return now && 'same' in now ? list().findIndex((each) => each.id === now.same) : -1;
    };
    const keyOf = (slot: Slot) => slot.key;
    const slotOf = (key: string) => drawn().find((slot) => slot.key === key);
    const alone = () => list().length < 2 && !draft();

    return (
        <UndoScope of={props.editing.scopes} part={GREETINGS_PART}>
            <Stack>
                <Row>
                    <Button
                        label={text`Previous greeting`}
                        icon="previous"
                        iconOnly
                        disabled={alone()}
                        onPress={() => pageTo(draft() ? list().length - 1 : position() - 1)}
                    />
                    <Field label={text`Greeting number`}>
                        <NumberField
                            value={position() + 1}
                            min={1}
                            max={Math.max(1, total())}
                            step={1}
                            onChange={(next) => (next >= 1 && next <= list().length ? pageTo(next - 1) : undefined)}
                        />
                    </Field>
                    <Note text={text`of ${total()}`} />
                    <Button
                        label={text`Next greeting`}
                        icon="next"
                        iconOnly
                        disabled={alone()}
                        onPress={() => pageTo(draft() ? 0 : position() + 1)}
                    />
                    <Button
                        label={text`Move the greeting earlier`}
                        icon="earlier"
                        iconOnly
                        disabled={!!draft() || position() === 0}
                        onPress={() => move(-1)}
                    />
                    <Button
                        label={text`Move the greeting later`}
                        icon="later"
                        iconOnly
                        disabled={!!draft() || position() >= list().length - 1}
                        onPress={() => move(1)}
                    />
                    <Button label={text`New greeting`} icon="add" iconOnly onPress={add} />
                    <Button
                        label={text`Delete greeting`}
                        icon="delete"
                        iconOnly
                        tone="danger"
                        disabled={!draft() && list().length === 0}
                        onPress={remove}
                    />
                    <Show when={props.editing.avatar !== NEW_CHARACTER && props.name}>
                        {(named) => (
                            <Button
                                label={text`Open all greetings`}
                                onPress={() => props.editing.old.openGreetings(props.editing.avatar, named())}
                            />
                        )}
                    </Show>
                </Row>
                <Show when={!draft() && props.count(position()) !== null}>
                    <Note text={text`~${props.count(position()) ?? 0} tokens`} />
                </Show>
                <Deck
                    shown={current()?.key ?? null}
                    views={drawn().map(keyOf)}
                    view={(key) => {
                        const slot = slotOf(key)!;
                        createEffect(
                            () => {
                                const id = slot.id();
                                if (id === null) return [];
                                return [
                                    list().find((each) => each.id === id)?.text,
                                    edits()?.includes[greetingKey(id)],
                                ];
                            },
                            () => slot.writer.heard(),
                        );
                        return (
                            <UndoScope of={props.editing.scopes} part={slot.part()}>
                                <UserTextEditor
                                    label={text`Greeting`}
                                    placeholder={text`This will be the greeting from the character that starts every chat.`}
                                    document={slot.writer.document}
                                    voice={cardVoice(props.editing.avatar, 'greeting')}
                                    find
                                />
                            </UndoScope>
                        );
                    }}
                />
                <Show when={!current()}>
                    <Note text={text`No greetings yet.`} />
                </Show>
                <Show when={held()}>
                    {(now) => (
                        <Show
                            when={'same' in now() && sameAt() >= 0}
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
                            <Status
                                tone="warning"
                                text={text`Not saved: the same as greeting ${sameAt() + 1}.`}
                                action={{
                                    label: text`Show greeting ${sameAt() + 1}`,
                                    onPress: () => show(list()[sameAt()]),
                                }}
                            />
                        </Show>
                    )}
                </Show>
                <Show when={deleting()}>
                    {(greeting) => (
                        <Dialog
                            title={text`Delete greeting`}
                            onClose={() => setDeleting(null)}
                            actions={[
                                <Button
                                    label={text`Delete`}
                                    icon="delete"
                                    tone="danger"
                                    onPress={() => confirmRemove(greeting())}
                                />,
                                <Button
                                    label={text`Cancel`}
                                    onPress={() => {
                                        setDeleting(null);
                                    }}
                                />,
                            ]}
                        >
                            <Note
                                text={
                                    view()?.greetings?.defaultId === greeting().id
                                        ? text`Are you sure you want to delete the default greeting?`
                                        : text`Are you sure you want to delete this greeting?`
                                }
                            />
                        </Dialog>
                    )}
                </Show>
            </Stack>
        </UndoScope>
    );
}
