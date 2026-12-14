import { For, Show } from 'solid-js';
import type { Client } from '@st/page/client';
import { useTab, useUi } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { ListView, Tab } from '../protocol.ts';

// The chat tab the page tab it is drawn in acts on, named, with a picker to target another or to follow the chat tab
// the user was in last. `home`: the client of the window's home session, which keeps the window's tabs.
export function ChatTarget(props: { home: Client }) {
    const { t } = useUi();
    const { id } = useTab();
    const view = props.home.view<ListView>(VIEW);
    const chats = (): Tab[] => view()?.tabs.filter((tab) => tab.kind === 'chat') ?? [];
    const own = () => view()?.tabs.find((tab) => tab.id === id);
    const nameOf = (tab: Tab | undefined) => tab?.title?.name ?? t('New chat');
    const following = () => {
        const last = chats().find((tab) => tab.id === view()?.lastChat);
        return `${t('Last chat tab')} (${last === undefined ? t('none') : nameOf(last)})`;
    };
    const pick = (select: HTMLSelectElement) => {
        const target = select.value === '' ? null : select.value;
        void props.home.send('tabs.target', { id, target }).then((result) => {
            if (!result.ok) select.value = own()?.target ?? '';
        });
    };
    return (
        <Show when={own()}>
            {(tab) => (
                <label class="settings_chat_target">
                    <span>{t('Chat tab')}</span>
                    <select
                        class="text_pole margin0"
                        value={tab().target ?? ''}
                        onChange={(event) => pick(event.currentTarget)}
                    >
                        <option value="">{following()}</option>
                        <For each={chats()}>{(chat) => <option value={chat.id}>{nameOf(chat)}</option>}</For>
                    </select>
                </label>
            )}
        </Show>
    );
}
