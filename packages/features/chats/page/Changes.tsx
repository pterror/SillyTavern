/** @jsxImportSource @st/kit */
import { createMemo, untrack } from 'solid-js';
import { Button, Dialog, For, Note, Picker, Popover, Row, Section, Show, Stack } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { LOREBOOK, PRESENT } from '../protocol.ts';
import { PLAIN, kindOf, nameOf } from './kinds.tsx';
import type { ChatPage } from './model.ts';
import type { Named } from './ports.ts';

const toldOf = (page: ChatPage, id: string) => {
    const { changes } = page;
    const { key } = changes.placeOf(id);
    const [value, above] = [changes.valueOf(id), changes.above(id)];
    return { key, value, above, name: nameOf(page, key, changes.about(key), value ?? above) };
};
const titleOf = (page: ChatPage, id: string): Text => {
    const told = toldOf(page, id);
    return kindOf(page, told.key)!.title(told);
};
/** Whether there is anything to tell of it. */
const isTold = (page: ChatPage, told: ReturnType<typeof toldOf>): boolean => {
    const kind = kindOf(page, told.key);
    return kind !== null && kind.isBlank?.(told) !== true;
};
const applyingOf = (page: ChatPage, id: string): Text => {
    const told = toldOf(page, id);
    const { applying, title } = kindOf(page, told.key)!;
    return (applying ?? title)(told);
};

/**
 * What the state `at` changes: its message, or null for the start. Each is opened and changed in place. What a start
 * holds shows only while it is open, as `Applying` and what begins a new one open it.
 */
export function Changes(props: { page: ChatPage; at: string | null }): View {
    const isShown = (id: string) =>
        props.page.changes.isOpen(id) || (props.at !== null && isTold(props.page, toldOf(props.page, id)));
    const shown = () => props.page.changes.at(props.at).filter(isShown);
    return <For each={shown()}>{(id) => <OneChange page={props.page} id={id} />}</For>;
}

function OneChange(props: { page: ChatPage; id: string }): View {
    const [page, id] = untrack(() => [props.page, props.id] as const);
    const { changes } = page;
    const Controls = kindOf(page, changes.placeOf(id).key)!.controls;
    const set = (value: unknown, about: Text) => changes.set(changes.placeOf(id), value, about);
    const isHeld = createMemo(() => changes.valueOf(id) !== undefined);
    return (
        <Section
            title={titleOf(page, id)}
            collapsible
            open={changes.isOpen(id)}
            onOpenChange={(open) => changes.setOpen(id, open)}
        >
            <Show when={isHeld()}>
                {Controls && <Controls page={page} id={id} value={() => changes.valueOf(id)} set={set} />}
            </Show>
            <Row>
                <Show
                    when={isHeld()}
                    fallback={
                        <Button
                            label={text`Keep it from here on`}
                            icon="undo"
                            onPress={() => set(changes.above(id), text`It goes on applying.`)}
                        />
                    }
                >
                    <Button
                        label={text`Remove from here on`}
                        icon="delete"
                        tone="danger"
                        onPress={() => set(undefined, text`It no longer applies from there on.`)}
                    />
                </Show>
            </Row>
        </Section>
    );
}

/** What applies from the state `at` on, each leading to the state that says it, or changed from `at` on. */
export function Applying(props: { page: ChatPage; at: string | null; onClose: () => void }): View {
    const [page, here] = untrack(() => [props.page, props.at] as const);
    const { changes } = page;
    // What applied before doesn't matter here, so an emptied note is as blank as a new one.
    const told = () => changes.applying(here).filter((id) => isTold(page, { ...toldOf(page, id), above: undefined }));
    const change = (id: string) => {
        page.begin(here, changes.placeOf(id).key, changes.valueOf(id));
        props.onClose();
    };
    const rowOf = (at: string | null) => page.rows().find(({ message }) => message !== null && message.message === at);
    const go = (id: string) => {
        const { at } = changes.placeOf(id);
        const row = at === null ? page.rows()[0] : rowOf(at);
        changes.setOpen(id, true);
        if (row) page.reveal(row.key);
        props.onClose();
    };
    const sinceOf = (id: string): Text => {
        const { at } = changes.placeOf(id);
        if (at === null) return text`From the start`;
        const row = rowOf(at);
        const number = row && page.numberOf(row.key);
        return number == null ? text`From further up` : text`From message #${number}`;
    };
    return (
        <Popover title={text`What applies here`} onClose={props.onClose}>
            <Stack>
                <For each={told()} fallback={<Note text={text`Nothing is set on this line.`} />}>
                    {(id) => (
                        <Row>
                            <Button label={applyingOf(page, id)} onPress={() => go(id)} />
                            <Note text={sinceOf(id)} />
                            <Show when={changes.placeOf(id).at !== here}>
                                <Button label={text`Change from here on`} icon="edit" onPress={() => change(id)} />
                            </Show>
                        </Row>
                    )}
                </For>
            </Stack>
        </Popover>
    );
}

