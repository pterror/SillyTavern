/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Checkbox, Dialog, For, Name, Note, Row, Section, Show } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { TagName } from './types.ts';

/** A card's tags: those that exist already, new ones, and folder tags. `name`: the character's. */
export type ImportView = { name: Data; existing: TagName[]; fresh: TagName[]; folders: TagName[] };
export type ImportAnswer = { mode: 'selected' | 'all' | 'existing' | 'none'; names: string[]; remember: boolean };

type Group = 'existing' | 'fresh' | 'folders';
const GROUPS: readonly { group: Group; title: Text }[] = [
    { group: 'existing', title: text`Tags you have` },
    { group: 'fresh', title: text`New tags` },
    { group: 'folders', title: text`Folder tags` },
];

/** Asks which of a card's tags to import; the person may first remove the ones they don't want. */
export function ImportTags(props: { view: ImportView; answer: (value: ImportAnswer | null) => void }): View {
    const [rows, setRows] = createSignal({
        existing: props.view.existing,
        fresh: props.view.fresh,
        folders: props.view.folders,
    });
    const [remember, setRemember] = createSignal(false);
    const finish = (mode: ImportAnswer['mode']) => {
        const now = rows();
        const chosen =
            mode === 'none'
                ? []
                : mode === 'existing'
                  ? [...now.existing, ...now.folders]
                  : [...now.existing, ...now.fresh, ...now.folders];
        props.answer({ mode, names: chosen.map((tag) => tag.name), remember: remember() });
    };
    const remove = (group: Group, id: string) =>
        setRows((now) => ({ ...now, [group]: now[group].filter((tag) => tag.id !== id) }));
    return (
        <Dialog
            title={text`Import tags for ${props.view.name}`}
            onClose={() => props.answer(null)}
            actions={
                <>
                    <Button label={text`Import these`} tone="primary" onPress={() => finish('selected')} />
                    <Button label={text`Import all`} onPress={() => finish('all')} />
                    <Button label={text`Import only tags you have`} onPress={() => finish('existing')} />
                    <Button label={text`Import none`} onPress={() => finish('none')} />
                    <Button
                        label={text`Cancel`}
                        onPress={() => {
                            props.answer(null);
                        }}
                    />
                </>
            }
        >
            <Note text={text`Remove the tags you don't want, then choose what to import.`} />
            <For each={GROUPS}>
                {(each) => (
                    <Show when={each.group !== 'folders' || rows().folders.length > 0}>
                        <Section title={each.title}>
                            <For each={rows()[each.group]}>
                                {(tag) => (
                                    <Row>
                                        <Show when={tag.thing} fallback={text`${tag.name}`}>
                                            {(thing) => <Name name={tag.name} thing={thing()} />}
                                        </Show>
                                        <Button
                                            label={text`Remove ${tag.name}`}
                                            icon="clear"
                                            iconOnly
                                            onPress={() => {
                                                remove(each.group, tag.id);
                                            }}
                                        />
                                    </Row>
                                )}
                            </For>
                        </Section>
                    </Show>
                )}
            </For>
            <Checkbox
                label={text`Remember my choice`}
                value={remember()}
                onChange={(on) => {
                    setRemember(on);
                }}
            />
        </Dialog>
    );
}
