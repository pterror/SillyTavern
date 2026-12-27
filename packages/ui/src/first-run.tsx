/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, Link, Note, Stack, TextField } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Ask } from './connection-extras.tsx';
import type { Post } from './http.ts';

const DEFAULT_NAME = 'User';

function Welcome(props: { onImport: () => void; onAnswer: (name: string) => void }): View {
    const [name, setName] = createSignal(DEFAULT_NAME);
    const confirm = () => {
        props.onAnswer(name());
    };
    return (
        <Dialog
            title={text`Welcome to SillyTavern!`}
            onClose={confirm}
            actions={<Button label={text`OK`} tone="primary" onPress={confirm} />}
        >
            <Stack>
                <Note text={text`SillyTavern is aimed at advanced users.`} />
                <Link label={text`Official Documentation`} url="https://docs.sillytavern.app/" />
                <Link label={text`Discord server`} url="https://discord.gg/sillytavern" />
                <Note text={text`Looking for AI characters? Import them from supported sources.`} />
                <Button label={text`Import`} onPress={props.onImport} />
                <Note
                    text={text`Before you get started, you must select a persona name. This can be changed at any time on the Personas page.`}
                />
                <Field label={text`Persona Name`}>
                    <TextField
                        value={name()}
                        onChange={(typed) => void setName(typed)}
                        onType={(typed) => void setName(typed)}
                        onConfirm={confirm}
                    />
                </Field>
            </Stack>
        </Dialog>
    );
}

/** At the first start with this data, asks for the name of the first persona. */
export async function welcomeAtFirstRun(how: {
    post: Post;
    ask: Ask;
    importCharacters: () => void;
    /** Names the persona in use. Its error is said. */
    nameUser: (name: string) => Promise<void>;
}): Promise<void> {
    const response = await how.post('/api/settings/get');
    if (!response.ok) throw new Error(`The settings were not read: HTTP ${response.status}`);
    const { settings } = (await response.json()) as { settings?: string };
    if (settings === undefined || (JSON.parse(settings) as { firstRun?: unknown }).firstRun !== true) return;
    const name = await how.ask<string>((answer) => <Welcome onImport={how.importCharacters} onAnswer={answer} />);
    if (name.trim() !== '') await how.nameUser(name.replace('\n', ' '));
    const saved = await how.post('/api/settings/save-partial', { keys: { firstRun: false } });
    if (!saved.ok) console.error(`firstRun was not saved: HTTP ${saved.status}`);
}
