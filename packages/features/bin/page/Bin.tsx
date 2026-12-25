/** @jsxImportSource @st/kit */
import { Button, DateTime, Dialog, Facts, Note, Page, Show, Stack, Status, TreeGrid } from '@st/kit';
import type { TreeRow, View } from '@st/kit';
import { useTab } from '@st/page/app';
import { createEffect, createSignal } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { KINDS } from '../protocol.ts';
import type { Item, Kind } from '../protocol.ts';

// The server counts what belongs to every item of a page before it answers.
const PAGE_SIZE = 30;

const KIND_LABELS: Record<Kind, Text> = {
    character: text`Character`,
    history: text`Chat history`,
    line: text`Messages`,
    lorebook: text`Lorebook`,
    entry: text`Lorebook entry`,
};

const counted = (kind: Kind, count: number): Text => {
    const one = count === 1;
    switch (kind) {
        case 'character':
            return one ? text`${count} character` : text`${count} characters`;
        case 'history':
            return one ? text`${count} chat history` : text`${count} chat histories`;
        case 'line':
            return one ? text`${count} branch of messages` : text`${count} branches of messages`;
        case 'lorebook':
            return one ? text`${count} lorebook` : text`${count} lorebooks`;
        case 'entry':
            return one ? text`${count} lorebook entry` : text`${count} lorebook entries`;
    }
};

const joined = (parts: readonly Text[], by: Text): Text | null =>
    parts.reduce<Text | null>((all, part) => (all === null ? part : text`${all}${by}${part}`), null);

const amount = (bytes: number): Text => {
    if (bytes < 1000) return text`${bytes} B`;
    if (bytes < 1e6) return text`${Math.round(bytes / 1000)} KB`;
    return bytes < 1e9 ? text`${Math.round(bytes / 1e5) / 10} MB` : text`${Math.round(bytes / 1e8) / 10} GB`;
};
const sizeOf = ({ bytes, counting }: Item): Text =>
    counting ? text`More than ${amount(bytes)}` : text`About ${amount(bytes)}`;

const peopleOf = (item: Item): Text | null =>
    joined(
        item.people.map((name) => text`${name}`),
        text`, `,
    );
const titleOf = (item: Item): Text => {
    if (item.name !== null && item.name !== '') return text`${item.name}`;
    const people = peopleOf(item);
    if (people === null) return KIND_LABELS[item.kind];
    return item.kind === 'line' ? text`Messages with ${people}` : text`Chat with ${people}`;
};
const insideOf = (item: Item): Text | null =>
    joined(
        KINDS.flatMap((kind) => {
            const count = item.inside[kind] ?? 0;
            return count === 0 ? [] : [counted(kind, count)];
        }),
        text`, `,
    );

type Asked = { readonly erase: Item } | 'all';

