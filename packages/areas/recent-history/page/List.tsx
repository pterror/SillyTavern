import { For, Show, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { AvatarImage } from '@st/page/avatar';
import { useUi } from '@st/page/context';
import type { Client } from '@st/page/client';
import type { Chat, Entry, ListView, Message, Named } from '../protocol.ts';

export type OldPage = {
    // Shows the chat at the message (null: at its opening) in the chat tab; why it couldn't, or null.
    go(chat: Named, nodeId: string | null): Promise<string | null>;
    // A line of the chat was deleted from recent history: the chat tab draws the chat again if it shows it.
    lineDeleted(chat: Chat): void;
    date(value: string | number): string;
    failed(message: string): void;
    // Whether animated thumbnails are shown, as the animated-thumbnails setting resolves.
    animatedThumbnails(): boolean;
};

// The pinned messages, then the entries, read further as the list is scrolled to its end. `actions`: what a row
// offers besides going there.
export function Entries(props: {
    client: Client;
    history: ListView;
    showChat: boolean;
    old: OldPage;
    onGo: (chat: Chat, message: Message) => void;
    actions?: (chat: Chat, message: Message, label: string | null, pinned: boolean) => JSX.Element;
}) {
    const { t } = useUi();
    let scroller: HTMLOListElement | undefined;
    let end: HTMLLIElement | undefined;
    let asking = false;

    // A list that isn't shown never intersects, so a hidden tab reads nothing more. Observing again after each page
    // reports whether the marker is still in view.
    onSettled(() => {
        if (!scroller || !end) return;
        const marker = end;
        const watch = new IntersectionObserver(
            (seen) => {
                if (asking || !props.history.more || !seen.some((one) => one.isIntersecting)) return;
                asking = true;
                void props.client.send('recentHistory.more', {}).finally(() => {
                    asking = false;
                    watch.unobserve(marker);
                    watch.observe(marker);
                });
            },
            { root: scroller, rootMargin: '100% 0px' },
        );
        watch.observe(marker);
        return () => watch.disconnect();
    });

    const expand = (entry: Entry, open: boolean) =>
        void props.client.send('recentHistory.expand', { id: entry.id, open });

    const splitText = (entry: Entry) => {
        const split = entry.split;
        if (split === null) return '';
        const one = entry.others === 1;
        const words =
            'start' in split
                ? one
                    ? '+${0} other ending from the start'
                    : '+${0} other endings from the start'
                : one
                  ? '+${0} other ending after message ${1}'
                  : '+${0} other endings after message ${1}';
        const number = 'start' in split ? '' : String(split.number);
        return t(words).replace('${0}', entry.others.toLocaleString()).replace('${1}', number);
    };

    return (
        <ol class="recent-history-list" ref={(el: HTMLOListElement) => (scroller = el)}>
            <For each={props.history.pinned}>
                {(pinned) => (
                    <li class="recent-history-entry recent-history-pinned">
                        <Row
                            chat={pinned.chat}
                            message={pinned.message}
                            label={pinned.label}
                            showChat={props.showChat}
                            current={false}
                            pinned
                            animated={props.old.animatedThumbnails()}
                            date={(value) => props.old.date(value)}
                            onGo={() => props.onGo(pinned.chat, pinned.message)}
                            actions={props.actions?.(pinned.chat, pinned.message, pinned.label, true)}
                        />
                    </li>
                )}
            </For>
            <For each={props.history.entries}>
                {(entry) => (
                    <li class="recent-history-entry">
                        <Row
                            chat={entry.chat}
                            message={entry.message}
                            label={entry.label}
                            showChat={props.showChat}
                            current={entry.split === null}
                            animated={props.old.animatedThumbnails()}
                            date={(value) => props.old.date(value)}
                            onGo={() => props.onGo(entry.chat, entry.message)}
                            actions={props.actions?.(entry.chat, entry.message, entry.label, false)}
                        />
                        <Show when={entry.others > 0}>
                            <button
                                type="button"
                                class="recent-history-others menu_button"
                                title={splitText(entry)}
                                aria-expanded={props.history.leaves[entry.id] !== undefined ? 'true' : 'false'}
                                onClick={() => expand(entry, props.history.leaves[entry.id] === undefined)}
                            >
                                <i
                                    class={[
                                        'fa-solid',
                                        {
                                            'fa-chevron-right': props.history.leaves[entry.id] === undefined,
                                            'fa-chevron-down': props.history.leaves[entry.id] !== undefined,
                                        },
                                    ]}
                                />
                                <span>{splitText(entry)}</span>
                            </button>
                        </Show>
                        <Show when={props.history.leaves[entry.id]}>
                            {(leaves) => (
                                <ol class="recent-history-leaves">
                                    <For each={leaves().messages}>
                                        {(message) => (
                                            <li>
                                                <Row
                                                    chat={entry.chat}
                                                    message={message}
                                                    label={null}
                                                    showChat={false}
                                                    current={false}
                                                    animated={props.old.animatedThumbnails()}
                                                    leaf
                                                    date={(value) => props.old.date(value)}
                                                    onGo={() => props.onGo(entry.chat, message)}
                                                />
                                            </li>
                                        )}
                                    </For>
                                    <Show when={leaves().more}>
                                        <li>
                                            <button
                                                type="button"
                                                class="menu_button"
                                                onClick={() =>
                                                    void props.client.send('recentHistory.moreLeaves', { id: entry.id })
                                                }
                                            >
                                                {t('Show more')}
                                            </button>
                                        </li>
                                    </Show>
                                </ol>
                            )}
                        </Show>
                    </li>
                )}
            </For>
            <li class="recent-history-end" aria-hidden="true" ref={(el: HTMLLIElement) => (end = el)} />
        </ol>
    );
}

export function Row(props: {
    chat: Chat;
    message: Message;
    label: string | null;
    showChat: boolean;
    current: boolean;
    pinned?: boolean;
    // A place of an entry's group, drawn under it without the chat's image.
    leaf?: boolean;
    animated: boolean;
    date: (value: string | number) => string;
    onGo: () => void;
    actions?: JSX.Element | undefined;
}) {
    const { t } = useUi();
    return (
        <div class="recent-history-row">
            <div
                class="select_chat_block_wrapper"
                role="button"
                tabindex="0"
                onClick={() => props.onGo()}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        props.onGo();
                    }
                }}
            >
                <div class={['select_chat_block recent-history-block wide100p', { now: props.current }]}>
                    <Show when={props.leaf !== true}>
                        <AvatarImage avatar={props.chat.avatar} animated={props.animated} title={props.chat.name} />
                    </Show>
                    <div class="recent-history-text">
                        <div class="flex-container alignItemsCenter justifySpaceBetween wide100p">
                            <small class="select_chat_block_filename">
                                <Show when={props.pinned}>
                                    <i class="fa-solid fa-thumbtack recent-history-pin-mark" title={t('Pinned')} />
                                </Show>
                                <Show when={props.showChat}>{props.chat.name}</Show>
                                <Show when={props.label}>
                                    {(label) => (
                                        <span class="recent-history-label">
                                            {props.showChat ? ` · ${label()}` : label()}
                                        </span>
                                    )}
                                </Show>
                                <Show when={props.current}>
                                    <span class="recent-history-current">
                                        {props.showChat || props.label !== null ? ` · ${t('Now')}` : t('Now')}
                                    </span>
                                </Show>
                            </small>
                            <Show when={props.message.date !== null}>
                                <small class="select_chat_block_filename_item">{props.date(props.message.date!)}</small>
                            </Show>
                        </div>
                        <div class="select_chat_block_mes">
                            <Show when={props.message.name !== ''}>
                                <b>{props.message.name}: </b>
                            </Show>
                            {props.message.text}
                        </div>
                    </div>
                </div>
            </div>
            <Show when={props.actions}>
                <div class="recent-history-actions">{props.actions}</div>
            </Show>
        </div>
    );
}
