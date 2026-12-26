/** @jsxImportSource @st/kit */
import { Avatar, Button, Row, Show, Stack, ToggleButton, chooseFiles } from '@st/kit';
import type { AppClient } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW, IMAGE_VIEW } from '../protocol.ts';
import type { CardView, ImageView, Lorebook, NewParts } from '../protocol.ts';
import type { Editing } from './editing.ts';
import { OpenLorebook, UndoRedo, pictureOf } from './Header.tsx';
import { NameField } from './NameField.tsx';
import type { LinkedLorebooks } from './WorldLink.tsx';

type Parts = Partial<{ name: string; fav: boolean; world: string | null } & NewParts>;

// Sets parts of the tab's new character; rejects with why it was refused.
export const setParts = async (client: AppClient, parts: Parts) => {
    const result = await client.send('characterEditor.newParts', parts);
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
};

// Those of the tab's new character, which keeps their names until it is created.
export function newLorebooks(client: AppClient, all: () => readonly Lorebook[]): LinkedLorebooks {
    const card = client.view<CardView>(CARD_VIEW);
    // One that is gone has no id; a colon is in no id.
    const named = (name: Data): Lorebook => all().find((each) => each.name === name) ?? { id: `gone:${name}`, name };
    const main = () => {
        const name = card()?.card?.new?.world ?? null;
        return name === null ? null : named(name);
    };
    const others = () => (card()?.card?.new?.extraBooks ?? []).map(named);
    const nameOf = (id: string) => [...all(), ...others()].find((each) => each.id === id)?.name;
    return {
        all,
        main,
        others,
        linkMain: (id) => setParts(client, { world: id === null ? null : (nameOf(id) ?? null) }),
        linkOthers: (ids) => setParts(client, { extraBooks: ids.map(nameOf).filter((name) => name !== undefined) }),
    };
}

// A new character's page actions: undo, redo, and creating it.
export function NewActions(props: {
    editing: Editing;
    can: (which: 'undo' | 'redo') => boolean;
    create: () => Promise<void>;
}) {
    return (
        <Row>
            <UndoRedo editing={props.editing} can={props.can} />
            <Button label={text`Create`} icon="check" tone="primary" onPress={props.create} />
        </Row>
    );
}

// A new character's picture, name, and the actions on them.
export function NewHeader(props: { editing: Editing; lorebook: Lorebook | null }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const image = props.editing.client.view<ImageView>(IMAGE_VIEW);
    const now = () => card()?.card;
    const shown = () => image()?.image ?? null;
    const saved = async (sent: ReturnType<AppClient['send']>) => {
        const result = await sent;
        if (!result.ok) throw text`Not saved: ${result.error as Data}`;
    };
    const choose = async () => {
        const [chosen] = await chooseFiles({ accept: 'image/*' });
        if (chosen !== undefined) await saved(props.editing.client.send('characterEditor.newImage', {}, chosen));
    };
    const crop = async () => {
        const at = shown();
        if (at === null) return;
        const chosen = await props.editing.ports.askCrop(at, now()?.new?.crop ?? null);
        if (chosen !== null) await setParts(props.editing.client, { crop: chosen.crop });
    };
    return (
        <Row>
            <Avatar label={text`Image`} of={pictureOf(shown())} animated={props.editing.ports.animated()} />
            <Stack>
                <NameField name={props.editing.name} placeholder={text`Name this character`} />
                <Row>
                    <ToggleButton
                        label={text`Favorite`}
                        icon="favorite"
                        iconOnly
                        value={now()?.fav === true}
                        onChange={(fav) => setParts(props.editing.client, { fav })}
                    />
                    <Button label={text`Choose the image`} icon="image" iconOnly onPress={choose} />
                    <Show when={shown() !== null}>
                        <Button label={text`Crop the image`} icon="crop" iconOnly onPress={crop} />
                        <Button
                            label={text`Remove the image`}
                            icon="delete"
                            iconOnly
                            onPress={() => saved(props.editing.client.send('characterEditor.removeNewImage', {}))}
                        />
                    </Show>
                    <OpenLorebook editing={props.editing} lorebook={props.lorebook} />
                </Row>
            </Stack>
        </Row>
    );
}
