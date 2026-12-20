/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { text } from '@st/protocol/text';
import { Button, Field, For, Show, Stack, Switch } from '@st/kit';
import type { View } from '@st/kit';

export function Good(props: { names: readonly string[] }): View {
    const [on, setOn] = createSignal(false);
    return (
        <Stack>
            <Field label={text`Stream replies`}>
                <Switch value={on()} onChange={(next) => void setOn(next)} />
            </Field>
            <Show when={on()}>
                <Button
                    label={text`Stop`}
                    onPress={() => {
                        setOn(false);
                    }}
                />
            </Show>
            <For each={props.names}>{() => <Button label={text`Open`} />}</For>
        </Stack>
    );
}
