/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import type { Along, Deleted, Group, Linked } from '@st/characters/protocol';
import { Button, Checkbox, Dialog, For, Note, Popover, Row, Show, Stack, Status } from '@st/kit';
import type { View } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';

export type DeletedCharacter = { id: string; avatar: string; name: string };
export type OldDeletion = {
    /** Those there are, read before they go. */
    describe(characters: readonly string[]): Promise<DeletedCharacter[]>;
    /** Told of those that went, and of those that came back. */
    gone(characters: readonly DeletedCharacter[]): Promise<void>;
    back(): Promise<void>;
};

type Chosen = { along: Along; keepPictures: boolean };

const amount = ({ messages, atLeast = false }: Pick<Group, 'messages'> & { atLeast?: boolean }): Text => {
    if (atLeast) return text`At least ${messages} messages`;
    return messages === 1 ? text`1 message` : text`${messages} messages`;
};

/** Whether nothing was ever written in the characters' states, so that there is nothing to ask. */
const isEmpty = ({ alone, afterOthers, shared, lorebooks, settled }: Linked) =>
    settled &&
    [alone, afterOthers].every(({ messages, atLeast }) => messages === 0 && !atLeast) &&
    shared.histories.length === 0 &&
    lorebooks.length === 0;

/** Asks what goes along with characters that are, or were, in some states. */
export function DeletionQuestion(props: {
    title: Text;
    linked: Linked;
    onDelete: (chosen: Chosen) => void;
    onClose: () => void;
}): View {
    const [alone, setAlone] = createSignal(true);
    const [afterOthers, setAfterOthers] = createSignal(false);
    // The server says only which starts these follow from, so the starts go whole.
    const [shared, setShared] = createSignal(false);
    const [keepPictures, setKeepPictures] = createSignal(true);
    const [lorebooks, setLorebooks] = createSignal<readonly string[]>([]);
    const has = (group: Group) => group.messages > 0 || group.atLeast;
    const isShared = () => props.linked.shared.histories.length > 0;
    const isAloneGoing = () => alone() || shared();
    const isAfterOthersGoing = () => afterOthers() || shared();
    const isAnyLeft = () =>
        (isShared() && !shared()) ||
        (has(props.linked.alone) && !isAloneGoing()) ||
        (has(props.linked.afterOthers) && !isAfterOthersGoing());
    const choose = () => {
        const along = {
            alone: isAloneGoing(),
            afterOthers: isAfterOthersGoing(),
            states: shared() ? props.linked.shared.histories.map((history) => ({ history, at: null })) : [],
            lorebooks: [...lorebooks()],
        };
        props.onDelete({ along, keepPictures: keepPictures() });
    };
    return (
        <Dialog
            title={props.title}
            onClose={props.onClose}
            actions={
                <>
                    <Button label={text`Delete`} icon="delete" tone="danger" onPress={choose} />
                    <Button label={text`Cancel`} onPress={props.onClose} />
                </>
            }
        >
            <Stack>
                <Stack>
                    <Note text={text`Also delete:`} />
                    <Show when={has(props.linked.alone)}>
                        <Checkbox
                            label={text`${amount(props.linked.alone)} where nobody else ever was`}
                            value={isAloneGoing()}
                            disabled={shared()}
                            onChange={(on) => void setAlone(on)}
                        />
                    </Show>
                    <Show when={has(props.linked.afterOthers)}>
                        <Checkbox
                            label={text`${amount(props.linked.afterOthers)} with nobody else, after some with others`}
                            value={isAfterOthersGoing()}
                            disabled={shared()}
                            onChange={(on) => void setAfterOthers(on)}
                        />
                    </Show>
                    <Show when={isShared()}>
                        <Checkbox
                            label={
                                props.linked.shared.states === null
                                    ? text`The messages where others were there too, with everything else from the same starts`
                                    : text`${amount({ messages: props.linked.shared.states })} where others were there too, with everything else from the same starts`
                            }
                            value={shared()}
                            onChange={(on) => void setShared(on)}
                        />
                    </Show>
                    <For each={props.linked.lorebooks}>
                        {(book) => (
                            <Checkbox
                                label={
                                    book.others
                                        ? text`The lorebook ${book.name}, which something else uses too`
                                        : text`The lorebook ${book.name}`
                                }
                                value={lorebooks().includes(book.id)}
                                onChange={(on) =>
                                    void setLorebooks((now) => [
                                        ...now.filter((id) => id !== book.id),
                                        ...(on ? [book.id] : []),
                                    ])
                                }
                            />
                        )}
                    </For>
                </Stack>
                <Show when={isAnyLeft()}>
                    <Checkbox
                        label={text`Keep the picture beside the messages that stay`}
                        value={keepPictures()}
                        onChange={(on) => void setKeepPictures(on)}
                    />
                </Show>
                <Show when={!props.linked.settled}>
                    <Status
                        tone="info"
                        text={text`Who is where is still being worked out. What isn’t known yet counts as others’.`}
                    />
                </Show>
            </Stack>
        </Dialog>
    );
}

