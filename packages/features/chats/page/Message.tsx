/** @jsxImportSource @st/kit */
import { createMemo, untrack } from 'solid-js';
import {
    Avatar,
    Badge,
    Button,
    DateTime,
    Edit,
    For,
    MenuButton,
    Name,
    Note,
    Row as Line,
    Section,
    Show,
    Status,
    UserText,
    UserTextEditor,
    useSeen,
} from '@st/kit';
import type { TextEdit, View } from '@st/kit';
import type { Thumbnail } from '@st/protocol';
import { NAME_STYLE_SCOPE_CLASS } from '@st/protocol/name-styles';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { sameValue } from '@st/protocol/voice';
import type { Message } from '../protocol.ts';
import { Attachments } from './Attachments.tsx';
import { Changes } from './Changes.tsx';
import { Failures } from './Failures.tsx';
import { NoReply } from './NoReply.tsx';
import { TimeBadge } from './Timing.tsx';
import { Question } from './Question.tsx';
import { PLACED, chatAction } from './actions.ts';
import { attachedTo } from './attachments.ts';
import type { Attached } from './attachments.ts';
import { textOf } from './model.ts';
import type { ChatPage } from './model.ts';
import { isTextShown } from './rows.ts';
import type { Row } from './rows.ts';

/** The actions `ids` that apply to `row`, as buttons. */
export function ActionButtons(props: {
    page: ChatPage;
    ids: readonly string[];
    row: () => Row | null;
    iconOnly?: boolean;
}): View {
    const isSeen = useSeen();
    const applying = createMemo(() => props.ids.filter((id) => chatAction(id).applies(props.page, props.row())), {
        equals: (a, b) => a.join() === b.join(),
    });
    // A control is its action's, or that of the action it stands in place of (`inPlaceOf`), whichever applies.
    const controlOf = (id: string) => chatAction(id).inPlaceOf ?? id;
    return (
        <For each={[...new Set(applying().map(controlOf))]}>
            {(control) => {
                const action = () => chatAction(applying().find((id) => controlOf(id) === control) ?? control);
                // What an action waits for changes for every message at once: a button follows it only while it can
                // be seen, and a press asks again.
                const isWaiting = () => action().waits?.(props.page, props.row()) === true;
                return (
                    <Button
                        label={action().label}
                        icon={action().icon}
                        tone={action().tone}
                        iconOnly={props.iconOnly === true}
                        disabled={isSeen() && isWaiting()}
                        onPress={() => (untrack(isWaiting) ? undefined : untrack(action).run(props.page, props.row()))}
                    />
                );
            }}
        </For>
    );
}

export function ActionMenu(props: { page: ChatPage; ids: readonly string[]; row: () => Row | null }): View {
    const items = () =>
        props.ids
            .map(chatAction)
            .filter(({ applies }) => applies(props.page, props.row()))
            .map(({ label, icon, tone, run }) => ({
                label,
                icon,
                tone,
                onPress: () => run(props.page, props.row()),
            }));
    return (
        <Show when={items().length > 0}>
            <MenuButton label={text`More`} icon="more" iconOnly items={items()} />
        </Show>
    );
}

/**
 * What custom CSS knows a message by, as it did in the page before this one, and what names in it are drawn by while it
 * is pointed at.
 */
export function messageCss(page: ChatPage, key: string): Readonly<Record<string, string>> {
    const row = page.row(key);
    if (row === undefined) return {};
    const { reply } = row;
    // A version being written is of the one who says the message it is beside.
    const message = row.message ?? row.writing?.beside ?? null;
    const speaker = message?.speaker ?? reply?.speaker?.id;
    const name = (speaker === undefined ? undefined : page.line.speaker(speaker)?.name) ?? message?.name;
    return {
        class: `mes ${NAME_STYLE_SCOPE_CLASS}${page.isNewest(key) ? ' last_mes' : ''}`,
        is_user: String(message === null ? reply === null : message.role === 'user'),
        ...(name == null ? {} : { ch_name: name }),
    };
}

