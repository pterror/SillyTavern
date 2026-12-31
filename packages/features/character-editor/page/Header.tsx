/** @jsxImportSource @st/kit */
import { Avatar, Button, Link, MenuButton, Note, Row, Show, Stack, Status, ToggleButton } from '@st/kit';
import type { MenuAction } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Avatar as Picture } from '@st/protocol';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW } from '../protocol.ts';
import type { CardView, Lorebook } from '../protocol.ts';
import type { Counts } from './counts.ts';
import type { Editing } from './editing.ts';
import { NameField } from './NameField.tsx';

const TOKEN_LIMITS = 'https://docs.sillytavern.app/usage/core-concepts/characterdesign/#character-tokens';
const NO_PICTURE = 'img/ai4.png';

// `url`: null without a picture.
export const pictureOf = (url: string | null): Picture => ({
    images: [{ url: url ?? NO_PICTURE, still: null }],
    collage: false,
});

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
export function Actions(props: { editing: Editing; can: (which: 'undo' | 'redo') => boolean }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const exported = (format: Parameters<typeof props.editing.ports.actions.exportCard>[2]) => () =>
        props.editing.ports.actions.exportCard(props.editing.character, card()?.card?.name ?? '', format);
    const more = (): MenuAction[] => [
        { label: text`Export as PNG`, onPress: exported('png') },
        { label: text`Export as WebP`, onPress: exported('webp') },
        { label: text`Export as JPEG`, onPress: exported('jpeg') },
        { label: text`Export as JSON`, onPress: exported('json') },
        { label: text`Duplicate`, onPress: () => props.editing.ports.actions.duplicate(props.editing.character) },
        {
            label: text`Add to Personas`,
            onPress: () => props.editing.ports.actions.putInPersonas(props.editing.character),
        },
        {
            label: text`Link to Source`,
            disabled: card()?.card?.hasSource !== true,
            onPress: () => props.editing.ports.actions.openSource(props.editing.character),
        },
        { label: text`Replace / Update`, onPress: () => props.editing.ports.actions.replace(props.editing.character) },
        {
            label: text`Allow global styles`,
            onPress: () => props.editing.ports.actions.globalStyles(props.editing.character),
        },
        {
            label: text`Remove the image`,
            icon: 'image',
            onPress: () => props.editing.ports.actions.removePicture(props.editing.character),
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
                onPress={() => props.editing.ports.actions.remove(props.editing.character)}
            />
        </Row>
    );
}

export function OpenLorebook(props: { editing: Editing; lorebook: Lorebook | null }) {
    return (
        <Button
            label={text`Open Linked World`}
            icon="world"
            iconOnly
            disabled={props.lorebook === null}
            onPress={() => {
                if (props.lorebook !== null) props.editing.ports.openLorebook(props.lorebook.id);
            }}
        />
    );
}

// A stored character's picture, name, and the actions on them; the card's token totals.
export function Header(props: { editing: Editing; totals: ReturnType<Counts['totals']>; lorebook: Lorebook | null }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const now = () => card()?.card;
    const opening = (open: (character: string) => Promise<string | null>) => async () => {
        const error = await open(props.editing.character);
        if (error !== null) throw text`Not opened: ${error as Data}`;
    };
    return (
        <Row>
            <Avatar
                label={text`Image`}
                of={now()?.picture ?? pictureOf(null)}
                animated={props.editing.ports.animated()}
                onPress={
                    now()?.picture
                        ? () => props.editing.ports.showPicture(props.editing.character, now()?.name ?? '')
                        : undefined
                }
            />
            <Stack>
                <NameField name={props.editing.name} />
                <Row>
                    <ToggleButton
                        label={text`Favorite`}
                        icon="favorite"
                        iconOnly
                        value={now()?.fav === true}
                        onChange={(fav) => props.editing.ports.actions.favorite(props.editing.character, fav)}
                    />
                    <Button
                        label={text`Change the image`}
                        icon="image"
                        iconOnly
                        onPress={() => props.editing.ports.actions.changePicture(props.editing.character)}
                    />
                    <Button
                        label={text`Crop the image`}
                        icon="crop"
                        iconOnly
                        onPress={() => props.editing.ports.actions.cropPicture(props.editing.character)}
                    />
                    <Button
                        label={text`Name Look`}
                        icon="look"
                        iconOnly
                        onPress={opening((id) => props.editing.ports.openNameStyle(id))}
                    />
                    <OpenLorebook editing={props.editing} lorebook={props.lorebook} />
                    <Button
                        label={text`Go to Last Message`}
                        icon="character"
                        onPress={opening((id) => props.editing.ports.openLast(id))}
                    />
                    <Button
                        label={text`View History`}
                        icon="history"
                        iconOnly
                        onPress={opening((id) => props.editing.ports.openHistory(id))}
                    />
                    <Button
                        label={text`Usage stats`}
                        icon="stats"
                        iconOnly
                        onPress={opening((id) => props.editing.ports.openUsageStats(id))}
                    />
                </Row>
                <Totals totals={props.totals} />
            </Stack>
        </Row>
    );
}

function Totals(props: { totals: ReturnType<Counts['totals']> }) {
    return (
        <Show when={props.totals}>
            {(totals) => (
                <Show
                    when={totals().isLarge}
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
