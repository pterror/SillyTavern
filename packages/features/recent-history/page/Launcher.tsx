/** @jsxImportSource @st/kit */
import { createEffect, createSignal, onCleanup } from 'solid-js';
import {
    Button,
    Dialog,
    Facts,
    For,
    Note,
    Picker,
    Row,
    Section,
    Shortcut,
    Show,
    Stack,
    Status,
    TextField,
} from '@st/kit';
import type { Fact, MenuAction, PickerOption, Where } from '@st/kit';
import { useCommands, useTab } from '@st/page/app';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { VIEW } from '../protocol.ts';
import type { ListView } from '../protocol.ts';
import { characterFinder } from './find.ts';
import { History } from './List.tsx';
import type { Line, OldPage } from './List.tsx';

// The commands whose keys the launcher hints at.
const HINTED: readonly { id: string; label: Text }[] = [
    { id: 'palette.open', label: text`Command palette` },
    { id: 'tab.new', label: text`New tab` },
];

const PAGE_OPEN = 'page.open.';

type Asking = { kind: 'rename'; line: Line } | { kind: 'delete'; line: Line };

// Empty-tab launcher, in the window's own session: pickers for a character to go on or start anew with, or to import
// messages with, key hints, the pages (`page.open.*` commands), and the recent history with its pins. Picking a line or a
// page opens it in the tab, or beside it (`Where`), through `lastPoint` and `start` (where the character of that id was
// last, and their start), `importMessages` (the end of what was imported), `old.go` and `openPage`, which open from the launcher's own tab (the active one may be another group's) and
// resolve to the failure, or null. `openHistory` opens the Recent history page there.
export function Launcher(props: {
    old: OldPage;
    lastPoint: (character: string) => Promise<string | null>;
    start: (character: string) => Promise<string | null>;
    importMessages: (character: string) => Promise<string | null>;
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
            void client.send('recentHistory.open', { of: 'all', search: '', character: null });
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
    const opening = (open: (character: string) => Promise<string | null>) => async (character: string) => {
        const rejected = await open(character);
        if (rejected !== null) throw text`${rejected as Data}`;
    };
    const place = (line: Line) => ({ history: line.chat.history, at: line.message.nodeId });
    const lineEnd = (line: Line) => ({ history: line.chat.history, message: line.message.nodeId });
    const rename = (line: Line, name: string) => {
        const [bookmark] = line.bookmarks;
        return bookmark === undefined
            ? send('chats.bookmark', { ...lineEnd(line), name })
            : send('chats.changeBookmark', { history: line.chat.history, bookmark: bookmark.id, name });
    };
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
            <CharacterPicker
                label={text`Go to the last point with a character…`}
                onPick={opening((character) => props.lastPoint(character))}
            />
            <CharacterPicker
                label={text`Start with a character…`}
                onPick={opening((character) => props.start(character))}
            />
            <CharacterPicker
                label={text`Import messages with a character…`}
                onPick={opening((character) => props.importMessages(character))}
            />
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
            <Section title={text`Recent`}>
                <Row>
                    <Button label={text`All recent history`} onPress={() => props.openHistory()} />
                </Row>
                <Show when={history()} fallback={<Note text={text`Loading…`} />}>
                    {(list) =>
                        list().entries.length + list().pinned.length > 0 ? (
                            <History history={list()} showChat old={props.old} label={text`Recent`} actions={actions} />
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
                            rename={(name) => rename(now().line, name)}
                        />
                    ) : (
                        <Dialog
                            title={text`Delete this line?`}
                            onClose={() => setAsking(null)}
                            actions={[
                                <Button
                                    label={text`Delete`}
                                    icon="delete"
                                    tone="danger"
                                    onPress={async () => {
                                        await send('messages.delete', { ...lineEnd(now().line), what: 'line' });
                                        setAsking(null);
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
                            <Note text={text`This deletes the messages that no other line shares.`} />
                        </Dialog>
                    )
                }
            </Show>
        </Stack>
    );
}

function RenameLine(props: { line: Line; onDone: () => void; rename: (name: string) => Promise<void> }) {
    const [name, setName] = createSignal<string>(props.line.bookmarks[0]?.name ?? '');
    const [trouble, setTrouble] = createSignal<Text | null>(null);
    const save = async () => {
        if (name().trim() === '') return;
        await props.rename(name().trim());
        props.onDone();
    };
    return (
        <Dialog
            title={text`Name this line`}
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
                onConfirm={() =>
                    void save().catch((why: unknown) => setTrouble(isText(why) ? why : text`Something went wrong.`))
                }
            />
            <Show when={trouble()}>{(why) => <Status tone="error" text={why()} />}</Show>
        </Dialog>
    );
}

// Characters, searched by the server as typed. `onPick` gets the chosen one's id.
export function CharacterPicker(props: { label: Text; onPick: (character: string) => Promise<void> }) {
    const { client } = useTab();
    const find = characterFinder(client);
    const source = {
        search: async (query: string): Promise<readonly PickerOption[]> =>
            (await find(query)).map(({ id, name }) => ({ id, label: text`${name}` })),
    };
    return (
        <Picker
            label={props.label}
            placeholder={props.label}
            options={source}
            value={null}
            onChange={async (id) => {
                void client.send('recentHistory.find', { query: null });
                await props.onPick(id);
            }}
        />
    );
}
