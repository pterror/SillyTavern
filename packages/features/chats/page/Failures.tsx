/** @jsxImportSource @st/kit */
import { Button, DateTime, Dialog, Facts, For, Note, Row, Show, Stack, Status, TextEditor } from '@st/kit';
import type { View } from '@st/kit';
import { createSignal, onCleanup, untrack } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { textOf } from './model.ts';
import type { ChatPage } from './model.ts';
import type { FailedReply } from './ports.ts';

/**
 * The replies asked for at the message `at`, or null for the start, that never came: the last one, and how to see all.
 * `isPast`: the line went on from there, so they no longer call for attention.
 */
export function Failures(props: { page: ChatPage; at: string | null; isPast: boolean }): View {
    const page = untrack(() => props.page);
    const failed = () => page.failed.at(props.at);
    const isOne = () => failed().length === 1;
    const why = () => text`No reply: ${failed().at(-1)!.why}`;
    return (
        <Show when={failed().length > 0}>
            <Row>
                <Show when={props.isPast} fallback={<Status tone="error" text={why()} />}>
                    <Note text={why()} />
                </Show>
                <DateTime at={failed().at(-1)!.time} />
                <Row quiet={props.isPast}>
                    <Button
                        label={isOne() ? text`Details` : text`All ${failed().length}`}
                        icon="info"
                        onPress={() => page.open({ is: 'failed', at: props.at })}
                    />
                    <Button
                        label={isOne() ? text`Delete Failure` : text`Delete Failures`}
                        icon="delete"
                        onPress={() => page.failed.remove(failed().map(({ id }) => id))}
                    />
                </Row>
            </Row>
        </Show>
    );
}

/** The replies that never came at one message, the last first, with what the model's server answered. */
export function FailuresDialog(props: { page: ChatPage; at: string | null; onClose: () => void }): View {
    const page = untrack(() => props.page);
    const failed = () => page.failed.at(props.at);
    const remove = async (id: string) => {
        const isLast = failed().every((each) => each.id === id);
        await page.failed.remove([id]);
        if (isLast) props.onClose();
    };
    const isOne = untrack(() => failed().length === 1);
    return (
        <Dialog title={text`Failed Replies`} onClose={props.onClose}>
            <For each={[...failed()].reverse()}>
                {(each) => <Failure page={page} failed={each} isOpen={isOne} onDelete={() => remove(each.id)} />}
            </For>
        </Dialog>
    );
}

function Failure(props: { page: ChatPage; failed: FailedReply; isOpen: boolean; onDelete: () => Promise<void> }): View {
    const { page, failed } = untrack(() => ({ page: props.page, failed: props.failed }));
    const [isOpen, setOpen] = createSignal(untrack(() => props.isOpen));
    return (
        <Stack>
            <Status tone="error" text={failed.why} />
            <Facts facts={[{ label: text`Time`, value: <DateTime at={failed.time} /> }, ...failed.facts]} />
            <Row>
                <Show when={!isOpen()}>
                    <Button label={text`Show Answer`} icon="info" onPress={() => void setOpen(true)} />
                </Show>
                <Button label={text`Delete`} icon="delete" onPress={() => props.onDelete()} />
            </Row>
            <Show when={isOpen()}>
                <Answer page={page} id={failed.id} />
            </Show>
        </Stack>
    );
}

function Answer(props: { page: ChatPage; id: string }): View {
    const page = untrack(() => props.page);
    const [shown, setShown] = createSignal<string | null>(null);
    const [failure, setFailure] = createSignal<Text | null>(null);
    let isDrawn = true;
    onCleanup(() => {
        isDrawn = false;
    });
    void untrack(() => page.failed.answer(props.id)).then(
        (answer) => {
            if (isDrawn) setShown(answer);
        },
        (error: unknown) => {
            if (isDrawn) setFailure(textOf(error));
        },
    );
    return (
        <>
            <Show when={failure()}>{(why) => <Status tone="error" text={why()} />}</Show>
            <Show when={shown() === null && failure() === null}>
                <Note text={text`Loading…`} />
            </Show>
            <Show when={shown() === ''}>
                <Note text={text`The answer was empty.`} />
            </Show>
            <Show when={shown()}>
                {(answer) => (
                    <Stack>
                        <TextEditor label={text`Answer`} value={answer()} disabled onChange={() => {}} />
                        <Row>
                            <Button label={text`Copy`} icon="copy" onPress={() => page.ports.copy(answer())} />
                        </Row>
                    </Stack>
                )}
            </Show>
        </>
    );
}
