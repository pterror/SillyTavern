/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, Name, Note, Picker, Row, Show } from '@st/kit';
import type { PickerOption, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { TagName } from './types.ts';

export type DeleteAnswer = { mergeInto: TagName | null };
export type DeletePorts = {
    /** The tags named like `term`; rejects if they couldn't be read. */
    search(this: void, term: string): Promise<TagName[]>;
};

/** Asks whether to delete `tag`, and which tag, if any, takes over its characters and groups. */
export function DeleteTag(props: {
    tag: TagName;
    old: DeletePorts;
    answer: (answer: DeleteAnswer | null) => void;
}): View {
    const [target, setTarget] = createSignal<TagName | null>(null);
    const found = new Map<string, TagName>();
    const search = async (term: string): Promise<PickerOption[]> => {
        const tags = (await props.old.search(term.trim())).filter((tag) => tag.id !== props.tag.id);
        for (const tag of tags) found.set(tag.id, tag);
        return tags.map((tag) => ({ id: tag.id, label: text`${tag.name}`, look: tag.thing }));
    };
    return (
        <Dialog
            title={text`Delete tag`}
            onClose={() => props.answer(null)}
            actions={
                <>
                    <Button
                        label={text`Delete`}
                        icon="delete"
                        tone="danger"
                        onPress={() => {
                            props.answer({ mergeInto: target() });
                        }}
                    />
                    <Button
                        label={text`Cancel`}
                        onPress={() => {
                            props.answer(null);
                        }}
                    />
                </>
            }
        >
            <Row>
                <Show when={props.tag.thing} fallback={text`${props.tag.name}`}>
                    {(thing) => <Name name={props.tag.name} thing={thing()} />}
                </Show>
            </Row>
            <Note text={text`To keep its characters and groups tagged, choose a tag to merge it into.`} />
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
