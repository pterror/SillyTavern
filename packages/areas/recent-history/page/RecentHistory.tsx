import { Show, onCleanup, onSettled } from 'solid-js';
import { useUi } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { Chat, ListView, Message, Of } from '../protocol.ts';
import { Entries } from './List.tsx';
import type { OldPage } from './List.tsx';

export function RecentHistory(props: {
    openHistory: Of | null;
    old: OldPage;
    onShow: (of: Of) => void;
    onClose: () => void;
}) {
    return (
        <Show when={props.openHistory}>
            {(of) => <Panel of={of()} old={props.old} onShow={props.onShow} onClose={props.onClose} />}
        </Show>
    );
}

function Panel(props: { of: Of; old: OldPage; onShow: (of: Of) => void; onClose: () => void }) {
    const { client, t } = useUi();
    const view = client.view<ListView>(VIEW);
    const list = () => {
        const historyView = view();
        return historyView?.of === props.of ? historyView : null;
    };
    let dialog: HTMLDialogElement | undefined;

    onSettled(() => {
        dialog?.showModal();
        props.old.dialogsChanged();
    });
    onCleanup(() => {
        dialog?.close();
        props.old.dialogsChanged();
    });

    const close = () => {
        props.onClose();
    };

    const show = (of: Of) => {
        if (of !== props.of) props.onShow(of);
    };

    const go = async (chat: Chat, message: Message) => {
        const rejected = await props.old.go(chat, message.nodeId);
        if (rejected !== null) {
            props.old.failed(rejected);
            return;
        }
        close();
    };

    return (
        <dialog
            ref={(el: HTMLDialogElement) => (dialog = el)}
            class="popup recent-history"
            aria-label={t('Recent history')}
            onCancel={(event) => {
                event.preventDefault();
                close();
            }}
        >
            <div class="popup-body">
                <header class="recent-history-header">
                    <h3>{t('Recent history')}</h3>
                    <div class="recent-history-of" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            class={['menu_button', { active: props.of === 'chat' }]}
                            aria-selected={props.of === 'chat' ? 'true' : 'false'}
                            onClick={() => show('chat')}
                        >
                            {t('This chat')}
                        </button>
                        <button
                            type="button"
                            role="tab"
                            class={['menu_button', { active: props.of === 'all' }]}
                            aria-selected={props.of === 'all' ? 'true' : 'false'}
                            onClick={() => show('all')}
                        >
                            {t('All chats')}
                        </button>
                    </div>
                </header>
                <Show when={list()} fallback={<p class="recent-history-note">{t('Loading…')}</p>}>
                    {(history) => (
                        <Show
                            when={history().entries.length + history().pinned.length > 0}
                            fallback={
                                <p class="recent-history-note">
                                    {props.of === 'chat' && !history().chatOpen
                                        ? t('No chat is open.')
                                        : t('Nothing yet.')}
                                </p>
                            }
                        >
                            <Entries
                                client={client}
                                history={history()}
                                showChat={props.of === 'all'}
                                old={props.old}
                                onGo={(chat, message) => void go(chat, message)}
                            />
                        </Show>
                    )}
                </Show>
            </div>
            <div
                class="popup-button-close right_menu_button fa-solid fa-circle-xmark"
                title={t('Close')}
                onClick={close}
            />
        </dialog>
    );
}
