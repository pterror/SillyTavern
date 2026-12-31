/** @jsxImportSource @st/kit */
import { createMemo, onCleanup, untrack } from 'solid-js';
import { Button, Feed, For, Note, Push, Row, Show, Stack, Status, UserTextEditor } from '@st/kit';
import type { View } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import { Attachments } from './Attachments.tsx';
import { Adding, Applying, Changes, Choosing } from './Changes.tsx';
import { ActionButtons, ActionMenu, MessageBody, MessageTitle, messageCss } from './Message.tsx';
import { Prompt } from './Prompt.tsx';
import { Failures, FailuresDialog } from './Failures.tsx';
import { TimingDialog } from './Timing.tsx';
import { Question } from './Question.tsx';
import { PLACED, remove } from './actions.ts';
import { shownHistory } from './line.ts';
import { chatPage, done, undoOffer } from './model.ts';
import type { ChatPage, Opened } from './model.ts';
import type { ChatPorts } from './ports.ts';

/**
 * The chat of the tab it is drawn in, or `nowhere` while the tab is in none. `attach`: told the page of each chat drawn,
 * for actions run from outside it.
 */
export function Chat(props: { ports: ChatPorts; attach: (page: ChatPage) => () => void; nowhere: () => View }): View {
    const { client } = useTab();
    const history = createMemo(() => shownHistory(client));
    const undo = undoOffer();
    return (
        // Drawn anew for another history, so nothing typed or running here is taken to it.
        <For
            each={history() == null ? [] : [history()!]}
            fallback={
                <Show when={history() === null} fallback={<Note text={text`Loading…`} />}>
                    {props.nowhere()}
                </Show>
            }
        >
            {(shown) => <History history={shown} undo={undo} ports={props.ports} attach={props.attach} />}
        </For>
    );
}

function History(props: {
    history: string;
    undo: ReturnType<typeof undoOffer>;
    ports: ChatPorts;
    attach: (page: ChatPage) => () => void;
}): View {
    const tab = useTab();
    const page = untrack(() =>
        chatPage({
            client: tab.client,
            history: props.history,
            undo: props.undo,
            ports: props.ports,
            tab: tab.id,
            track: tab.holdClose,
        }),
    );
    onCleanup(untrack(() => props.attach(page)));
    const newest = () => page.rows().at(-1) ?? null;
    const isAnySelected = () => page.selection().messages.length > 0;
    return (
        <Stack>
            <Feed
                label={text`Messages`}
                items={page.keys()}
                title={(key) => <Show when={page.row(key)}>{(row) => <MessageTitle page={page} row={row()} />}</Show>}
                article={(key) => <Show when={page.row(key)}>{(row) => <MessageBody page={page} row={row()} />}</Show>}
                whole
                follows
                reveal={page.revealed()}
                stays={page.staying()}
                onFocused={page.setFocused}
                cssAttributes={(key) => messageCss(page, key)}
            />
            <Show when={page.rows().length === 0 && page.line.isWhole()}>
                <Note text={text`Nothing here yet.`} />
                <Question page={page} at={null} />
                <Changes page={page} at={null} />
                <Failures page={page} at={null} isPast={false} />
            </Show>
            <Show when={isAnySelected()}>
                <Row>
                    <Note text={text`${page.selection().messages.length} selected`} />
                    <Button label={text`Deselect`} icon="clear" onPress={page.clearSelection} />
                    {page.ports.brought(page.client, page.selection)}
                </Row>
            </Show>
            {/* Keyed, so that the next deletion's Undo doesn't show how the last one's went. */}
            <For each={page.undo() === null ? [] : [page.undo()!]}>
                {(undo) => (
                    <Row>
                        <Status
                            tone="info"
                            text={undo.about}
                            action={{ label: text`Undo`, onPress: undo.run }}
                            onExpire={page.dropUndo}
                        />
                        <Button label={text`Dismiss`} icon="close" iconOnly onPress={page.dropUndo} />
                    </Row>
                )}
            </For>
            <Show when={page.failure(null)}>
                {(why) => (
                    <Status
                        tone="error"
                        text={why()}
                        action={{ label: text`Dismiss`, onPress: () => page.setFailure(null, null) }}
                    />
                )}
            </Show>
            <Show when={page.isWritingForUser()}>
                <Status tone="busy" text={text`Writing your message…`} />
            </Show>
            <Show when={page.forUserFailure()}>
                {(why) => (
                    <Status
                        tone="error"
                        text={text`Impersonation failed: ${why()}`}
                        action={{ label: text`Dismiss`, onPress: page.dropForUserFailure }}
                    />
                )}
            </Show>
            <Show when={page.heldBack()}>
                {(why) => (
                    <Status
                        tone="warning"
                        text={why()}
                        action={{ label: text`Send Anyway`, onPress: () => page.send() }}
                    />
                )}
            </Show>
            <Row>
                <Attachments attached={page.attached()} onRemove={page.unattach} small />
            </Row>
            <Show when={page.line.isLoaded()}>
                <UserTextEditor
                    document={page.box.document}
                    label={text`Message`}
                    placeholder={text`Type a message`}
                    voice={page.voices.unsent()}
                    focus={page.boxFocus}
                    grows
                    find
                />
            </Show>
            <Row>
                <ActionMenu page={page} ids={PLACED.boxMenu} row={newest} />
                <Push>
                    <ActionButtons page={page} ids={PLACED.box} row={newest} />
                </Push>
            </Row>
            <For each={page.opened() === null ? [] : [page.opened()!]}>
                {(opened) => <OpenedDialog page={page} opened={opened} />}
            </For>
        </Stack>
    );
}

