/** @jsxImportSource @st/kit */
import { Button, Facts, Note, Row, Show, Stack, Status } from '@st/kit';
import type { View } from '@st/kit';
import { untrack } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { ChatPage } from './model.ts';
import type { OverBudget, RunningReply } from './ports.ts';

/** Why there is no reply; and where the prompt was too large to send, what takes up the room and the way to more. */
export function NoReply(props: {
    page: ChatPage;
    error: Data;
    unsent: RunningReply['unsent'];
    onDismiss: () => Promise<unknown>;
}): View {
    const page = untrack(() => props.page);
    const why = (): Text => {
        const over = props.unsent?.overBudget;
        if (over) return text`Not sent: the prompt needs at least ${over.needed} tokens, but only ${over.fits} fit.`;
        return props.unsent === null ? text`No reply: ${props.error}` : text`Not sent: ${props.error}`;
    };
    const facts = ({ needed, parts }: OverBudget) => {
        const named = parts.flatMap(({ id, tokens }) => {
            const label = page.ports.promptPart(id);
            return label === null ? [] : [{ label, value: text`${tokens}`, tokens }];
        });
        const other = needed - named.reduce((sum, { tokens }) => sum + tokens, 0);
        return [...named, ...(other > 0 ? [{ label: text`Other`, value: text`${other}` }] : [])];
    };
    const Dismiss = (): View => <Button label={text`Dismiss`} icon="close" onPress={() => props.onDismiss()} />;
    return (
        <Show
            when={props.unsent?.overBudget}
            fallback={
                <Row>
                    <Status tone="error" text={why()} />
                    <Dismiss />
                </Row>
            }
        >
            {(over) => (
                <Stack>
                    <Status tone="error" text={why()} />
                    <Note text={text`Always sent, in tokens:`} />
                    <Facts facts={facts(over())} />
                    <Row>
                        <Button
                            label={text`Change Context Size`}
                            icon="settings"
                            onPress={() => {
                                page.ports.openSetting(over().setting);
                            }}
                        />
                        <Dismiss />
                    </Row>
                </Stack>
            )}
        </Show>
    );
}
