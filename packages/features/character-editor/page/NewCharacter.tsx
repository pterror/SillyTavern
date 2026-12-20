import { Show } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import type { Client } from '@st/page/client';
import { CARD_VIEW, IMAGE_VIEW } from '../protocol.ts';
import type { CardView, ImageView, NewParts } from '../protocol.ts';
import type { OldPage } from './ports.ts';
import type { WorldActions } from './WorldLink.tsx';

type Parts = Partial<Pick<NonNullable<CardView['card']>, 'name' | 'fav' | 'world'> & NewParts>;

// Sets parts of the tab's new character; reports a refusal via `old.failed`.
const setParts = (client: Client, old: OldPage, parts: Parts) =>
    client.send('characterEditor.newParts', parts).then((result) => {
        if (!result.ok) old.failed(result.error);
    });

// `WorldActions` for the tab's new character, whose world and books live in its state until it is created.
export function newWorldActions(client: Client, old: OldPage): WorldActions {
    const card = client.view<CardView>(CARD_VIEW);
    return {
        worldNames: () => old.actions.worldNames(),
        extraBooks: () => card()?.card?.new?.extraBooks ?? [],
        linkWorld: (_avatar, world) => setParts(client, old, { world }),
        linkExtraBooks: (_avatar, extraBooks) => setParts(client, old, { extraBooks }),
        openWorld: (name) => old.actions.openWorld(name),
        openBook: async () => {},
    };
}

// Header for a new character: image, name, and whole-character actions, chiefly creating it.
export function NewHeader(props: {
    old: OldPage;
    undo: () => void;
    redo: () => void;
    can: (which: 'undo' | 'redo') => boolean;
    create: () => void;
    creating: boolean;
}) {
    const { t } = useUi();
    const client = useTab().client;
    const card = client.view<CardView>(CARD_VIEW);
    const image = client.view<ImageView>(IMAGE_VIEW);
    const now = () => card()?.card;
    const shown = () => image()?.image ?? null;
    const ports = props.old.newCharacter;
    const parts = (given: Parts) => void setParts(client, props.old, given);
    const setImage = (picked: string | null) =>
        client.send('characterEditor.newImage', { image: picked }).then((result) => {
            if (!result.ok) props.old.failed(result.error);
        });
    const upload = async () => {
        const picked = await ports.pickImage();
        if (picked !== null) await setImage(picked);
    };
    const crop = async () => {
        const at = shown();
        if (at === null) return;
        const chosen = await ports.crop(at, now()?.new?.crop ?? null);
        if (chosen) parts({ crop: chosen.crop });
    };
    const fav = () => now()?.fav === true;
    const world = () => now()?.world ?? null;
    const linked = () => {
        const name = world();
        return name !== null && props.old.actions.worldNames().includes(name) ? name : null;
    };
    return (
        <header class="character-editor-header character-editor-new">
            <button
                type="button"
                class="character-editor-avatar-button"
                title={t('Choose the image')}
                aria-label={t('Choose the image')}
                onClick={() => void upload()}
            >
                <img class="character-editor-avatar" src={shown() ?? ports.defaultImage} alt="" />
            </button>
            <div class="character-editor-title">
                <input
                    class="text_pole character-editor-new-name"
                    value={now()?.name ?? ''}
                    placeholder={t('Name this character')}
                    aria-label={t('Name')}
                    onChange={(event) => parts({ name: event.currentTarget.value })}
                />
            </div>
            <div class="character-editor-actions">
                <button
                    type="button"
                    class={['menu_button fa-solid fa-star character-editor-fav', { fav: fav() }]}
                    title={fav() ? t('Remove from favorites') : t('Add to favorites')}
                    aria-label={t('Favorite')}
                    aria-pressed={fav() ? 'true' : 'false'}
                    onClick={() => parts({ fav: !fav() })}
                />
                <Show when={shown() !== null}>
                    <button
                        type="button"
                        class="menu_button fa-solid fa-crop-simple character-editor-crop"
                        title={t('Crop the image')}
                        aria-label={t('Crop the image')}
                        onClick={() => void crop()}
                    />
                    <button
                        type="button"
                        class="menu_button fa-solid fa-image character-editor-remove-image"
                        title={t('Remove the image')}
                        aria-label={t('Remove the image')}
                        onClick={() => void setImage(null)}
                    />
                </Show>
                <button
                    type="button"
                    class={[
                        'menu_button fa-solid fa-globe character-editor-world',
                        { world_set: linked() !== null, missing: world() !== null && linked() === null },
                    ]}
                    title={world() === null ? t('No world is linked') : t('Open the linked world')}
                    disabled={linked() === null}
                    aria-label={t('World')}
                    onClick={() => {
                        const name = linked();
                        if (name !== null) props.old.actions.openWorld(name);
                    }}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-rotate-left character-editor-undo"
                    title={t('Undo')}
                    aria-label={t('Undo')}
                    disabled={!props.can('undo')}
                    onClick={() => props.undo()}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-rotate-right character-editor-redo"
                    title={t('Redo')}
                    aria-label={t('Redo')}
                    disabled={!props.can('redo')}
                    onClick={() => props.redo()}
                />
                <button
                    type="button"
                    class="menu_button menu_button_icon character-editor-create"
                    title={t('Create the character and open its chat')}
                    disabled={props.creating}
                    onClick={() => props.create()}
                >
                    <i class="fa-solid fa-user-check" />
                    <span>{t('Create')}</span>
                </button>
            </div>
        </header>
    );
}
