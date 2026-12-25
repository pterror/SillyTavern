/** @jsxImportSource @st/kit */
import { createEffect, createMemo, createSignal } from 'solid-js';
import {
    Avatar,
    Badge,
    Button,
    Dialog,
    Field,
    Inline,
    Note,
    NumberField,
    Page,
    Picker,
    PictureGrid,
    Row,
    Select,
    Show,
    Split,
    Stack,
    Status,
    TextEditor,
    TextField,
    chooseFiles,
    download,
    piece,
    useTextMatch,
} from '@st/kit';
import type { Child, MenuAction, PictureItem, SelectOption } from '@st/kit';
import { useTab } from '@st/page/app';
import type { ActionResult } from '@st/page/app';
import type { Payload } from '@st/protocol';
import { levelText } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { FROM_MESSAGE, IN_USE_VIEW, VIEW } from '../protocol.ts';
import type { actions, Backup, InUseView, Persona, PersonasView, Position, Restored, Role } from '../protocol.ts';

type Actions = typeof actions;

/**
 * What can be done with any character, as its own page does it: each runs its own dialogs and reports its own failures.
 * `character` is always an id. `listed`: puts it in these lists and takes it out of the others; resolves to why not, or
 * null.
 */
export type CharacterPorts = {
    rename(character: string, name: string): Promise<void>;
    duplicate(character: string): Promise<void>;
    remove(characters: readonly string[]): Promise<void>;
    changePicture(character: string): Promise<void>;
    cropPicture(character: string): Promise<void>;
    linkLorebook(character: string, name: string | null): Promise<void>;
    listed(character: string, lists: ('characters' | 'personas')[]): Promise<string | null>;
    edit(character: string): void;
};

/**
 * Services from the rest of the app. `post`: a route. `create`: makes a character in the Personas list. `countTokens`:
 * the text's token count with the connection's tokenizer, or null if it can't be counted.
 */
