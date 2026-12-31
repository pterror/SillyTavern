/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, Picker, Show, TextField } from '@st/kit';
import type { View } from '@st/kit';
import { applyingLevelOf } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { VIEW, pageFieldOf } from '../protocol.ts';
import type { SettingsView } from '../protocol.ts';
import { sent } from './setting.ts';

/** Makes a connection and applies it; what the page is filled in with after that is saved to it. */
export function NewConnection(): View {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const [asking, setAsking] = createSignal(false);
    const canApply = () => applyingLevelOf(view()?.range.to ?? 'default', view()?.switches ?? {}) !== 'default';
    return (
        <Show when={canApply()}>
            <Button
                label={text`New Connection`}
                icon="add"
                onPress={() => {
                    setAsking(true);
                }}
            />
            <Show when={asking()}>
                <Asked
                    onClose={() => {
                        setAsking(false);
                    }}
                />
            </Show>
        </Show>
    );
}

function Asked(props: { onClose: () => void }): View {
    const { client } = useTab();
    const [name, setName] = createSignal('');
    const [type, setType] = createSignal('');
    const field = pageFieldOf('connection/type');
    const types =
        field?.kind === 'select'
            ? (field.options ?? [])
                  .filter(({ value }) => value !== '')
                  .map(({ value, label }) => ({ id: String(value), label }))
            : [];
    const create = async () => {
        if (name().trim() === '') throw text`Enter a name.`;
        if (type() === '') throw text`Choose an API.`;
        await sent(client.send('settings.newConnection', { name: name(), type: type() }));
        props.onClose();
    };
    return (
        <Dialog
            title={text`New Connection`}
            onClose={() => {
                props.onClose();
            }}
            actions={[
                <Button label={text`Create`} icon="add" tone="primary" onPress={create} />,
                <Button
                    label={text`Cancel`}
                    onPress={() => {
                        props.onClose();
                    }}
                />,
            ]}
        >
            <TextField
                label={text`Name`}
                value={name()}
                onChange={(typed) => {
                    setName(typed);
                }}
            />
            <Field label={text`API`}>
                <Picker
                    options={types}
                    value={type()}
                    onChange={(id) => {
                        setType(id);
                    }}
                />
            </Field>
        </Dialog>
    );
}
