import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { ask } from '@st/page/dialog';
import { FOUND_VIEW, VIEW } from '../protocol.ts';
import type { Chat, FoundView, Kind, ListView, Message, Named } from '../protocol.ts';
import { Entries } from './List.tsx';
import type { OldPage } from './List.tsx';

// What an empty tab shows, in the window's own session: new chats, the keys that open things, and every chat's recent
// history with pins. Picking a chat turns the empty tab into it; `openHistory` opens the Recent history page there.
export function Launcher(props: { old: OldPage; openHistory: () => void }) {
    const { t, commands } = useUi();
    const { client } = useTab();
    // The keys of what opens things, as bound now.
    const hinted = () =>
        [
            { id: 'palette.open', label: t('Command palette') },
            { id: 'tab.new', label: t('New tab') },
        ].flatMap(({ id, label }) => {
            const keys = commands.displayedKeys(id);
            return keys === undefined ? [] : [{ keys, label }];
        });
    const [hints, setHints] = createSignal(hinted());
    onCleanup(commands.watch(() => setHints(hinted())));
    const view = client.view<ListView>(VIEW);
    const history = () => {
        const historyView = view();
        return historyView?.of === 'all' ? historyView : null;
    };
    createEffect(view, (historyView) => {
        if (historyView !== undefined && historyView.of !== 'all')
            void client.send('recentHistory.open', { of: 'all' });
    });

    const tell = async (type: string, payload: unknown) => {
        const result = await client.send(type, payload);
        if (!result.ok) props.old.failed(result.error);
        return result.ok;
    };
    const go = async (chat: Named, nodeId: string | null) => {
        const rejected = await props.old.go(chat, nodeId);
        if (rejected !== null) props.old.failed(rejected);
    };
    const rename = async (chat: Chat, message: Message, label: string | null) => {
        const name = await ask({ kind: 'input', message: t('Name this chat'), value: label ?? '' }, t);
        if (name === null || name.trim() === '') return;
        await tell('recentHistory.rename', { chat: chat.owner, nodeId: message.nodeId, name });
    };
    const remove = async (chat: Chat, message: Message) => {
        const sure = await ask(
            {
                kind: 'confirm',
                message: t('Delete this chat?'),
                detail: t('This deletes the messages that only this line of the chat holds.'),
            },
            t,
        );
        if (sure === null) return;
        if (await tell('recentHistory.delete', { chat: chat.owner, nodeId: message.nodeId }))
            props.old.lineDeleted(chat);
    };

    return (
        <section class="launcher" aria-label={t('New tab')}>
            <NewChat onGo={(chat) => void go(chat, null)} />
            <dl class="launcher-hints">
                <For each={hints()}>
                    {(hint) => (
                        <>
                            <dt>
                                <kbd>{hint.keys}</kbd>
                            </dt>
                            <dd>{hint.label}</dd>
                        </>
                    )}
                </For>
            </dl>
            <div class="launcher-heading">
                <h3>{t('Recent chats')}</h3>
                <button type="button" class="menu_button" onClick={() => props.openHistory()}>
                    {t('All recent history')}
                </button>
            </div>
            <Show when={history()} fallback={<p class="recent-history-note">{t('Loading…')}</p>}>
                {(list) => (
                    <Show
                        when={list().entries.length + list().pinned.length > 0}
                        fallback={<p class="recent-history-note">{t('Nothing yet.')}</p>}
                    >
                        <Entries
                            client={client}
                            history={list()}
                            showChat
                            old={props.old}
                            onGo={(chat, message) => void go(chat, message.nodeId)}
                            actions={(chat, message, label, pinned) => (
                                <>
                                    <button
                                        type="button"
                                        class={[
                                            'recent-history-pin menu_button fa-solid fa-thumbtack',
                                            { active: pinned },
                                        ]}
                                        title={pinned ? t('Unpin') : t('Pin')}
                                        aria-label={pinned ? t('Unpin') : t('Pin')}
                                        aria-pressed={pinned ? 'true' : 'false'}
                                        onClick={() =>
                                            void tell('recentHistory.pin', {
                                                chat: chat.owner,
                                                nodeId: message.nodeId,
                                                pinned: !pinned,
                                            })
                                        }
                                    />
                                    <button
                                        type="button"
                                        class="recent-history-rename menu_button fa-solid fa-pen"
                                        title={t('Rename')}
                                        aria-label={t('Rename')}
                                        onClick={() => void rename(chat, message, label)}
                                    />
                                    <button
                                        type="button"
                                        class="recent-history-delete menu_button fa-solid fa-trash-can"
                                        title={t('Delete')}
                                        aria-label={t('Delete')}
                                        onClick={() => void remove(chat, message)}
                                    />
                                </>
                            )}
                        />
                    </Show>
                )}
            </Show>
        </section>
    );
}

function NewChat(props: { onGo: (chat: Named) => void }) {
    const { t } = useUi();
    const { client } = useTab();
    const found = client.view<FoundView>(FOUND_VIEW);
    const find = (kind: Kind | null, query = '') => void client.send('recentHistory.find', { kind, query });
    const kinds: { kind: Kind; label: string }[] = [
        { kind: 'character', label: t('New chat with a character…') },
        { kind: 'group', label: t('New chat with a group…') },
    ];

    return (
        <div class="launcher-new-chat">
            <div class="launcher-new-chat-kinds">
                <For each={kinds}>
                    {({ kind, label }) => (
                        <button
                            type="button"
                            class={['menu_button', { active: found()?.kind === kind }]}
                            aria-expanded={found()?.kind === kind ? 'true' : 'false'}
                            onClick={() => find(found()?.kind === kind ? null : kind)}
                        >
                            {label}
                        </button>
                    )}
                </For>
            </div>
            <Show when={found()}>
                {(picker) => (
                    <div class="launcher-new-chat-picker">
                        <input
                            type="search"
                            class="text_pole"
                            placeholder={picker().kind === 'group' ? t('Find a group') : t('Find a character')}
                            aria-label={picker().kind === 'group' ? t('Find a group') : t('Find a character')}
                            value={picker().query}
                            ref={(el: HTMLInputElement) => queueMicrotask(() => el.focus())}
                            onInput={(event) =>
                                client.write('recentHistory.find', 'find', {
                                    kind: picker().kind,
                                    query: event.currentTarget.value,
                                })
                            }
                            onKeyDown={(event) => {
                                if (event.key === 'Escape') find(null);
                            }}
                        />
                        <ul class="launcher-new-chat-found">
                            <For each={picker().chats} fallback={<li class="recent-history-note">{t('No match.')}</li>}>
                                {(chat) => (
                                    <li>
                                        <button
                                            type="button"
                                            class="menu_button"
                                            onClick={() => {
                                                find(null);
                                                props.onGo(chat);
                                            }}
                                        >
                                            {chat.name}
                                        </button>
                                    </li>
                                )}
                            </For>
                        </ul>
                    </div>
                )}
            </Show>
        </div>
    );
}
