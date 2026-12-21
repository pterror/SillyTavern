/** @jsxImportSource @st/kit */
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { Button, Dialog, Facts, For, Note, Picker, Row, Section, Shortcut, Show, Stack, TextField } from '@st/kit';
import type { Fact, MenuAction, PickerOption, Where } from '@st/kit';
import { useCommands, useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { FOUND_VIEW, VIEW } from '../protocol.ts';
import type { FoundView, Kind, ListView, Named } from '../protocol.ts';
import { History } from './List.tsx';
import type { Line, OldPage } from './List.tsx';

// The commands whose keys the launcher hints at.
const HINTED: readonly { id: string; label: Text }[] = [
    { id: 'palette.open', label: text`Command palette` },
    { id: 'tab.new', label: text`New tab` },
];

const PAGE_OPEN = 'page.open.';

type Asking = { kind: 'rename'; line: Line } | { kind: 'delete'; line: Line };

// Empty-tab launcher, in the window's own session: new chat pickers, key hints, the pages (`page.open.*` commands), and
// recent history of all chats with pins. Picking a chat or a page opens it in the tab, or beside it (`Where`), through
// `old.go` and `openPage`, which open from the launcher's own tab (the active one may be another group's); `openPage`
// resolves to the failure, or null. `openHistory` opens the Recent history page there.
export function Launcher(props: {
    old: OldPage;
    openPage: (page: string, where: Where) => Promise<string | null>;
    openHistory: () => void;
}) {
    const { client } = useTab();
    const commands = useCommands();
    const hinted = (): Fact[] =>
        HINTED.flatMap(({ id, label }) => {
            const bindings = commands.all().find((command) => command.id === id)?.bindings ?? [];
            return bindings.length === 0
                ? []
                : [{ label, value: <Shortcut bindings={bindings.map((binding) => binding.parts)} /> }];
        });
    const pageCommands = () =>
        commands
            .all()
            .filter((command) => command.id.startsWith(PAGE_OPEN) && !command.hidden && command.when?.() !== false)
            .map((command) => command.id);
    const [hints, setHints] = createSignal(hinted());
    const [pages, setPages] = createSignal(pageCommands());
    onCleanup(
        commands.watch(() => {
            setHints(hinted());
            setPages(pageCommands());
        }),
    );
    const view = client.view<ListView>(VIEW);
    const history = () => {
        const historyView = view();
        return historyView?.of === 'all' ? historyView : null;
    };
    createEffect(view, (historyView) => {
        if (historyView !== undefined && historyView.of !== 'all')
            void client.send('recentHistory.open', { of: 'all' });
    });
    const [asking, setAsking] = createSignal<Asking | null>(null);

    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw text`Not done: ${result.error as Data}`;
    };
    const openPage = async (command: string, where: Where) => {
        const rejected = await props.openPage(command.slice(PAGE_OPEN.length), where);
        if (rejected !== null) throw text`${rejected as Data}`;
    };
    const go = async (chat: Named) => {
        const rejected = await props.old.go(chat, null, 'here');
        if (rejected !== null) throw text`${rejected as Data}`;
    };
    const place = (line: Line) => ({ chat: line.chat.owner, nodeId: line.message.nodeId });
    const actions = (line: Line): readonly MenuAction[] => [
        {
            label: line.pinned ? text`Unpin` : text`Pin`,
            icon: 'pin',
            onPress: () => send('recentHistory.pin', { ...place(line), pinned: !line.pinned }),
        },
        {
            label: text`Rename`,
            icon: 'edit',
            onPress: () => {
                setAsking({ kind: 'rename', line });
            },
        },
        {
            label: text`Delete`,
            icon: 'delete',
            tone: 'danger',
            onPress: () => {
                setAsking({ kind: 'delete', line });
            },
        },
    ];

    return (
        <Stack>
            <NewChat onGo={go} />
            <Show when={hints().length > 0}>
                <Facts facts={hints()} />
            </Show>
            <Show when={pages().length > 0}>
                <Section title={text`Pages`}>
                    <Row>
                        <For each={pages()}>
                            {(id) => <Button command={id} onOpen={(where) => openPage(id, where)} />}
                        </For>
                    </Row>
                </Section>
            </Show>
            <Section title={text`Recent chats`}>
                <Row>
                    <Button label={text`All recent history`} onPress={() => props.openHistory()} />
                </Row>
                <Show when={history()} fallback={<Note text={text`Loading…`} />}>
                    {(list) =>
                        list().entries.length + list().pinned.length > 0 ? (
                            <History
                                history={list()}
                                showChat
                                old={props.old}
                                label={text`Recent chats`}
                                actions={actions}
                            />
                        ) : (
                            <Note text={text`Nothing yet.`} />
                        )
                    }
                </Show>
            </Section>
            <Show when={asking()}>
                {(now) =>
                    now().kind === 'rename' ? (
                        <RenameLine
                            line={now().line}
                            onDone={() => setAsking(null)}
                            rename={(name) => send('recentHistory.rename', { ...place(now().line), name })}
                        />
                    ) : (
                        <Dialog
                            title={text`Delete this chat?`}
                            onClose={() => setAsking(null)}
                            actions={[
                                <Button
                                    label={text`Delete`}
                                    icon="delete"
                                    tone="danger"
                                    onPress={async () => {
                                        const line = now().line;
                                        await send('recentHistory.delete', place(line));
                                        setAsking(null);
                                        props.old.lineDeleted(line.chat);
                                    }}
                                />,
                                <Button
                                    label={text`Cancel`}
                                    onPress={() => {
                                        setAsking(null);
                                    }}
                                />,
                            ]}
                        >
                            <Note text={text`This deletes the messages that only this line of the chat holds.`} />
                        </Dialog>
                    )
                }
            </Show>
        </Stack>
    );
}