function DeletedNotice(props: { title: Text; undo: () => Promise<void>; onClose: () => void }): View {
    return (
        <Popover title={props.title} onClose={props.onClose}>
            <Row>
                <Button
                    label={text`Undo`}
                    icon="undo"
                    onPress={async () => {
                        await props.undo();
                        props.onClose();
                    }}
                />
            </Row>
        </Popover>
    );
}

/** Deletes characters: those in no state at once, else after asking what goes along. */
export function characterDeletion(options: {
    client: AppClient;
    old: OldDeletion;
    /** Notes where the user is; what it gives takes them back there. */
    place: () => () => Promise<unknown>;
    /** Draws what `draw` gives over the page until it answers. */
    ask: <A>(draw: (answer: (value: A) => void) => View) => Promise<A>;
}) {
    const { client, old, ask } = options;
    const restored = async (characters: readonly string[], goBack: () => Promise<unknown>) => {
        let failure: Data | null = null;
        let isAnyBack = false;
        for (const entity of characters) {
            // What went along makes it all one item, under one of the names.
            // oxlint-disable-next-line no-await-in-loop -- each may bring the next ones back
            const answer: ActionResult = await client.send('bin.restore', { thing: { entity } });
            if (answer.ok) isAnyBack = true;
            else failure ??= answer.error as Data;
        }
        if (!isAnyBack && failure !== null) throw text`${failure}`;
        await goBack();
        await old.back();
    };
    /** Resolves to why they weren't deleted; null if they were, or if the user gave it up. */
    return async (ids: readonly string[]): Promise<string | null> => {
        const described = await old.describe(ids);
        const only = described.length === 1 ? (described[0]!.name as Data) : null;
        const count = ids.length;
        const goBack = options.place();
        let chosen: Chosen | undefined;
        for (;;) {
            // oxlint-disable-next-line no-await-in-loop -- until nothing is left to ask
            const answer = await client.send('characters.delete', { characters: [...ids], ...chosen });
            if (!answer.ok) return answer.error;
            const { done, linked } = answer.outcome as Deleted;
            if (done || linked === null) break;
            if (chosen === undefined && isEmpty(linked)) {
                const along = { alone: true, afterOthers: true, states: [], lorebooks: [] };
                chosen = { along, keepPictures: true };
                continue;
            }
            // oxlint-disable-next-line no-await-in-loop -- as above
            const next = await ask<Chosen | null>((close) => (
                <DeletionQuestion
                    title={only === null ? text`Delete ${count} characters` : text`Delete ${only}`}
                    linked={linked}
                    onDelete={close}
                    onClose={() => close(null)}
                />
            ));
            if (next === null) return null;
            chosen = next;
        }
        await old.gone(described);
        void ask<null>((close) => (
            <DeletedNotice
                title={only === null ? text`${count} characters were deleted` : text`${only} was deleted`}
                undo={() => restored(ids, goBack)}
                onClose={() => close(null)}
            />
        ));
        return null;
    };
}