/** Who speaks in a row, when, and its state. */
export function MessageTitle(props: { page: ChatPage; row: Row }): View {
    const message = () => props.row.message;
    // A reply in place of a message is its speaker's, who may be another.
    // A version being written is of the one who says the message it is beside.
    const said = () => message() ?? props.row.writing?.beside ?? null;
    const speaker = (): { id: string; picture: Thumbnail | null; name: string } | null => {
        const replying = isTextShown(props.row.reply) ? props.row.reply.speaker : null;
        const id = replying?.id ?? said()?.speaker;
        const known = id === undefined ? undefined : props.page.line.speaker(id);
        if (id === undefined || (known === undefined && replying === null)) return null;
        return { id, picture: known?.picture ?? null, name: known?.name ?? replying!.name };
    };
    const name = () => (speaker()?.name ?? said()?.name ?? '') as Data;
    const isRunning = () => isTextShown(props.row.reply);
    const openSpeaker = async () => {
        try {
            await props.page.ports.editCharacter(speaker()!.id, !isRunning() && said()?.role === 'user');
        } catch (why) {
            props.page.setFailure(props.row.key, textOf(why));
        }
    };
    const tokens = () => {
        const stored = message();
        return stored === null || isRunning() ? null : props.page.line.tokens(stored);
    };
    return (
        <>
            <Show when={speaker()}>
                {(known) => (
                    <Avatar
                        cssName="mesAvatarWrapper"
                        label={known().picture === null ? text`${name()}` : text`Picture of ${name()}`}
                        of={{ images: known().picture === null ? [] : [known().picture!], collage: false }}
                        animated={props.page.ports.animated()}
                        onPress={
                            known().picture === null
                                ? undefined
                                : () => props.page.ports.showPicture(known().id, known().name, known().picture!.url)
                        }
                    />
                )}
            </Show>
            <Show when={name() !== ''} fallback={<Note text={props.row.reply ? text`Reply` : text`You`} />}>
                <Show when={speaker()} fallback={<Note text={text`${name()}`} />}>
                    {(known) => (
                        <Name cssName="name_text" name={name()} thing={known().id} onOpen={() => void openSpeaker()} />
                    )}
                </Show>
            </Show>
            <Show when={!isRunning() && message()?.date}>{(date) => <DateTime at={date()} />}</Show>
            <Show when={props.page.numberOf(props.row.key)}>
                {(number) => <Badge of="position" text={text`#${number()}`} />}
            </Show>
            {/* Before the tokens, which are counted later and would move it. */}
            <Show when={!isRunning() && message()?.message != null && message()!.entriesUsed !== undefined}>
                <Badge
                    of="entries"
                    cssName="mes_lore"
                    icon="worlds"
                    text={text`${message()?.entriesUsed ?? 0}`}
                    press={{
                        label: text`World Entries Used: ${message()?.entriesUsed ?? 0}`,
                        onPress: (anchor) => props.page.open({ is: 'entries', message: message()!.message!, anchor }),
                    }}
                />
            </Show>
            <Show when={!isRunning()}>
                <TimeBadge page={props.page} message={message()} />
            </Show>
            <Show when={tokens() !== null}>
                <Badge of="tokens" text={text`${tokens() ?? 0} tokens`} />
            </Show>
            <Show when={message()?.hidden}>
                <Badge of="hidden" text={text`Excluded from prompts`} />
            </Show>
            <For each={message()?.bookmarks ?? []}>
                {({ name }) => <Badge of="bookmark" text={name === '' ? text`Bookmark` : text`Bookmark: ${name}`} />}
            </For>
            <Show when={message()?.message != null && props.page.isSelected(message()!.message!)}>
                <Badge of="selected" text={text`Selected`} />
            </Show>
        </>
    );
}

/**
 * A version of a message that the user writes in its place: only ever its editor. It counts as one more than there
 * are, the last, and going to the one before it leaves it.
 */
function WrittenBody(props: { page: ChatPage; row: Row; beside: Message }): View {
    const page = untrack(() => props.page);
    const row = () => props.row;
    const { written } = page;
    const editing: TextEdit = {
        isOpen: () => true,
        begin: () => undefined,
        cancel({ byKey }) {
            written.cancel();
            if (byKey) page.boxFocus.focus();
        },
        async done({ byKey }) {
            await written.finish();
            if (byKey) page.boxFocus.focus();
        },
        left: () => written.left(),
    };
    return (
        <Edit
            of={editing}
            row={null}
            rowEndStays
            rowEnd={
                <>
                    <Line>
                        <ActionButtons page={page} ids={PLACED.versionBefore} row={row} iconOnly />
                    </Line>
                    <Badge of="version" text={text`${props.beside.count + 1} of ${props.beside.count + 1}`} />
                </>
            }
        >
            <UserTextEditor
                document={written.document}
                label={text`New message`}
                voice={page.voices.message(props.beside, 'message')}
                at={written.caret()}
                find
            />
            <Show when={page.failure(row().key)}>
                {(why) => (
                    <Status
                        tone="error"
                        text={why()}
                        action={{ label: text`Dismiss`, onPress: () => page.setFailure(row().key, null) }}
                    />
                )}
            </Show>
        </Edit>
    );
}

