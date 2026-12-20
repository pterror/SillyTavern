/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Field, Note, Picker, Section, Show } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW } from '../protocol.ts';
import type { CardView } from '../protocol.ts';
import type { Editing } from './editing.ts';
import type { CardActions } from './ports.ts';

export type WorldActions = Pick<
    CardActions,
    'worldNames' | 'extraBooks' | 'linkWorld' | 'linkExtraBooks' | 'openWorld' | 'openBook'
>;

// The Primary Lorebook picker's option for none; no world is named ''.
const NONE = '';

// The character's linked world (the card's `extensions.world`) and extra books, in a section closed at first.
export function WorldLink(props: { editing: Editing; actions: WorldActions }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const world = () => card()?.card?.world ?? null;
    // Read on opening and after each change, since the legacy page owns both lists.
    const [names, setNames] = createSignal<readonly Data[]>([]);
    const [extras, setExtras] = createSignal<readonly Data[]>([]);
    const [open, setOpen] = createSignal(false);
    const read = () => {
        setNames(props.actions.worldNames());
        setExtras(props.actions.extraBooks(props.editing.avatar));
    };
    const missing = () => {
        const linked = world();
        return linked !== null && names().length > 0 && !names().includes(linked) ? linked : null;
    };
    const named = (name: Data) => ({ id: name, label: text`${name}` });
    const primary = () => {
        const linked = missing();
        return [{ id: NONE, label: text`None` }, ...(linked === null ? [] : [named(linked)]), ...names().map(named)];
    };
    const title = () => {
        const linked = world();
        return linked === null ? text`World: none` : text`World: ${linked}`;
    };
    return (
        <Section
            title={title()}
            collapsible
            open={open()}
            onOpenChange={(next) => {
                setOpen(next);
                if (next) read();
            }}
        >
            <Show when={missing()}>{(linked) => <Note text={text`The world ${linked()} doesn’t exist.`} />}</Show>
            <Field label={text`Primary Lorebook`}>
                <Picker
                    value={world() ?? NONE}
                    options={primary()}
                    onChange={(id) => props.actions.linkWorld(props.editing.avatar, id === NONE ? null : id).then(read)}
                />
            </Field>
            <Field label={text`Additional Lorebooks`}>
                <Picker
                    multiple
                    value={extras()}
                    options={names()
                        .filter((name) => name !== world())
                        .map(named)}
                    onChange={(books) => props.actions.linkExtraBooks(props.editing.avatar, [...books]).then(read)}
                />
            </Field>
            <Show when={card()?.card?.book}>
                <Button
                    label={text`View / Edit Embedded Lore`}
                    onPress={() => props.actions.openBook(props.editing.avatar)}
                />
            </Show>
        </Section>
    );
}
