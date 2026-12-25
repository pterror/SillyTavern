/** @jsxImportSource @st/kit */
import { Picker, Show } from '@st/kit';
import type { View } from '@st/kit';
import { chatName } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import type { AppClient } from '@st/page/app';
import { VIEW } from '../protocol.ts';
import type { ListView, Tab } from '../protocol.ts';

// The option for following the last active chat tab.
const LAST = '';

const nameOf = (tab: Tab): Text => {
    const name = tab.title && chatName(tab.title);
    return name === null ? text`New tab` : text`${name}`;
};

/**
 * Picks the chat tab the enclosing page tab acts on: a specific chat tab, or the last active one. `home`: the client
 * of the window's home session, which owns the tab list.
 */
export function ChatTarget(props: { home: AppClient }): View {
    const { id } = useTab();
    const view = props.home.view<ListView>(VIEW);
    const chats = (): Tab[] => view()?.tabs.filter((tab) => tab.kind === 'chat') ?? [];
    const following = (): Text => {
        const last = chats().find((tab) => tab.id === view()?.lastChat);
        return text`The tab used last (${last === undefined ? text`none` : nameOf(last)})`;
    };
    const own = () => view()?.tabs.find((tab) => tab.id === id);
    return (
        <Show when={own()}>
            {(tab) => (
                <Picker
                    label={text`For the tab`}
                    options={[
                        { id: LAST, label: following() },
                        ...chats().map((chat) => ({ id: chat.id, label: nameOf(chat) })),
                    ]}
                    value={tab().target ?? LAST}
                    onChange={async (chosen) => {
                        const result = await props.home.send('tabs.target', {
                            id,
                            target: chosen === LAST ? null : chosen,
                        });
                        // TODO(step 4): the page core's client types the server's refusal as a string; it is Data.
                        if (!result.ok) throw text`Not changed: ${result.error as Data}`;
                    }}
                />
            )}
        </Show>
    );
}
