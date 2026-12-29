/** @jsxImportSource @st/kit */
import { createEffect, createMemo, createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';
import {
    Button,
    Deck,
    Dialog,
    Edit,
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
import type { EditCanceled, EditsView, Greeting, GreetingOutcome, GreetingsView, Part } from '../protocol.ts';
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
    isNew: boolean;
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
    const byId = createMemo(() => new Map(list().map((each) => [each.id, each])));
    // Order of the latest pager move (`showGreeting` keeps the highest). Monotonic, including across reloads, by
    // flooring at `Date.now()`.
    let lastOrder = 0;
    const nextOrder = () => (lastOrder = Math.max(lastOrder + 1, Date.now()));

    // Greeting paged to here, and its place in the list, until another window or tab shows a different one.
    const [paged, setPaged] = createSignal<{ id: number; at: number } | null>(null);
    createEffect(
        () => view()?.shown,
        (shown) => {
            setPaged((now) => (now?.id === shown ? now : null));
        },
    );
    const [draft, setDraft] = createSignal<Slot | null>(null);

    // The shown greeting's place in the list; 0 if there is none. Looked for only when it isn't where it was.
    const place = createMemo(() => {
        const now = paged();
        const all = list();
        if (now !== null && all[now.at]?.id === now.id) return now.at;
        const wanted = now?.id ?? view()?.shown;
        return Math.max(
            0,
            all.findIndex(({ id }) => id === wanted),
        );
    });
    const position = () => (draft() ? list().length : place());
    const shownGreeting = (): Greeting | undefined => list()[place()];
    const total = () => list().length + (draft() ? 1 : 0);

    // The greeting is in the page already, so nothing waits for the server to remember it as the shown one.
    const remember = async ({ id, hash }: Greeting) => {
        const result = await props.editing.client.send('characterEditor.showGreeting', {
            id,
            hash,
            order: nextOrder(),
        });
        if (!result.ok) throw text`Not shown: ${result.error as Data}`;
    };
    // `at`: where `greeting` is, or will be once a change under way is in the list.
    const show = (at: number, greeting: Greeting | undefined = list()[at]) => {
        setDraft(null);
        if (!greeting) return;
        setPaged({ id: greeting.id, at });
        remember(greeting).catch(props.editing.failed);
    };
    const pageTo = (to: number) => {
        const { length } = list();
        if (length > 0) show((to + length) % length);
    };

    // The greeting shown before the new one, to go back to.
    let shownBefore: number | null = null;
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
                const greeting = byId().get(now);
                return greeting ? { text: greeting.text, includes: edits()?.includes[greetingKey(greeting.id)] } : null;
            },
            send: async (payload) => {
                const now = id();
                if (now !== null)
                    return props.editing.client.send('characterEditor.greetingWrite', { id: now, ...payload });
                const sent = await props.editing.client.send('characterEditor.greetingAdd', {
                    text: payload.text,
                    change: payload.change,
                    ...(payload.edit === undefined ? {} : { edit: payload.edit }),
                });
                const outcome = sent.ok ? (sent.outcome as GreetingOutcome) : null;
                if (outcome && 'id' in outcome) {
                    setId(outcome.id);
                    slots.set(outcome.id, slot);
                    props.editing.writers.set(greetingKey(outcome.id), slot.writer);
                    setPaged({ id: outcome.id, at: list().length });
                    setDraft(null);
                    const added = byId().get(outcome.id);
                    if (added) {
                        const move = { id: added.id, hash: added.hash, order: nextOrder() };
                        void props.editing.client.send('characterEditor.showGreeting', move);
                    }
                }
                return sent;
            },
            cancel: async (payload) => {
                const now = id();
                // Nothing of it was stored.
                if (now === null) return { ok: true, outcome: { overwrote: false, removed: true } };
                return props.editing.client.send('characterEditor.cancel', { field: greetingKey(now), ...payload });
            },
            canceled: (outcome) => {
                props.editing.canceled(outcome);
                if (id() !== null && (outcome as EditCanceled | undefined)?.removed !== true) return;
                if (id() !== null) props.editing.touched(GREETINGS_PART);
                show(
                    Math.max(
                        0,
                        list().findIndex((each) => each.id === shownBefore),
                    ),
                );
            },
            finish: (edit) => {
                const field = greetingKey(id()!);
                void props.editing.client.send('characterEditor.finish', { field, edit });
            },
            undo: props.editing.undo,
            redo: props.editing.redo,
            edited: () => props.editing.touched(part()),
            held: setHeld,
            track: (run) => props.editing.writing(run),
        });
        const slot: Slot = { key: String(made++), id, part, held, writer, isNew: first === null };
        if (first !== null) {
            slots.set(first, slot);
            props.editing.writers.set(greetingKey(first), writer);
        }
        return slot;
    };
    const current = (): Slot | null => {
        const making = draft();
        if (making) return making;
        const id = shownGreeting()?.id;
        return id === undefined ? null : (slots.get(id) ?? slotFor(id));
    };
    // Slots whose editors stay drawn: each shown since mount, while it is the draft or still in the list.
    const [drawn, setDrawn] = createSignal<Slot[]>([]);
    createEffect(current, (shown) => {
        if (shown) setDrawn((before) => (before.includes(shown) ? before : [...before, shown]));
    });
    createEffect(
        () => [draft(), byId()] as const,
        ([making, all]) => {
            const kept = (slot: Slot) => {
                const id = slot.id();
                return slot === making || (id !== null && all.has(id));
            };
            for (const [id, slot] of slots) {
                if (kept(slot)) continue;
                slots.delete(id);
                props.editing.writers.delete(greetingKey(id));
            }
            setDrawn((before) => (before.every(kept) ? before : before.filter(kept)));
        },
    );
    createEffect(
        () => (props.reveal === null ? -1 : list().findIndex((each) => each.id === props.reveal)),
        (at) => {
            if (at < 0) return;
            props.revealed();
            show(at);
        },
    );

    const add = () => {
        if (draft()) return;
        shownBefore = shownGreeting()?.id ?? null;
        setDraft(slotFor(null));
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
        const at = all.findIndex(({ id }) => id === greeting.id);
        const next = all[at + 1];
        const result = await props.editing.client.send('characterEditor.greeting', {
            op: 'delete',
            id: greeting.id,
            hash: greeting.hash,
        });
        if (!result.ok) throw text`Not deleted: ${result.error as Data}`;
        setDeleting(null);
        if (next) show(at, next);
        else show(at - 1);
    };
    const move = async (by: -1 | 1) => {
        props.editing.touched(GREETINGS_PART);
        const greeting = shownGreeting();
        const target = list()[place() + by];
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
    const showInTab = async () => {
        const greeting = shownGreeting();
        if (!greeting) return;
        const why = await props.editing.ports.showGreeting(props.editing.character, greeting.id);
        if (why !== null) throw text`Not shown: ${why as Data}`;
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
                    <NumberField
                        label={text`Greeting number`}
                        fits
                        value={position() + 1}
                        min={1}
                        max={Math.max(1, total())}
                        step={1}
                        onChange={(next) => (next >= 1 && next <= list().length ? pageTo(next - 1) : undefined)}
                    />
                    <Note text={text`of ${total()}`} />
                    <Button
                        label={text`Next greeting`}
                        icon="next"
                        iconOnly
                        disabled={alone()}
                        onPress={() => pageTo(draft() ? 0 : position() + 1)}
                    />
                    <Button
                        label={text`Move Greeting Up`}
                        icon="earlier"
                        iconOnly
                        disabled={!!draft() || position() === 0}
                        onPress={() => move(-1)}
                    />
                    <Button
                        label={text`Move Greeting Down`}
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
                        disabled={!draft() && list().length === 0}
                        onPress={remove}
                    />
                    <Show when={props.editing.character !== NEW_CHARACTER}>
                        <Button
                            label={text`Show in Tab`}
                            disabled={!!draft() || shownGreeting() === undefined}
                            onPress={showInTab}
                        />
                    </Show>
                    <Show when={props.editing.character !== NEW_CHARACTER && props.name}>
                        {(named) => (
                            <Button
                                label={text`Open all greetings`}
                                onPress={() => props.editing.ports.openGreetings(props.editing.character, named())}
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
                                return [byId().get(id)?.text, edits()?.includes[greetingKey(id)]];
                            },
                            () => slot.writer.heard(),
                        );
                        return (
                            <UndoScope of={props.editing.scopes} part={slot.part()}>
                                <Edit of={slot.writer.editing}>
                                    <UserTextEditor
                                        label={text`Greeting`}
                                        placeholder={text`What the character says first.`}
                                        document={slot.writer.document}
                                        voice={cardVoice(props.editing.character, 'greeting')}
                                        find
                                        at={slot.isNew ? 0 : undefined}
                                    />
                                </Edit>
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
                                    onPress: () => show(sameAt()),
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
                                <Button label={text`Delete`} icon="delete" onPress={() => confirmRemove(greeting())} />,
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
