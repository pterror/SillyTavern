/** @jsxImportSource @st/kit */
import { Button, Row, Show, Status } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { ChatPage } from './model.ts';

/** Asks whether a change to the state `at` is for the other lines that go through it too. */
export function Question(props: { page: ChatPage; at: string | null; isEditing?: boolean }): View {
    // Asked about an edit, it goes away with the edit's own Cancel.
    const isOfEdit = () => props.isEditing === true && props.page.questions.at(props.at)?.removes === false;
    return (
        <Show when={props.page.questions.at(props.at)}>
            {(asked) => (
                <Row>
                    <Status
                        tone="info"
                        text={
                            asked().isElsewhere
                                ? text`That version is part of ${asked().others} other lines.`
                                : asked().others === 1
                                  ? text`This is also part of 1 other line.`
                                  : text`This is also part of ${asked().others} other lines.`
                        }
                    />
                    <Button
                        label={asked().removes ? text`Delete it from all of them` : text`Change it in all of them`}
                        onPress={() => asked().choose({ how: 'inPlace' })}
                    />
                    <Show when={!asked().isElsewhere}>
                        <Button
                            label={
                                asked().removes
                                    ? text`Delete it only from this line`
                                    : text`Change it only in this line`
                            }
                            onPress={() => asked().choose({ how: 'beside' })}
                        />
                    </Show>
                    <Show when={!isOfEdit()}>
                        <Button label={text`Cancel`} icon="close" onPress={() => props.page.questions.drop(props.at)} />
                    </Show>
                </Row>
            )}
        </Show>
    );
}
