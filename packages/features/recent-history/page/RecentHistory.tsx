/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Note, Page, Row, Show, Status, Tabs, TextField } from '@st/kit';
import type { Child } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { VIEW } from '../protocol.ts';
import type { ListView, Of } from '../protocol.ts';
import { CharacterPicker } from './Launcher.tsx';
import { History } from './List.tsx';
import type { OldPage } from './List.tsx';

const OF_LABELS: Record<Of, Text> = { line: text`From here`, all: text`Everything` };

const emptyText = (history: ListView): Text => {
    if (history.of === 'line' && !history.chatOpen) return text`The tab isn’t anywhere yet.`;
    if (history.search.trim() === '') return text`Nothing yet.`;
    return history.of === 'line'
        ? text`Nothing here has “${history.search as Data}”.`
        : text`Nothing has “${history.search as Data}”. Only whole words are found.`;
};

// Recent history page: of the line acted for, or of everything, which it always is when not acting on a chat tab.
// `importMessages`: from files the user chooses, with the character of that id; resolves to the failure, or null.
export function RecentHistory(props: { old: OldPage; importMessages: (character: string) => Promise<string | null> }) {
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);
    const [refused, setRefused] = createSignal<Text | null>(null);

    const open = async (asked: { of?: Of; search?: string; character?: string | null }) => {
        const shown = await client.send('recentHistory.open', asked);
        setRefused(shown.ok ? null : text`${shown.error as Data}`);
    };

    // What is typed; null once the list is of it.
    const [typed, setTyped] = createSignal<string | null>(null);
    // The next search; what is typed while one runs replaces it.
    let next: string | null = null;
    let isSearching = false;
    const search = (query: string) => {
        setTyped(query);
        next = query;
        if (!isSearching) void searchOn();
    };
    const searchOn = async () => {
        isSearching = true;
        while (next !== null) {
            const query = next;
            next = null;
            await open({ search: query });
        }
        isSearching = false;
        setTyped(null);
    };

    const list = (history: () => ListView): Child => (
        <Show
            when={history().entries.length + history().pinned.length > 0}
            fallback={<Note text={emptyText(history())} />}
        >
            <History
                history={history()}
                showChat={history().of === 'all'}
                old={props.old}
                label={OF_LABELS[history().of]}
            />
        </Show>
    );

    return (
        <Page
            title={text`Recent history`}
            status={<Show when={refused()}>{(said) => <Status tone="error" text={said()} />}</Show>}
        >
            <Row>
                <TextField
                    label={text`Search`}
                    kind="search"
                    value={typed() ?? view()?.search ?? ''}
                    onChange={search}
                />
                <Show when={view()?.of === 'all'}>
                    <Show
                        when={view()?.character}
                        fallback={
                            <CharacterPicker
                                label={text`Only with a character…`}
                                onPick={(character) => open({ character })}
                            />
                        }
                    >
                        {(character) => (
                            <Button
                                label={text`Only with ${character().name}`}
                                icon="clear"
                                onPress={() => open({ character: null })}
                            />
                        )}
                    </Show>
                </Show>
                <CharacterPicker
                    label={text`Import messages with a character…`}
                    onPick={async (character) => {
                        const rejected = await props.importMessages(character);
                        if (rejected !== null) throw text`${rejected as Data}`;
                    }}
                />
            </Row>
            <Show when={typed() !== null}>
                <Status tone="busy" text={text`Searching…`} />
            </Show>
            <Show when={view()} fallback={<Note text={text`Loading…`} />}>
                {(history) => (
                    <Show when={history().bound} fallback={list(history)}>
                        <Tabs
                            label={text`Recent history of`}
                            tabs={(['line', 'all'] as const).map((of) => ({ id: of, label: OF_LABELS[of] }))}
                            selected={history().of}
                            onSelect={(id) => {
                                if (id !== history().of) void open({ of: id as Of });
                            }}
                            panel={(id) => (
                                <Show
                                    when={history().of === id ? history() : undefined}
                                    fallback={<Note text={text`Loading…`} />}
                                >
                                    {(shown) => list(shown)}
                                </Show>
                            )}
                        />
                    </Show>
                )}
            </Show>
        </Page>
    );
}