function OpenedDialog(props: { page: ChatPage; opened: Opened }): View {
    const page = untrack(() => props.page);
    const opened = untrack(() => props.opened);
    const { client, ports, line } = page;
    const { history } = line;
    switch (opened.is) {
        case 'applying':
            return <Applying page={page} at={opened.at} onClose={page.close} />;
        case 'adding':
            return <Adding page={page} at={opened.at} what={opened.what} onClose={page.close} />;
        case 'choosing':
            return <Choosing page={page} onClose={page.close} />;
        case 'entries':
            return ports.entriesUsed(client, {
                message: opened.message,
                anchor: opened.anchor,
                numberOf(message) {
                    const at = line.isWhole() ? line.ids().indexOf(message) : -1;
                    return at === -1 ? null : at + 1;
                },
                // Its close is told of only after a press outside it, which may have opened another.
                onClose: () => page.closeThat(opened),
            });
        case 'failed':
            return <FailuresDialog page={page} at={opened.at} onClose={page.close} />;
        case 'timing':
            return <TimingDialog message={opened.message} onClose={page.close} />;
        case 'prompt':
            return <Prompt page={page} title={opened.title} load={opened.load} onClose={page.close} />;
        case 'versions':
            return ports.versions(client, {
                // The first message's versions have the greetings among them.
                message: opened.isFirst ? null : opened.message.message,
                by: opened.message.name,
                cannotShow: () => (page.isWriting() ? text`A reply is being written.` : null),
                show: async (to) => {
                    const { message } = opened.message;
                    const row = page.rows().find((each) => each.message?.message === message);
                    const send = () => done(client.send('messages.show', { history, to }));
                    await (row ? page.inPlace(row.key, send) : send());
                },
                remove: async (message) => {
                    const isShown = line.messages().some((shown) => shown.message === message);
                    const elsewhere = isShown ? null : { askAt: opened.message.message };
                    const isGone = await remove(page, message, 'swipe', text`Swipe deleted.`, elsewhere);
                    // The question is at the message.
                    if (!isGone) page.close();
                },
                onClose: page.close,
            });
    }
}
