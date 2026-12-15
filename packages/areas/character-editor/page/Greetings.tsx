import { For, Show, createEffect, createSignal } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { EDITS_VIEW, GREETINGS_VIEW, greetingKey } from '../protocol.ts';
import type { EditsView, Greeting, GreetingOutcome, GreetingsView } from '../protocol.ts';
import { FieldBox } from './FieldBox.tsx';
import type { OldPage } from './ports.ts';
import { fieldWriter } from './writer.ts';
import type { FieldWriter, Held } from './writer.ts';

// A greeting the pager edits: a stored one by its id, or (`id` null) a new one, added once its first edit is written.
// A new one keeps its slot, and so its editor, once added.
type Slot = { id: number | null; writer: FieldWriter };

// The character's greetings, one at a time: paged through, written as typed, added, deleted and moved.
export function Greetings(props: {
    avatar: string;
    name: string;
    page: string;
    old: OldPage;
    count: (position: number) => number | null;
    undo: () => void;
    redo: () => void;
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
    const [held, setHeld] = createSignal<Held>(null);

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
        setHeld(null);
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
    const slotFor = (id: number | null): Slot => {
        const slot: Slot = { id, writer: null as unknown as FieldWriter };
        slot.writer = fieldWriter({
            page: props.page,
            read: () => {
                if (slot.id === null) return { text: '', includes: undefined };
                const greeting = list().find((each) => each.id === slot.id);
                return greeting ? { text: greeting.text, includes: edits()?.includes[greetingKey(greeting.id)] } : null;
            },
            send: async (payload) => {
                if (slot.id !== null) return client.send('characterEditor.greetingWrite', { id: slot.id, ...payload });
                const sent = await client.send('characterEditor.greetingAdd', {
                    text: payload.text,
                    change: payload.change,
                });
                const outcome = sent.ok ? (sent.outcome as GreetingOutcome) : null;
                if (outcome && 'id' in outcome) {
                    slot.id = outcome.id;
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
        });
        if (id !== null) slots.set(id, slot);
        return slot;
    };
    const current = (): Slot | null => {
        const making = draft();
        if (making) return making;
        const id = shownId();
        return id === null ? null : (slots.get(id) ?? slotFor(id));
    };
    createEffect(
        () => {
            const slot = current();
            const id = slot?.id ?? null;
            if (id === null) return [slot];
            return [slot, list().find((each) => each.id === id)?.text, edits()?.includes[greetingKey(id)]];
        },
        () => current()?.writer.heard(),
    );

    const shownGreeting = () => list().find((each) => each.id === shownId());
    const add = () => {
        setHeld(null);
        if (!draft()) setDraft(slotFor(null));
    };
    const remove = async () => {
        if (draft()) {
            setDraft(null);
            setHeld(null);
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
    const sameAt = () => {
        const now = held();
        return now && 'same' in now ? list().findIndex((each) => each.id === now.same) : -1;
    };

    return (
        <div class="character-editor-greetings">
            <div class="character-editor-pager" role="group" aria-label={t('Greetings')}>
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
                <button
                    type="button"
                    class="menu_button character-editor-greetings-list"
                    title={t('Open all greetings')}
                    onClick={() => props.old.openGreetings(props.avatar, props.name)}
                >
                    {t('Greetings')}
                </button>
            </div>
            <Show when={current()} fallback={<p class="character-editor-empty">{t('No greetings yet.')}</p>}>
                {(slot) => (
                    <For each={[slot()]}>
                        {(each) => (
                            <FieldBox
                                avatar={props.avatar}
                                kind="greeting"
                                label={t('Greeting')}
                                placeholder={t('This will be the greeting from the character that starts every chat.')}
                                writer={each.writer}
                                old={props.old}
                                undo={props.undo}
                                redo={props.redo}
                            />
                        )}
                    </For>
                )}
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
