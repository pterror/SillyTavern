/** @jsxImportSource @st/kit */
import { Avatar, Button, Field, Row, Show, Stack, TextField, ToggleButton } from '@st/kit';
import type { AppClient } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW, IMAGE_VIEW } from '../protocol.ts';
import type { CardView, ImageView, NewParts } from '../protocol.ts';
import type { Editing } from './editing.ts';
import { UndoRedo } from './Header.tsx';
import type { OldPage } from './ports.ts';
import type { WorldActions } from './WorldLink.tsx';

type Parts = Partial<{ name: string; fav: boolean; world: string | null } & NewParts>;

// Sets parts of the tab's new character; rejects with why it was refused.
const setParts = async (client: AppClient, parts: Parts) => {
    const result = await client.send('characterEditor.newParts', parts);
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
};

// `WorldActions` for the tab's new character, whose world and books live in its state until it is created.
export function newWorldActions(client: AppClient, old: OldPage): WorldActions {
    const card = client.view<CardView>(CARD_VIEW);
    return {
        worldNames: () => old.actions.worldNames(),
        extraBooks: () => card()?.card?.new?.extraBooks ?? [],
        linkWorld: (_avatar, world) => setParts(client, { world }),
        linkExtraBooks: (_avatar, extraBooks) => setParts(client, { extraBooks }),
        openWorld: (name) => old.actions.openWorld(name),
        openBook: async () => {},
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
export function NewHeader(props: { editing: Editing }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const image = props.editing.client.view<ImageView>(IMAGE_VIEW);
    const now = () => card()?.card;
    const shown = () => image()?.image ?? null;
    const ports = props.editing.old.newCharacter;
    const setImage = async (picked: string | null) => {
        const result = await props.editing.client.send('characterEditor.newImage', { image: picked });
        if (!result.ok) throw text`Not saved: ${result.error as Data}`;
    };
    const upload = async () => {
        const picked = await ports.pickImage();
        if (picked !== null) await setImage(picked);
    };
    const crop = async () => {
        const at = shown();
        if (at === null) return;
        const chosen = await ports.crop(at, now()?.new?.crop ?? null);
        if (chosen) await setParts(props.editing.client, { crop: chosen.crop });
    };
    const linked = () => {
        const name = now()?.world ?? null;
        return name !== null && props.editing.old.actions.worldNames().includes(name) ? name : null;
    };
    return (
        <Row>
            <Avatar
                label={text`Image`}
                of={{ images: [{ url: shown() ?? ports.defaultImage, still: null }], collage: false }}
                animated={props.editing.old.animated()}
            />
            <Stack>
                <Field label={text`Name`}>
                    <TextField
                        value={now()?.name ?? ''}
                        placeholder={text`Name this character`}
                        onChange={(name) => setParts(props.editing.client, { name })}
                    />
                </Field>
                <Row>
                    <ToggleButton
                        label={text`Favorite`}
                        icon="favorite"
                        iconOnly
                        value={now()?.fav === true}
                        onChange={(fav) => setParts(props.editing.client, { fav })}
                    />
                    <Button label={text`Choose the image`} icon="image" iconOnly onPress={upload} />
                    <Show when={shown() !== null}>
                        <Button label={text`Crop the image`} icon="crop" iconOnly onPress={crop} />
                        <Button label={text`Remove the image`} icon="delete" iconOnly onPress={() => setImage(null)} />
                    </Show>
                    <Button
                        label={text`Open the linked world`}
                        icon="world"
                        iconOnly
                        disabled={linked() === null}
                        onPress={() => {
                            const name = linked();
                            if (name !== null) props.editing.old.actions.openWorld(name);
                        }}
                    />
                </Row>
            </Stack>
        </Row>
    );
}
