/** @jsxImportSource @st/kit */
import { createEffect, createSignal } from 'solid-js';
import {
    Avatar,
    Button,
    Field,
    Link,
    MenuButton,
    Note,
    Row,
    Show,
    Stack,
    Status,
    TextField,
    ToggleButton,
} from '@st/kit';
import type { MenuAction } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW } from '../protocol.ts';
import type { CardView } from '../protocol.ts';
import type { Editing } from './editing.ts';

const TOKEN_LIMITS = 'https://docs.sillytavern.app/usage/core-concepts/characterdesign/#character-tokens';

// The page's own undo and redo, of the part the user is at.
export function UndoRedo(props: { editing: Editing; can: (which: 'undo' | 'redo') => boolean }) {
    return (
        <>
            <Button
                label={text`Undo`}
                icon="undo"
                iconOnly
                disabled={!props.can('undo')}
                onPress={props.editing.undo}
            />
            <Button
                label={text`Redo`}
                icon="redo"
                iconOnly
                disabled={!props.can('redo')}
                onPress={props.editing.redo}
            />
        </>
    );
}

// A stored character's page actions: undo, redo, its other actions in a menu, and deleting it.
export function Actions(props: { editing: Editing; can: (which: 'undo' | 'redo') => boolean; changed: () => void }) {
    const actions = props.editing.old.actions;
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    // Whether the card has a source link; read again on card changes, since a replace or update can change it.
    const [hasSource, setHasSource] = createSignal(false);
    createEffect(
        () => card()?.card,
        () => {
            void actions.hasSource(props.editing.avatar).then(setHasSource);
        },
    );
    const run = (action: () => Promise<void>) => () => action().finally(props.changed);
    const more = (): MenuAction[] => [
        { label: text`Export as PNG`, onPress: run(() => actions.exportCard(props.editing.avatar, 'png')) },
        { label: text`Export as WebP`, onPress: run(() => actions.exportCard(props.editing.avatar, 'webp')) },
        { label: text`Export as JPEG`, onPress: run(() => actions.exportCard(props.editing.avatar, 'jpeg')) },
        { label: text`Export as JSON`, onPress: run(() => actions.exportCard(props.editing.avatar, 'json')) },
        { label: text`Duplicate`, onPress: run(() => actions.duplicate(props.editing.avatar)) },
        { label: text`Convert to Persona`, onPress: run(() => actions.toPersona(props.editing.avatar)) },
        {
            label: text`Link to Source`,
            disabled: !hasSource(),
            onPress: run(() => actions.openSource(props.editing.avatar)),
        },
        { label: text`Replace / Update`, onPress: run(() => actions.replace(props.editing.avatar)) },
        { label: text`Allow global styles`, onPress: run(() => actions.globalStyles(props.editing.avatar)) },
        {
            label: text`Remove the image`,
            icon: 'image',
            onPress: run(() => actions.removeAvatar(props.editing.avatar)),
        },
    ];
    return (
        <Row>
            <UndoRedo editing={props.editing} can={props.can} />
            <MenuButton label={text`More…`} icon="more" iconOnly items={more()} />
            <Button
                label={text`Delete Character`}
                icon="delete"
                iconOnly
                tone="danger"
                onPress={() => {
                    const character = card()?.card?.character;
                    return character === undefined ? undefined : actions.remove(character);
                }}
            />
        </Row>
    );
}

// A stored character's picture, name, and the actions on them; the card's token totals.
export function Header(props: {
    editing: Editing;
    totals: { total: number; permanent: number } | null;
    // Token total above which the card is flagged as large.
    warnAt: number;
    // Bumped after each action that may change the picture, to draw its new thumbnail.
    shot: number;
    changed: () => void;
}) {
    const actions = props.editing.old.actions;
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const now = () => card()?.card;
    const linked = () => {
        const name = now()?.world ?? null;
        return name !== null && actions.worldNames().includes(name) ? name : null;
    };
    const picture = () => (props.shot, actions.picture(props.editing.avatar));
    const stats = async () => {
        const error = await props.editing.old.openUsageStats(props.editing.avatar);
        if (error !== null) throw text`Not opened: ${error as Data}`;
    };
    return (
        <Row>
            <Avatar label={text`Image`} of={picture()} animated={props.editing.old.animated()} />
            <Stack>
                <Field label={text`Name`}>
                    <TextField
                        value={now()?.name ?? ''}
                        onChange={(name) => {
                            const trimmed = name.trim();
                            return trimmed === '' || trimmed === now()?.name
                                ? undefined
                                : actions.rename(props.editing.avatar, trimmed);
                        }}
                    />
                </Field>
                <Row>
                    <ToggleButton
                        label={text`Favorite`}
                        icon="favorite"
                        iconOnly
                        value={now()?.fav === true}
                        onChange={(fav) => actions.favorite(props.editing.avatar, fav)}
                    />
                    <Button
                        label={text`Change the image`}
                        icon="image"
                        iconOnly
                        onPress={() => actions.uploadAvatar(props.editing.avatar).finally(props.changed)}
                    />
                    <Button
                        label={text`Crop the image`}
                        icon="crop"
                        iconOnly
                        onPress={() => actions.cropAvatar(props.editing.avatar).finally(props.changed)}
                    />
                    <Button
                        label={text`Name style`}
                        icon="look"
                        iconOnly
                        onPress={() => actions.nameStyle(props.editing.avatar)}
                    />
                    <Button
                        label={text`Open the linked world`}
                        icon="world"
                        iconOnly
                        disabled={linked() === null}
                        onPress={() => {
                            const name = linked();
                            if (name !== null) actions.openWorld(name);
                        }}
                    />
                    <Button label={text`Usage stats`} icon="stats" iconOnly onPress={stats} />
                </Row>
                <Totals totals={props.totals} warnAt={props.warnAt} />
            </Stack>
        </Row>
    );
}

function Totals(props: { totals: { total: number; permanent: number } | null; warnAt: number }) {
    return (
        <Show when={props.totals}>
            {(totals) => (
                <Show
                    when={totals().total > props.warnAt}
                    fallback={<Note text={text`~${totals().total} tokens (${totals().permanent} permanent)`} />}
                >
                    <Row>
                        <Status
                            tone="warning"
                            text={text`~${totals().total} tokens (${totals().permanent} permanent): a large card for this context.`}
                        />
                        <Link label={text`About token limits`} url={TOKEN_LIMITS} />
                    </Row>
                </Show>
            )}
        </Show>
    );
}