/** What a row says and what can be done with it. */
export function MessageBody(props: { page: ChatPage; row: Row }): View {
    return (
        <Show when={props.row.writing} fallback={<StoredBody page={props.page} row={props.row} />}>
            {(writing) => <WrittenBody page={props.page} row={props.row} beside={writing().beside} />}
        </Show>
    );
}

function StoredBody(props: { page: ChatPage; row: Row }): View {
    // A row is drawn for one page.
    const page = untrack(() => props.page);
    const row = () => props.row;
    const message = () => row().message;
    const isStored = () => message()?.message != null;
    // Or unsaved.
    const running = () => (isTextShown(row().reply) ? row().reply : null);
    const continued = () => (running()?.type === 'continue' ? message() : null);
    const isEditing = () => message() !== null && running() === null && page.edits.isOpen(message()!);

    const source = (): Data => {
        const reply = running();
        if (reply !== null) return reply.text ?? continued()?.text ?? ('' as Data);
        return row().sending ?? message()?.text ?? ('' as Data);
    };
    const reasoning = (): Data => {
        const reply = running();
        const stored = message()?.extra['reasoning'];
        return (reply === null ? (typeof stored === 'string' ? stored : '') : reply.reasoning) as Data;
    };
    const cutOff = (): Text | null => {
        const why = running() === null ? message()?.extra['cut_off'] : undefined;
        if (typeof why !== 'string') return null;
        return why === 'length' ? text`hit the length limit` : text`${why as Data}`;
    };
    const voiceOf = (reads: 'message' | 'reasoning') =>
        createMemo(
            () => {
                const reply = running();
                if (reply !== null) return page.voices.reply(reply, continued(), reads);
                const stored = message();
                return stored === null ? page.voices.unsent() : page.voices.message(stored, reads);
            },
            { equals: sameValue },
        );
    const voice = voiceOf('message');
    const reasoningVoice = voiceOf('reasoning');

    const attached = createMemo(() => attachedTo(message()?.extra ?? {}), {
        equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    });
    const takeOff = (one: Attached) =>
        page.reattach(message() as Message & { message: string }, (now) =>
            now.filter(({ list, entry }) => list !== one.list || entry['url'] !== one.entry['url']),
        );

    const version = () => text`${message()!.index + 1} of ${message()!.count}`;
    const isQuiet = () => !page.isNewest(row().key) && row().reply === null;
    const canEdit = () => message() !== null && running() === null;
    // Where a change to this message is asked about; a greeting no message stands for is only ever edited.
    const askedAt = () => (message() !== null && (isStored() || isEditing()) ? page.edits.askedAt(message()!) : null);
    // Whether the row asks what a change to this message is for (which lines, the card too), in place of its controls.
    const isAsked = () => askedAt() !== null && page.questions.at(askedAt()) !== null;
    const speakerName = () => {
        const { speaker, name } = message()!;
        return (page.line.speaker(speaker)?.name ?? name) as Data;
    };
    const edit = (at: number) => {
        page.edits.open(message()!, at);
    };
    const editing: TextEdit = {
        isOpen: isEditing,
        begin: () => undefined,
        async cancel({ byKey }) {
            await page.edits.cancel(message()!);
            if (byKey) page.boxFocus.focus();
        },
        async done({ byKey }) {
            const isMade = await page.edits.finish(message()!);
            if (byKey && isMade) page.boxFocus.focus();
        },
        left(pressed) {
            page.attempt(row().key, () => page.edits.finishLeft(message()!, pressed));
        },
    };
    return (
        <>
            <Show when={page.numberOf(row().key) === 1}>
                <Question page={page} at={null} />
                <Changes page={page} at={null} />
                {/* Of a greeting that no message stands for yet, they are under it. */}
                <Show when={isStored()}>
                    <Failures page={page} at={null} isPast />
                </Show>
            </Show>
            <Show when={reasoning() !== ''}>
                <Section title={text`Reasoning`} collapsible>
                    <UserText cssName="mes_reasoning" source={reasoning()} voice={reasoningVoice()} />
                </Section>
            </Show>
            <Edit
                of={editing}
                row={
                    <Show when={row().sending === null}>
                        <Show
                            when={running() === null}
                            fallback={<ActionButtons page={page} ids={PLACED.running} row={row} />}
                        >
                            <Show when={!isAsked()} fallback={<Question page={page} at={askedAt()} />}>
                                <Line quiet={isQuiet()}>
                                    <ActionButtons page={page} ids={PLACED.message} row={row} iconOnly />
                                    <ActionButtons page={page} ids={PLACED.reply} row={row} iconOnly />
                                    <ActionMenu page={page} ids={PLACED.messageMenu} row={row} />
                                </Line>
                            </Show>
                        </Show>
                    </Show>
                }
                rowMore={
                    <>
                        <ActionButtons page={page} ids={PLACED.editingEnd} row={row} iconOnly />
                        <Show
                            when={!isAsked()}
                            fallback={<Question page={page} at={askedAt()} isEditing name={speakerName()} />}
                        >
                            <ActionButtons page={page} ids={PLACED.editing} row={row} iconOnly />
                        </Show>
                    </>
                }
                rowEnd={
                    // Unseen while the text is edited, its room would only make a row that the question wraps taller.
                    <Show when={running() === null && row().sending === null && !(isEditing() && isAsked())}>
                        <Line quiet={isQuiet()}>
                            <ActionButtons page={page} ids={PLACED.versionBefore} row={row} iconOnly />
                        </Line>
                        <Show when={(message()?.count ?? 0) > 1}>
                            <Show
                                when={chatAction('message.versions').applies(page, row())}
                                fallback={<Badge of="version" text={version()} />}
                            >
                                <Button
                                    label={version()}
                                    onPress={() => chatAction('message.versions').run(page, row())}
                                />
                            </Show>
                        </Show>
                        <Line quiet={isQuiet()}>
                            <ActionButtons page={page} ids={PLACED.versionAfter} row={row} iconOnly />
                        </Line>
                    </Show>
                }
            >
                {/* Stays while it is edited: its editor takes its place once drawn (`replaces`). */}
                <UserText
                    cssName="mes_text"
                    source={source()}
                    voice={voice()}
                    onPress={canEdit() && !isEditing() ? edit : undefined}
                />
                <For each={isEditing() ? [page.edits.keyOf(message()!)] : []}>
                    {(edited) => (
                        <UserTextEditor
                            document={page.edits.document(edited)}
                            label={text`Edit message`}
                            voice={voice()}
                            at={page.edits.caretOf(edited)}
                            find
                            replaces
                        />
                    )}
                </For>
                <Attachments
                    attached={running() === null ? attached() : []}
                    quiet={!page.isNewest(row().key)}
                    outside={message() !== null && page.changes.loadsOutside(message()!)}
                    onRemove={isStored() ? takeOff : undefined}
                />
                <Show when={running() === null}>
                    <ActionButtons page={page} ids={PLACED.outside} row={row} />
                </Show>
                <Show when={running()?.text === null && reasoning() === ''}>
                    <Status tone="busy" text={text`Waiting for the reply…`} />
                </Show>
                <Show when={row().sending !== null}>
                    <Status tone="busy" text={text`Sending…`} />
                </Show>
                <Show when={message()?.damaged}>
                    <Status tone="warning" text={text`Part of this message can’t be read.`} />
                </Show>
                <Show when={cutOff()}>{(why) => <Note text={text`Cut off: ${why()}`} />}</Show>
                <Show when={isStored() || (message() !== null && page.numberOf(row().key) === 1)}>
                    <Failures page={page} at={message()!.message} isPast={!page.isNewest(row().key)} />
                </Show>
                <Show when={row().reply?.error}>
                    {(error) => (
                        <Line>
                            <Show
                                when={row().reply?.unsaved}
                                fallback={
                                    <NoReply
                                        page={page}
                                        error={error()}
                                        unsent={row().reply?.unsent ?? null}
                                        onDismiss={() => page.dismiss(row().reply!.id)}
                                    />
                                }
                            >
                                <Status tone="error" text={text`${error()}`} />
                                <Button
                                    label={text`Retry`}
                                    icon="save"
                                    onPress={() => page.saveReply(row().reply!.id)}
                                />
                                <Button
                                    label={text`Discard`}
                                    icon="delete"
                                    tone="danger"
                                    onPress={() => page.dismiss(row().reply!.id)}
                                />
                            </Show>
                        </Line>
                    )}
                </Show>
                <Show when={page.failure(row().key)}>
                    {(why) => (
                        <Status
                            tone="error"
                            text={why()}
                            action={{ label: text`Dismiss`, onPress: () => page.setFailure(row().key, null) }}
                        />
                    )}
                </Show>
            </Edit>
            <Show when={isStored()}>
                <Changes page={page} at={message()!.message} />
            </Show>
        </>
    );
}
