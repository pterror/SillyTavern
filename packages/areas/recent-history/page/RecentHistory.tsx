import { Show } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { Chat, ListView, Message, Of } from '../protocol.ts';
import { Entries } from './List.tsx';
import type { OldPage } from './List.tsx';

// Recent history, drawn in its page tab: of the chat the tab acts for, or of every chat; a tab acting on no chat tab
// shows every chat's.
export function RecentHistory(props: { old: OldPage }) {
    const { t } = useUi();
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);

    const show = (of: Of) => {
        if (of === view()?.of) return;
        void client.send('recentHistory.open', { of }).then((shown) => {
            if (!shown.ok) props.old.failed(shown.error);
        });
    };

    const go = async (chat: Chat, message: Message) => {
        const rejected = await props.old.go(chat, message.nodeId);
        if (rejected !== null) props.old.failed(rejected);
    };

    const ofButton = (of: Of, label: string) => (
        <button
            type="button"
            role="tab"
            class={['menu_button', { active: view()?.of === of }]}
            aria-selected={view()?.of === of ? 'true' : 'false'}
            onClick={() => show(of)}
        >
            {label}
        </button>
    );

    return (
        <section class="recent-history" aria-label={t('Recent history')}>
            <header class="recent-history-header">
                <h3>{t('Recent history')}</h3>
                <Show when={view()?.bound}>
                    <div class="recent-history-of" role="tablist">
                        {ofButton('chat', t('This chat'))}
                        {ofButton('all', t('All chats'))}
                    </div>
                </Show>
            </header>
            <Show when={view()} fallback={<p class="recent-history-note">{t('Loading…')}</p>}>
                {(history) => (
                    <Show
                        when={history().entries.length + history().pinned.length > 0}
                        fallback={
                            <p class="recent-history-note">
                                {history().of === 'chat' && !history().chatOpen
                                    ? t('No chat is open.')
                                    : t('Nothing yet.')}
                            </p>
                        }
                    >
                        <Entries
                            client={client}
                            history={history()}
                            showChat={history().of === 'all'}
                            old={props.old}
                            onGo={(chat, message) => void go(chat, message)}
                        />
                    </Show>
                )}
            </Show>
        </section>
    );
}