function RenameLine(props: { line: Line; onDone: () => void; rename: (name: string) => Promise<void> }) {
    const [name, setName] = createSignal<string>(props.line.label ?? '');
    const save = async () => {
        if (name().trim() === '') return;
        await props.rename(name().trim());
        props.onDone();
    };
    return (
        <Dialog
            title={text`Name this chat`}
            onClose={props.onDone}
            actions={[
                <Button label={text`Rename`} tone="primary" onPress={save} />,
                <Button label={text`Cancel`} onPress={props.onDone} />,
            ]}
        >
            <TextField
                label={text`Name`}
                value={name()}
                onChange={(typed) => {
                    setName(typed);
                }}
            />
        </Dialog>
    );
}

const GROUP_LABELS: Record<Kind, Text> = {
    character: text`Characters`,
    group: text`Groups`,
};

// One picker over characters and groups, under a heading each, searched by the server as typed; choosing one opens a
// new chat with it.
function NewChat(props: { onGo: (chat: Named) => Promise<void> }) {
    const { client } = useTab();
    const found = client.view<FoundView>(FOUND_VIEW);
    const listed = new Map<string, Named>();
    const idOf = (chat: Named) => JSON.stringify(chat.owner);
    const kindOf = (chat: Named): Kind => ('group' in chat.owner ? 'group' : 'character');
    const source = {
        search: async (query: string): Promise<readonly PickerOption[]> => {
            await client.send('recentHistory.find', { query });
            const now = found();
            if (now === undefined || now === null || now.query !== query) return [];
            for (const chat of now.chats) listed.set(idOf(chat), chat);
            return now.chats.map((chat) => ({
                id: idOf(chat),
                label: text`${chat.name}`,
                group: GROUP_LABELS[kindOf(chat)],
            }));
        },
    };
    return (
        <Picker
            label={text`New chat with a character/group…`}
            options={source}
            value={null}
            onChange={async (id) => {
                const chat = listed.get(id);
                if (chat === undefined) return;
                void client.send('recentHistory.find', { query: null });
                await props.onGo(chat);
            }}
        />
    );
}
