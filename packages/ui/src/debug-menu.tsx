/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, Note, Show, Stack, TextField } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Post } from './http.ts';

export type DebugPorts = {
    post: Post;
    /** A reply of the connected backend to `prompt` alone. */
    replyTo: (prompt: string) => Promise<string>;
};

const failure = (error: unknown): Text => text`${(error instanceof Error ? error.message : String(error)) as Data}`;

export function DebugMenu(props: { ports: DebugPorts; onClose: () => void }): View {
    const [prompt, setPrompt] = createSignal('Hello');
    const [reply, setReply] = createSignal<string | null>(null);
    const [told, setTold] = createSignal<Text | null>(null);
    return (
        <Dialog
            title={text`Debug Menu`}
            onClose={props.onClose}
            actions={<Button label={text`Close`} onPress={props.onClose} />}
        >
            <Stack>
                <Note text={text`Functions for troubleshooting. Use them with care.`} />
                <Button
                    label={text`Force Onboarding`}
                    onPress={async () => {
                        const saved = await props.ports.post('/api/settings/save-partial', {
                            keys: { firstRun: true },
                        });
                        if (!saved.ok) throw text`Not saved: HTTP ${saved.status}`;
                        location.reload();
                    }}
                />
                <Note text={text`Starts the welcome again.`} />
                <Field label={text`Input text`}>
                    <TextField
                        value={prompt()}
                        onChange={(typed) => void setPrompt(typed)}
                        onType={(typed) => void setPrompt(typed)}
                    />
                </Field>
                <Button
                    label={text`Send a Generation Request`}
                    onPress={async () => {
                        try {
                            setReply(await props.ports.replyTo(prompt()));
                        } catch (error) {
                            throw failure(error);
                        }
                    }}
                />
                <Note text={text`Generates text with the connection in use.`} />
                <Show when={reply()}>{(got) => <Note text={text`${got() as Data}`} />}</Show>
                <Button
                    label={text`Delete Itemized Prompts`}
                    tone="danger"
                    onPress={async () => {
                        const cleared = await props.ports.post('/api/itemized-prompts/clear');
                        if (!cleared.ok) throw text`The prompt breakdowns were not deleted.`;
                        setTold(text`Itemized prompts deleted.`);
                    }}
                />
                <Note text={text`Deletes every stored prompt breakdown.`} />
                <Show when={told()}>{(what) => <Note text={what()} />}</Show>
            </Stack>
        </Dialog>
    );
}