export type OldPage = {
    post(path: string, body: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
    create(name: string, image: Upload | null): Promise<{ character: string } | { error: string }>;
    countTokens(text: string): Promise<number | null>;
};

/**
 * `levels`: the level range's controls; `thumbnailSize`, `sortOrder`: those settings' controls. `worlds`: the user's
 * lorebook names; `openWorld` opens one in the Worlds page. `openUsageStats`: opens the user's usage stats; resolves to
 * why it didn't, or null. All given by the composition root.
 */
export type PersonasProps = {
    old: OldPage;
    characters: CharacterPorts;
    levels: Child;
    thumbnailSize: Child;
    sortOrder: Child;
    worlds: () => readonly Data[];
    openWorld: (world: string) => void;
    openUsageStats: () => Promise<Text | null>;
};

const POSITION_OPTIONS = [
    { value: 'none', label: text`None (disabled)` },
    { value: 'prompt', label: text`In Story String / Prompt Manager` },
    { value: 'before_note', label: text`Top of Author’s Note` },
    { value: 'after_note', label: text`Bottom of Author’s Note` },
    { value: 'chat', label: text`Among the messages, at a depth` },
] as const satisfies readonly (SelectOption & { value: Position })[];
const ROLE_OPTIONS = [
    { value: 'system', label: text`System` },
    { value: 'user', label: text`User` },
    { value: 'assistant', label: text`Assistant` },
] as const satisfies readonly (SelectOption & { value: Role })[];

// The lorebook picker's option for none; no lorebook is named ''.
const NO_WORLD = '';

// Settles once it is done; a refusal rejects with why, for the control to show.
async function done<T extends { ok: true } | { ok: false; error: string }>(
    sent: Promise<T>,
): Promise<T & { ok: true }> {
    const result = await sent;
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
    return result as T & { ok: true };
}

/** What a dialog asks: drawn until `answer` is called. */
type Asking = (answer: () => void) => Child;

/**
 * The characters of the Personas list in a picture grid, with one open for editing beside it (the one the user plays
 * until another is opened). Choosing one plays it: it is stated at the top of the tab's level range, and opened. Its
 * other actions are in its menu, and picked ones are deleted together.
 */
export function Personas(props: PersonasProps) {
    const { client } = useTab();
    const view = client.view<PersonasView>(VIEW);
    const inUse = client.view<InUseView>(IN_USE_VIEW);
    const matches = useTextMatch();
    const [search, setSearch] = createSignal('');
    const [notice, setNotice] = createSignal<Text | null>(null);
    const [openId, setOpenId] = createSignal<string | null>(null);
    // In a narrow container, whether the grid shows instead of the open persona.
    const [listShown, setListShown] = createSignal(true);
    const [asking, setAsking] = createSignal<Asking | null>(null);
    const send = <T extends keyof Actions>(
        type: T,
        payload: Payload<Actions, T>,
    ): Promise<ActionResult & { ok: true }> => done(client.send(type, payload));
    // Draws `dialog` until it answers; settles then.
    const ask = (dialog: Asking) =>
        new Promise<void>((resolve) => {
            setAsking(
                () => (answer: () => void) =>
                    dialog(() => {
                        answer();
                        resolve();
                    }),
            );
        });
    const answered = () => setAsking(null);
    const shownDialog = createMemo(() => asking()?.(answered) ?? null);

    const byId = createMemo(() => new Map((view()?.personas ?? []).map((each) => [each.character, each])));
    const shown = createMemo(() =>
        (view()?.personas ?? []).filter((each) => matches(search(), each.name, each.title, each.description)),
    );
    const opened = () => byId().get(openId() ?? inUse()?.character ?? '') ?? null;
    const itemOf = (character: string): PictureItem => {
        const persona = byId().get(character);
        return persona === undefined
            ? { title: text``, picture: null }
            : { title: text`${persona.name}`, picture: persona.thumbnail };
    };

    const open = (character: string) => {
        setOpenId(character);
        setListShown(false);
    };
    const use = async (character: string) => {
        open(character);
        await send('personas.use', { character });
    };

    const create = (image: Upload | null) =>
        ask((answer) => (
            <NameDialog
                onDone={async (name) => {
                    if (name !== null) {
                        const made = await props.old.create(name, image);
                        if ('error' in made) throw text`${made.error as Data}`;
                        open(made.character);
                    }
                    answer();
                }}
            />
        ));
    const createFromImage = async () => {
        const [chosen] = await chooseFiles({ accept: 'image/*' });
        if (chosen !== undefined) await create(chosen);
    };
    const backup = async () => {
        const made = await send('personas.backup', {});
        const file = made.outcome as Backup;
        download(file.fileName, file.json, 'application/json');
    };
    const restore = async () => {
        setNotice(null);
        const [chosen] = await chooseFiles({ accept: '.json,application/json' });
        if (chosen === undefined) return;
        let given: unknown;
        try {
            given = JSON.parse(await chosen.text()) as unknown;
        } catch {
            throw text`That isn’t a backup of personas.`;
        }
        const { skipped } = (await send('personas.restore', { backup: given })).outcome as Restored;
        if (skipped.length > 0) setNotice(text`Already here, so not restored: ${skipped.join(', ') as Data}`);
    };
    const usageStats = async () => {
        const why = await props.openUsageStats();
        if (why !== null) throw why;
    };

    const isElsewhere = (character: string) => byId().get(character)?.elsewhere === true;
    const itemActions = (character: string): MenuAction[] => [
        { label: text`Edit`, icon: 'edit', onPress: () => open(character) },
        { label: text`Open as a character`, icon: 'character', onPress: () => props.characters.edit(character) },
        { label: text`Duplicate`, icon: 'copy', onPress: () => props.characters.duplicate(character) },
        ...(isElsewhere(character)
            ? [
                  {
                      label: text`Take out of Personas`,
                      onPress: async () => {
                          const why = await props.characters.listed(character, ['characters']);
                          if (why !== null) setNotice(text`Not taken out: ${why as Data}`);
                      },
                  },
              ]
            : []),
        {
            label: isElsewhere(character) ? text`Delete, from Characters too…` : text`Delete…`,
            icon: 'delete',
            tone: 'danger',
            onPress: () => props.characters.remove([character]),
        },
    ];
    const bulkActions = (picked: readonly string[]): MenuAction[] => [
        { label: text`Delete…`, icon: 'delete', tone: 'danger', onPress: () => props.characters.remove(picked) },
    ];

    const grid = (): Child => (
        <PictureGrid
            label={text`Personas`}
            items={shown().map((each) => each.character)}
            item={itemOf}
            current={inUse()?.character}
            onOpen={use}
            actions={itemActions}
            bulk={bulkActions}
            header={
                <Row>
                    <TextField
                        label={text`Search`}
                        kind="search"
                        value={search()}
                        onChange={(typed) => {
                            setSearch(typed);
                        }}
                    />
                    {props.sortOrder}
                </Row>
            }
        />
    );

    return (
        <Page
            title={text`Personas`}
            actions={
                <Row>
                    <Button label={text`New persona`} icon="add" onPress={() => create(null)} />
                    <Button label={text`New persona from an image`} icon="image" onPress={createFromImage} />
                    <Button label={text`Usage stats`} icon="stats" onPress={usageStats} />
                    <Button label={text`Back up`} onPress={backup} />
                    <Button label={text`Restore`} onPress={restore} />
                </Row>
            }
            status={<Show when={notice()}>{(said) => <Status tone="warning" text={said()} />}</Show>}
        >
            <Stack>
                {props.levels}
                <InUse
                    inUse={inUse()}
                    onOpen={(character) => (byId().has(character) ? open(character) : props.characters.edit(character))}
                    onUnset={() => send('personas.unset', {})}
                />
                {props.thumbnailSize}
                <Split
                    list={grid()}
                    detail={
                        <Show when={opened()} fallback={<Note text={text`Choose a persona to edit it.`} />}>
                            {(persona) => (
                                <Editor
                                    persona={persona()}
                                    isPlayed={inUse()?.character === persona().character && inUse()?.atTop === true}
                                    onUse={() => send('personas.use', { character: persona().character })}
                                    old={props.old}
                                    characters={props.characters}
                                    worlds={props.worlds}
                                    openWorld={props.openWorld}
                                />
                            )}
                        </Show>
                    }
                    narrow={listShown() || opened() === null ? 'list' : 'detail'}
                    onBack={() => void setListShown(true)}
                    backLabel={text`All personas`}
                />
            </Stack>
            {shownDialog()}
        </Page>
    );
}

// Whom the user plays within the range and the level stating it, with taking it back there.
function InUse(props: {
    inUse: InUseView | undefined;
    onOpen: (character: string) => void;
    onUnset: () => Promise<unknown>;
}) {
    const stated = (level: string) => <Badge text={levelText(level) ?? text`Unknown level`} of={level} />;
    const played = () => {
        const { character, name, missing } = props.inUse ?? { character: null, name: null, missing: false };
        return character === null || missing ? null : { character, name: (name ?? '') as Data };
    };
    return (
        <Stack>
            <Show when={props.inUse?.missing}>
                <Status tone="warning" text={text`The persona these levels name is gone.`} />
            </Show>
            <Row>
                <Show when={props.inUse?.level} fallback={<Note text={text`No persona is in use at these levels.`} />}>
                    {(level) => (
                        <Show when={played()} fallback={<Inline>{text`Stated at ${piece(stated(level()))}.`}</Inline>}>
                            {(persona) => {
                                const button = () => (
                                    <Button
                                        label={text`${persona().name}`}
                                        onPress={() => props.onOpen(persona().character)}
                                    />
                                );
                                return (
                                    <Inline>
                                        {level() === FROM_MESSAGE
                                            ? text`${piece(button())} is in use here, as in your messages above.`
                                            : text`${piece(button())} is in use, stated at ${piece(stated(level()))}.`}
                                    </Inline>
                                );
                            }}
                        </Show>
                    )}
                </Show>
                <Show when={props.inUse?.atTop}>
                    <Button label={text`Unset persona`} icon="clear" onPress={props.onUnset} />
                </Show>
            </Row>
        </Stack>
    );
}

// The open persona's picture, names and prompt fields, each saved as it is changed.
function Editor(props: {
    persona: Persona;
    // At the top of the tab's level range.
    isPlayed: boolean;
    onUse: () => Promise<unknown>;
    old: OldPage;
    characters: CharacterPorts;
    worlds: () => readonly Data[];
    openWorld: (world: string) => void;
}) {
    const persona = () => props.persona;
    const write = (fields: object) =>
        done(props.old.post('/api/characters/merge-attributes', { character: persona().character, ...fields }));
    const state = (name: string, value: unknown) =>
        done(
            props.old.post('/api/settings/state', {
                name: `persona/${name}`,
                value,
                level: 'character',
                character: persona().character,
            }),
        );
    const [tokens, setTokens] = createSignal<number | null>(null);
    createEffect(
        () => persona().description,
        (description) => {
            let current = true;
            void props.old.countTokens(description).then((count) => {
                if (current) setTokens(count);
            });
            return () => {
                current = false;
            };
        },
    );
    const worldOptions = () => {
        const linked = persona().lorebook;
        const names = props.worlds();
        const named = (name: Data) => ({ id: name, label: text`${name}` });
        const unlisted = linked === NO_WORLD || names.includes(linked) ? [] : [named(linked)];
        return [{ id: NO_WORLD, label: text`None` }, ...unlisted, ...names.map(named)];
    };
    return (
        <Stack>
            <Row>
                <Avatar
                    label={text`Image`}
                    of={{ images: [{ url: persona().thumbnail ?? '', still: null }], collage: false }}
                    animated
                />
                <Stack>
                    <Field label={text`Name`}>
                        <TextField
                            value={persona().name}
                            onChange={(name) => {
                                const trimmed = name.trim();
                                return trimmed === '' || trimmed === persona().name
                                    ? undefined
                                    : props.characters.rename(persona().character, trimmed);
                            }}
                        />
                    </Field>
                    <Field label={text`Title`} help={text`Shown beside the name; display only.`}>
                        <TextField
                            value={persona().title}
                            onChange={(title) =>
                                title === persona().title ? undefined : write({ data: { extensions: { title } } })
                            }
                        />
                    </Field>
                    <Row>
                        <Show
                            when={props.isPlayed}
                            fallback={
                                <Button label={text`Use`} icon="check" tone="primary" onPress={() => props.onUse()} />
                            }
                        >
                            <Badge text={text`In use`} />
                        </Show>
                        <Button
                            label={text`Change the image`}
                            icon="image"
                            iconOnly
                            onPress={() => props.characters.changePicture(persona().character)}
                        />
                        <Button
                            label={text`Crop the image`}
                            icon="crop"
                            iconOnly
                            onPress={() => props.characters.cropPicture(persona().character)}
                        />
                    </Row>
                </Stack>
            </Row>
            <Field label={text`Description`}>
                <TextEditor
                    value={persona().description}
                    syntax="prompt"
                    placeholder={text`Example: [{{user}} is a 28-year-old Romanian cat girl.]`}
                    onChange={(description) =>
                        description === persona().description
                            ? undefined
                            : write({ description, data: { description } })
                    }
                />
            </Field>
            <Show when={tokens()}>{(count) => <Note text={text`~${count()} tokens`} />}</Show>
            <Field label={text`Position`}>
                <Select
                    value={persona().position}
                    options={POSITION_OPTIONS}
                    onChange={(position) => state('description_position', position)}
                />
            </Field>
            <Show when={persona().position === 'chat'}>
                <Row>
                    <Field label={text`Depth`}>
                        <NumberField
                            value={persona().depth}
                            min={0}
                            max={9999}
                            step={1}
                            onChange={(depth) => state('description_depth', depth)}
                        />
                    </Field>
                    <Field label={text`Role`}>
                        <Select
                            value={persona().role}
                            options={ROLE_OPTIONS}
                            onChange={(role) => state('description_role', role)}
                        />
                    </Field>
                </Row>
            </Show>
            <Row>
                <Field label={text`Persona Lore`}>
                    <Picker
                        value={persona().lorebook}
                        options={worldOptions()}
                        onChange={(name) =>
                            props.characters.linkLorebook(persona().character, name === NO_WORLD ? null : name)
                        }
                    />
                </Field>
                <Show when={persona().lorebook !== NO_WORLD}>
                    <Button
                        label={text`Open the persona’s world`}
                        icon="world"
                        iconOnly
                        onPress={() => props.openWorld(persona().lorebook)}
                    />
                </Show>
            </Row>
        </Stack>
    );
}

function NameDialog(props: { onDone: (name: string | null) => Promise<void> }) {
    const [name, setName] = createSignal('');
    return (
        <Dialog
            title={text`New persona`}
            onClose={() => void props.onDone(null)}
            actions={[
                <Button
                    label={text`Save`}
                    icon="save"
                    tone="primary"
                    onPress={() => {
                        if (name().trim() === '') throw text`Give it a name.`;
                        return props.onDone(name().trim());
                    }}
                />,
                <Button label={text`Cancel`} onPress={() => props.onDone(null)} />,
            ]}
        >
            <TextField
                label={text`Name`}
                value={name()}
                onChange={(typed) => {
                    setName(typed);
                }}
            />
        </Dialog>
    );
}
