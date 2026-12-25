/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Field, Picker, Section } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW } from '../protocol.ts';
import type { Card, CardView } from '../protocol.ts';
import type { Editing } from './editing.ts';
import type { CardActions } from './ports.ts';

export type WorldActions = Pick<
    CardActions,
    'worldNames' | 'extraBooks' | 'linkWorld' | 'linkExtraBooks' | 'openWorld'
>;

// Name of the card's main lorebook.
export const worldOf = (card: Card | null | undefined): Data | null =>
    (card?.new ? card.new.world : card?.lorebook?.name) ?? null;

// The Primary Lorebook picker's option for none; no world is named ''.
const NONE = '';

// The character's linked lorebooks, the main one and the others, in a section closed at first.
export function WorldLink(props: { editing: Editing; actions: WorldActions }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const world = () => worldOf(card()?.card);
    // Read on opening and after each change, since the legacy page owns both lists.
    const [names, setNames] = createSignal<readonly Data[]>([]);
    const [extras, setExtras] = createSignal<readonly Data[]>([]);
    const [open, setOpen] = createSignal(false);
    const read = () => {
        setNames(props.actions.worldNames());
        setExtras(props.actions.extraBooks(props.editing.character));
    };
    const named = (name: Data) => ({ id: name, label: text`${name}` });
    // `names` may not have the linked one yet.
    const primary = () => {
        const linked = world();
        const listed = linked === null || names().includes(linked) ? names() : [linked, ...names()];
        return [{ id: NONE, label: text`None` }, ...listed.map(named)];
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
            <Field label={text`Primary Lorebook`}>
                <Picker
                    value={world() ?? NONE}
                    options={primary()}
                    onChange={(id) =>
                        props.actions.linkWorld(props.editing.character, id === NONE ? null : id).then(read)
                    }
                />
            </Field>
            <Field label={text`Additional Lorebooks`}>
                <Picker
                    multiple
                    value={extras()}
                    options={names()
                        .filter((name) => name !== world())
                        .map(named)}
                    onChange={(books) => props.actions.linkExtraBooks(props.editing.character, [...books]).then(read)}
                />
            </Field>
        </Section>
    );
}
