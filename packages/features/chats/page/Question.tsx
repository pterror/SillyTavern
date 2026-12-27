/** @jsxImportSource @st/kit */
import { Button, Row, Show, Status } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { ChatPage } from './model.ts';

/**
 * Asks whether a change to the state `at` is for the other lines that go through it too; or, of an edit of what still
 * is a card's greeting, whether the card's changes too. `name`: whose greeting that is.
 */
export function Question(props: { page: ChatPage; at: string | null; isEditing?: boolean; name?: Data }): View {
    // Asked about an edit, it goes away with the edit's own Cancel.
    const isOfEdit = () => props.isEditing === true && props.page.questions.at(props.at)?.removes === false;
    return (
        <Show when={props.page.questions.at(props.at)}>
            {(asked) => (
                <Row>
                    <Status
                        tone="info"
                        text={
                            asked().isOfCard
                                ? props.name === undefined || props.name === ''
                                    ? text`This is the character’s greeting.`
                                    : text`This is ${props.name}’s greeting.`
                                : asked().isElsewhere
                                  ? text`That swipe is part of ${asked().others} other lines.`
                                  : asked().others === 1
                                    ? text`This is also part of 1 other line.`
                                    : text`This is also part of ${asked().others} other lines.`
                        }
                    />
                    <Show
                        when={!asked().isOfCard}
                        fallback={
                            <>
                                <Button
                                    label={text`Change Character’s Greeting`}
                                    onPress={() => asked().choose({ card: true })}
                                />
                                <Button
                                    label={text`Change Here Only`}
                                    onPress={() => asked().choose({ card: false })}
                                />
                            </>
                        }
                    >
                        <Button
                            label={asked().removes ? text`Delete from All Lines` : text`Change in All Lines`}
                            onPress={() => asked().choose({ how: 'inPlace' })}
                        />
                        <Show when={!asked().isElsewhere}>
                            <Button
                                label={
                                    asked().removes ? text`Delete from This Line Only` : text`Change in This Line Only`
                                }
                                onPress={() => asked().choose({ how: 'beside' })}
                            />
                        </Show>
                    </Show>
                    <Show when={!isOfEdit()}>
                        <Button label={text`Cancel`} icon="close" onPress={() => props.page.questions.drop(props.at)} />
                    </Show>
                </Row>
            )}
        </Show>
    );
}