/** Chooses what the state `at` is to hold from there on: somebody present, a lorebook, or another text or number. */
export function Adding(props: {
    page: ChatPage;
    at: string | null;
    what: 'person' | 'lorebook' | 'other';
    onClose: () => void;
}): View {
    const [page, at, what] = untrack(() => [props.page, props.at, props.what] as const);
    const { changes, ports } = page;
    const add = async (key: string, value: unknown, name: Data, about: Text) => {
        if (changes.valueAt(at, key) !== undefined) throw text`${name} is here already.`;
        changes.named(key, name);
        await changes.set({ at, key }, value, about);
        // At a start, only what is open shows.
        if (at === null) changes.setOpen(changes.idOf({ at, key }), true);
        props.onClose();
    };
    const unusedBooks = () => ports.lorebooks().filter(({ id }) => changes.valueAt(at, `${LOREBOOK}${id}`) !== true);
    const others = () => Object.entries(PLAIN).filter(([key]) => changes.valueAt(at, key) === undefined);
    // The names of those offered, by id.
    const offered = new Map<string, Data>();
    const optionsOf = (things: readonly Named[]) => {
        for (const { id, name } of things) offered.set(id, name);
        return things.map(({ id, name }) => ({ id, label: text`${name}` }));
    };
    switch (what) {
        case 'person': {
            const find = ports.characters(page.client);
            return (
                <Dialog title={text`Add somebody from here on`} onClose={props.onClose}>
                    <Picker
                        label={text`Character`}
                        placeholder={text`Type a name`}
                        options={{ search: async (query) => optionsOf(await find(query)) }}
                        value={null}
                        onChange={(id) => {
                            const name = offered.get(id)!;
                            return add(`${PRESENT}${id}`, {}, name, text`${name} is here from there on.`);
                        }}
                    />
                </Dialog>
            );
        }
        case 'lorebook':
            return (
                <Dialog title={text`Use a lorebook from here on`} onClose={props.onClose}>
                    <Stack>
                        <For each={unusedBooks()} fallback={<Note text={text`There is no other lorebook.`} />}>
                            {({ id, name }) => (
                                <Button
                                    label={text`${name}`}
                                    onPress={() =>
                                        add(`${LOREBOOK}${id}`, true, name, text`${name} is in use from there on.`)
                                    }
                                />
                            )}
                        </For>
                    </Stack>
                </Dialog>
            );
        case 'other':
            return (
                <Dialog title={text`Set something from here on`} onClose={props.onClose}>
                    <Stack>
                        <For each={others()}>
                            {([key, { label, fresh }]) => (
                                <Button
                                    label={label}
                                    onPress={() => {
                                        page.begin(at, key, fresh);
                                        props.onClose();
                                    }}
                                />
                            )}
                        </For>
                    </Stack>
                </Dialog>
            );
    }
}

/** Those present, muted or not, each to be the one who replies next. */
export function Choosing(props: { page: ChatPage; onClose: () => void }): View {
    const page = untrack(() => props.page);
    return (
        <Dialog title={text`Who replies?`} onClose={props.onClose}>
            <Stack>
                <For each={page.line.present()}>
                    {({ id, name, muted }) => (
                        <Button
                            label={muted ? text`${name}, muted` : text`${name}`}
                            look={id}
                            onPress={() => {
                                props.onClose();
                                page.attempt(null, () => page.send({ speaker: id }));
                            }}
                        />
                    )}
                </For>
            </Stack>
        </Dialog>
    );
}
