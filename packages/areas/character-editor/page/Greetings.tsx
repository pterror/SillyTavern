import { For, Show, createEffect, createSignal } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import type { Accessor } from 'solid-js';
import { EDITS_VIEW, GREETINGS_PART, GREETINGS_VIEW, NEW_CHARACTER, greetingKey } from '../protocol.ts';
import type { EditsView, Greeting, GreetingOutcome, GreetingsView } from '../protocol.ts';
import { FieldBox } from './FieldBox.tsx';
import type { OldPage } from './ports.ts';
import { fieldWriter } from './writer.ts';
import type { FieldWriter, Held } from './writer.ts';

// A greeting the pager edits: a stored one by its id, or (`id` null) a new one, added once its first edit is written.
// A new one keeps its slot, and so its editor, once added. `held`: its text the server held back unsaved.
type Slot = { id: Accessor<number | null>; held: Accessor<Held>; writer: FieldWriter };

// The character's greetings, one at a time: paged through, written as typed, added, deleted and moved. Each greeting
// shown keeps its editor while it is in the list, so what it has unsaved (a text held back, a write refused as stale
// and written again) stays with it when the pager moves away and back. `reveal`: a greeting to page to once the list
// has it, which `revealed` then forgets. `track`: is given each greeting's runs of writes (`fieldWriter`).
export function Greetings(props: {
    avatar: string;
    name: string;
    page: string;
    old: OldPage;
    count: (position: number) => number | null;
    reveal: number | null;
    revealed: () => void;
    undo: () => void;
    redo: () => void;
    track: (run: Promise<void>) => void;
}) {
    const { t } = useUi();
    const client = useTab().client;
    const view = client.view<GreetingsView>(GREETINGS_VIEW);
    const edits = client.view<EditsView>(EDITS_VIEW);
    const list = (): Greeting[] => view()?.greetings?.list ?? [];
    // The place of the latest move of the pager among this page's, which the server keeps the last of
    // (`showGreeting`): increasing, also across reloads.
    let lastOrder = 0;
    const nextOrder = () => (lastOrder = Math.max(lastOrder + 1, Date.now()));

    // The greeting paged to here, until the view has the move.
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

    const show = (greeting: Greeting | undefined) => {
        setDraft(null);
        if (!greeting) return;
        setPaged(greeting.id);
        const move = { id: greeting.id, hash: greeting.hash, order: nextOrder() };
        void client.send('characterEditor.showGreeting', move).then((result) => {
            if (!result.ok) props.old.failed(result.error);
        });
    };
    const page = (to: number) => {
        const all = list();
        if (all.length === 0) return;
        show(all[((to % all.length) + all.length) % all.length]);
    };

    const slots = new Map<number, Slot>();
    const slotFor = (first: number | null): Slot => {
        const [id, setId] = createSignal(first);
        const [held, setHeld] = createSignal<Held>(null);
        const writer = fieldWriter({
            page: props.page,
            read: () => {
                const now = id();
                if (now === null) return { text: '', includes: undefined };
                const greeting = list().find((each) => each.id === now);
                return greeting ? { text: greeting.text, includes: edits()?.includes[greetingKey(greeting.id)] } : null;
            },
            send: async (payload) => {
                const now = id();
                if (now !== null) return client.send('characterEditor.greetingWrite', { id: now, ...payload });
                const sent = await client.send('characterEditor.greetingAdd', {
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
                        void client.send('characterEditor.showGreeting', move);
                    }
                }
                return sent;
            },
            failed: (error) => props.old.failed(error),
            held: setHeld,
            track: (run) => props.track(run),
        });
        const slot: Slot = { id, held, writer };
        if (first !== null) slots.set(first, slot);
        return slot;
    };
    const current = (): Slot | null => {
        const making = draft();
        if (making) return making;
        const id = shownId();
        return id === null ? null : (slots.get(id) ?? slotFor(id));
    };
    // The slots whose editors are drawn: each shown since the page was, while it is the draft or in the list.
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
            show(greeting);
        },
    );

    const shownGreeting = () => list().find((each) => each.id === shownId());
    const add = () => {
        if (!draft()) setDraft(slotFor(null));
    };
    const remove = async () => {
        if (draft()) {
            setDraft(null);
            return;
        }
        const greeting = shownGreeting();
        if (!greeting) return;
        const isDefault = view()?.greetings?.defaultId === greeting.id;
        const question = isDefault
            ? t('Are you sure you want to delete the default greeting?')
            : t('Are you sure you want to delete this greeting?');
        if (!(await props.old.confirm(question))) return;
        const all = list();
        const at = all.indexOf(greeting);
        const next = all[at + 1] ?? all[at - 1];
        const result = await client.send('characterEditor.greeting', {
            op: 'delete',
            id: greeting.id,
            hash: greeting.hash,
        });
        if (!result.ok) props.old.failed(result.error);
        else show(next);
    };
    const move = (by: -1 | 1) => {
        const greeting = shownGreeting();
        const all = list();
        const target = all[all.indexOf(greeting!) + by];
        if (!greeting || !target) return;
        void client
            .send('characterEditor.greeting', {
                op: 'move',
                id: greeting.id,
                hash: greeting.hash,
                side: by < 0 ? 'before' : 'after',
                target: target.id,
                targetHash: target.hash,
            })
            .then((result) => {
                if (!result.ok) props.old.failed(result.error);
            });
    };
    const held = () => current()?.held() ?? null;
    const sameAt = () => {
        const now = held();
        return now && 'same' in now ? list().findIndex((each) => each.id === now.same) : -1;
    };

    return (
        <div class="character-editor-greetings">
            <div class="character-editor-pager" role="group" aria-label={t('Greetings')} data-field={GREETINGS_PART}>
                <button
                    type="button"
                    class="menu_button fa-solid fa-chevron-left character-editor-greeting-prev"
                    title={t('Previous greeting')}
                    aria-label={t('Previous greeting')}
                    disabled={list().length < 2 && !draft()}
                    onClick={() => page(draft() ? list().length - 1 : position() - 1)}
                />
                <input
                    type="number"
                    class="text_pole character-editor-greeting-number"
                    min="1"
                    max={total()}
                    value={position() + 1}
                    aria-label={t('Greeting number')}
                    onChange={(event) => {
                        const to = Number(event.currentTarget.value) - 1;
                        if (Number.isInteger(to) && to >= 0 && to < list().length) page(to);
                        else event.currentTarget.value = String(position() + 1);
                    }}
                />
                <span class="character-editor-greeting-total">/ {total()}</span>
                <Show when={!draft() && props.count(position()) !== null}>
                    <small class="character-editor-count">
                        {t('~${0} tokens').replace('${0}', String(props.count(position())))}
                    </small>
                </Show>
                <button
                    type="button"
                    class="menu_button fa-solid fa-chevron-right character-editor-greeting-next"
                    title={t('Next greeting')}
                    aria-label={t('Next greeting')}
                    disabled={list().length < 2 && !draft()}
                    onClick={() => page(draft() ? 0 : position() + 1)}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-arrow-left character-editor-greeting-earlier"
                    title={t('Move the greeting earlier')}
                    aria-label={t('Move the greeting earlier')}
                    disabled={!!draft() || position() === 0}
                    onClick={() => move(-1)}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-arrow-right character-editor-greeting-later"
                    title={t('Move the greeting later')}
                    aria-label={t('Move the greeting later')}
                    disabled={!!draft() || position() >= list().length - 1}
                    onClick={() => move(1)}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-plus character-editor-greeting-add"
                    title={t('New greeting')}
                    aria-label={t('New greeting')}
                    onClick={add}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-trash-can danger-button character-editor-greeting-delete"
                    title={t('Delete greeting')}
                    aria-label={t('Delete greeting')}
                    disabled={!draft() && list().length === 0}
                    onClick={() => void remove()}
                />
                <Show when={props.avatar !== NEW_CHARACTER}>
                    <button
                        type="button"
                        class="menu_button character-editor-greetings-list"
                        title={t('Open all greetings')}
                        onClick={() => props.old.openGreetings(props.avatar, props.name)}
                    >
                        {t('Greetings')}
                    </button>
                </Show>
            </div>
            <For each={drawn()}>
                {(slot) => {
                    createEffect(
                        () => {
                            const id = slot.id();
                            if (id === null) return [];
                            return [list().find((each) => each.id === id)?.text, edits()?.includes[greetingKey(id)]];
                        },
                        () => slot.writer.heard(),
                    );
                    return (
                        <div
                            class="character-editor-greeting"
                            data-field={slot.id() === null ? undefined : greetingKey(slot.id()!)}
                            hidden={current() !== slot}
                        >
                            <FieldBox
                                avatar={props.avatar}
                                kind="greeting"
                                label={t('Greeting')}
                                placeholder={t('This will be the greeting from the character that starts every chat.')}
                                find
                                writer={slot.writer}
                                old={props.old}
                                undo={props.undo}
                                redo={props.redo}
                            />
                        </div>
                    );
                }}
            </For>
            <Show when={!current()}>
                <p class="character-editor-empty">{t('No greetings yet.')}</p>
            </Show>
            <Show when={held()}>
                {(now) => (
                    <p class="character-editor-held" role="status">
                        {'blank' in now()
                            ? t('Not saved: a greeting can’t be empty. Delete it instead.')
                            : t('Not saved: the same as greeting')}{' '}
                        <Show when={sameAt() >= 0}>
                            <a
                                href="#"
                                class="character-editor-same-link"
                                onClick={(event) => {
                                    event.preventDefault();
                                    show(list()[sameAt()]);
                                }}
                            >
                                {sameAt() + 1}
                            </a>
                        </Show>
                    </p>
                )}
            </Show>
        </div>
    );
}
