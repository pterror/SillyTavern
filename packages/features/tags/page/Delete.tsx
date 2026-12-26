/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, Name, Note, Picker, Row, Show } from '@st/kit';
import type { PickerOption, View } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Tag } from '../protocol.ts';
import { findTags } from './ask.ts';

/**
 * Asks whether to delete `tag`, and which tag, if any, takes over its characters. What `remove` rejects with is said at
 * the button; `close` is called once it is done or given up.
 */
export function DeleteTag(props: {
    tag: Tag;
    remove: (mergeInto: Tag | null) => Promise<unknown>;
    close: () => void;
}): View {
    const [target, setTarget] = createSignal<Tag | null>(null);
    const find = findTags(useTab().client);
    const found = new Map<string, Tag>();
    const search = async (term: string): Promise<PickerOption[]> => {
        const tags = (await find(term.trim())).filter((tag) => tag.id !== props.tag.id);
        for (const tag of tags) found.set(tag.id, tag);
        return tags.map((tag) => ({ id: tag.id, label: text`${tag.name}`, look: tag.thing }));
    };
    const close = () => {
        props.close();
    };
    return (
        <Dialog
            title={text`Delete tag`}
            onClose={close}
            actions={
                <>
                    <Button
                        label={text`Delete`}
                        icon="delete"
                        tone="danger"
                        onPress={async () => {
                            await props.remove(target());
                            close();
                        }}
                    />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Row>
                <Name name={props.tag.name} thing={props.tag.thing} />
            </Row>
            <Note text={text`To keep its characters tagged, choose a tag to merge it into.`} />
            <Field label={text`Merge into`}>
                <Picker
                    options={{ search }}
                    value={target()?.id ?? null}
                    placeholder={text`Search for a tag`}
                    onChange={(id) => {
                        setTarget(found.get(id) ?? null);
                    }}
                />
            </Field>
            <Show when={target() !== null}>
                <Button
                    label={text`Don't merge`}
                    icon="clear"
                    onPress={() => {
                        setTarget(null);
                    }}
                />
            </Show>
        </Dialog>
    );
}
