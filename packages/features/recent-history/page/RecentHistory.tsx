/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Note, Page, Show, Status, Tabs } from '@st/kit';
import type { Child } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { VIEW } from '../protocol.ts';
import type { ListView, Of } from '../protocol.ts';
import { History } from './List.tsx';
import type { OldPage } from './List.tsx';

const OF_LABELS: Record<Of, Text> = { chat: text`This chat`, all: text`All chats` };

// Recent history page: of the chat acted for, or of all chats. Shows all chats when not acting on a chat tab.
export function RecentHistory(props: { old: OldPage }) {
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);
    const [refused, setRefused] = createSignal<Text | null>(null);

    const show = (of: Of) => {
        if (of === view()?.of) return;
        void client.send('recentHistory.open', { of }).then((shown) => {
            setRefused(shown.ok ? null : text`${shown.error as Data}`);
        });
    };

    const list = (history: ListView): Child =>
        history.entries.length + history.pinned.length > 0 ? (
            <History history={history} showChat={history.of === 'all'} old={props.old} label={OF_LABELS[history.of]} />
        ) : (
            <Note text={history.of === 'chat' && !history.chatOpen ? text`No chat is open.` : text`Nothing yet.`} />
        );

    return (
        <Page
            title={text`Recent history`}
            status={<Show when={refused()}>{(said) => <Status tone="error" text={said()} />}</Show>}
        >
            <Show when={view()} fallback={<Note text={text`Loading…`} />}>
                {(history) => (
                    <Show when={history().bound} fallback={list(history())}>
                        <Tabs
                            label={text`Recent history of`}
                            tabs={(['chat', 'all'] as const).map((of) => ({ id: of, label: OF_LABELS[of] }))}
                            selected={history().of}
                            onSelect={(id) => show(id as Of)}
                            panel={(id) => (
                                <Show
                                    when={history().of === id ? history() : undefined}
                                    fallback={<Note text={text`Loading…`} />}
                                >
                                    {(shown) => list(shown())}
                                </Show>
                            )}
                        />
                    </Show>
                )}
            </Show>
        </Page>
    );
}