/** What was deleted, newest first, until it is restored or deleted for good. */
export function Bin(props: {
    /** `bin.list`; rejects with an Error for the user. */
    list: (page: { after: string | null; limit: number }) => Promise<Item[]>;
    /** Shows what came back wherever the page holds a list of its own. */
    restored: () => Promise<unknown>;
}): View {
    const { client, active } = useTab();
    const [items, setItems] = createSignal<readonly Item[] | null>(null);
    const [more, setMore] = createSignal(false);
    const [failure, setFailure] = createSignal<Text | null>(null);
    const [opened, setOpened] = createSignal<Item | null>(null);
    const [asked, setAsked] = createSignal<Asked | null>(null);

    // Only the latest read counts: a restore or a deletion rereads while the next page may be on its way.
    let latest = 0;
    let isReading = false;
    const read = async (from: readonly Item[], limit: number) => {
        const mine = ++latest;
        isReading = true;
        try {
            const next = await props.list({ after: from.at(-1)?.cursor ?? null, limit });
            if (mine !== latest) return;
            setItems([...from, ...next]);
            setMore(next.length === limit);
            setFailure(null);
        } catch (error) {
            if (mine === latest) setFailure(text`Not read: ${(error as Error).message as Data}`);
        } finally {
            if (mine === latest) isReading = false;
        }
    };
    const reread = () => read([], PAGE_SIZE);
    createEffect(active, (isShown) => {
        if (isShown) void reread();
    });

    const send = async (type: string, payload: unknown) => {
        const answer = await client.send(type, payload);
        if (!answer.ok) throw text`${answer.error as Data}`;
    };
    const restore = async (item: Item) => {
        await send('bin.restore', { thing: item.thing });
        setOpened(null);
        await Promise.all([reread(), props.restored()]);
    };
    const erase = async (what: Asked) => {
        if (what === 'all') await send('bin.emptyAll', {});
        else await send('bin.empty', { thing: what.erase.thing });
        setAsked(null);
        await reread();
    };
    const ask = (what: Asked) => {
        setOpened(null);
        setAsked(what);
    };

    const row = (cursor: string): TreeRow => {
        const item = items()?.find((each) => each.cursor === cursor);
        if (item === undefined) return { title: text`` };
        const inside = insideOf(item);
        return {
            title: titleOf(item),
            meta: <DateTime at={item.time} />,
            text:
                joined(
                    [
                        KIND_LABELS[item.kind],
                        ...(inside === null ? [] : [text`with ${inside}`]),
                        sizeOf(item),
                        ...(item.start === '' ? [] : [text`${item.start}`]),
                    ],
                    text` · `,
                ) ?? undefined,
        };
    };
    const found = (cursor: string) => items()?.find((each) => each.cursor === cursor);

    return (
        <Page
            title={text`Recycle bin`}
            actions={
                <Button
                    label={text`Empty the recycle bin`}
                    icon="delete"
                    tone="danger"
                    disabled={(items()?.length ?? 0) === 0}
                    onPress={() => ask('all')}
                />
            }
            status={
                <Show when={failure()}>
                    {(why) => <Status tone="error" text={why()} action={{ label: text`Try again`, onPress: reread }} />}
                </Show>
            }
        >
            <Show when={items()} fallback={<Note text={text`Loading…`} />}>
                {(all) => (
                    <Show
                        when={all().length > 0}
                        fallback={<Note text={text`Nothing is here. What you delete comes here first.`} />}
                    >
                        <TreeGrid
                            label={text`Deleted`}
                            rows={all().map((item) => item.cursor)}
                            row={row}
                            onOpen={(cursor) => {
                                setOpened(found(cursor) ?? null);
                            }}
                            actions={(cursor) => {
                                const item = found(cursor);
                                if (item === undefined) return [];
                                return [
                                    { label: text`Restore`, icon: 'undo', onPress: () => restore(item) },
                                    {
                                        label: text`Delete for good…`,
                                        icon: 'delete',
                                        tone: 'danger',
                                        onPress: () => ask({ erase: item }),
                                    },
                                ];
                            }}
                            onLoadMore={
                                more()
                                    ? () => {
                                          if (!isReading) void read(all(), PAGE_SIZE);
                                      }
                                    : undefined
                            }
                        />
                    </Show>
                )}
            </Show>
            <Show when={opened()}>
                {(item) => (
                    <Dialog
                        title={titleOf(item())}
                        onClose={() => setOpened(null)}
                        actions={[
                            <Button label={text`Restore`} icon="undo" tone="primary" onPress={() => restore(item())} />,
                            <Button
                                label={text`Delete for good…`}
                                icon="delete"
                                tone="danger"
                                onPress={() => ask({ erase: item() })}
                            />,
                        ]}
                    >
                        <Stack>
                            <Facts
                                facts={[
                                    { label: text`What it is`, value: KIND_LABELS[item().kind] },
                                    ...[peopleOf(item())].flatMap((people) =>
                                        people === null ? [] : [{ label: text`With`, value: people }],
                                    ),
                                    { label: text`Deleted`, value: <DateTime at={item().time} /> },
                                    { label: text`Belongs to it`, value: insideOf(item()) ?? text`Nothing else` },
                                    { label: text`Size`, value: sizeOf(item()) },
                                ]}
                            />
                            <Show when={item().start !== ''}>
                                <Note text={text`${item().start}`} />
                            </Show>
                        </Stack>
                    </Dialog>
                )}
            </Show>
            <Show when={asked()}>
                {(what) => (
                    <Dialog
                        title={what() === 'all' ? text`Empty the recycle bin` : text`Delete for good`}
                        onClose={() => setAsked(null)}
                        actions={[
                            <Button
                                label={what() === 'all' ? text`Delete everything in it` : text`Delete for good`}
                                icon="delete"
                                tone="danger"
                                onPress={() => erase(what())}
                            />,
                            <Button label={text`Cancel`} onPress={() => void setAsked(null)} />,
                        ]}
                    >
                        <Note text={question(what())} />
                    </Dialog>
                )}
            </Show>
        </Page>
    );
}

const question = (what: Asked): Text => {
    if (what === 'all') return text`Everything in the recycle bin is deleted for good. This can’t be undone.`;
    const inside = insideOf(what.erase);
    return inside === null
        ? text`Delete *${titleOf(what.erase)}* for good? This can’t be undone.`
        : text`Delete *${titleOf(what.erase)}* for good, with ${inside}? This can’t be undone.`;
};
